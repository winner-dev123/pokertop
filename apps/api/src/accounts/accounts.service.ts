import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, UnauthorizedException,
} from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { randomToken, sha256Hex } from "../common/crypto.js";
import { Database, isUniqueViolation } from "../db/database.js";
import { escapeHtml, Mailer } from "../mail/mailer.js";
import { NICKNAME, PlayersService } from "../players/players.service.js";
import { dummyHash, hashPassword, validatePasswordStrength, verifyPassword } from "./password.js";

export const RESET_TTL_MS = 60 * 60 * 1000;
const EMAIL_TAKEN = "An account with this email already exists. Sign in instead.";
const INVALID_RESET = "This reset link is invalid or has expired. Request a new one.";
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

export interface RegisterInput {
  email?: unknown;
  password?: unknown;
  /** Optional; derived from the email address when absent or invalid. */
  nickname?: unknown;
}

export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL.test(e) ? e : null;
}

/** A display name from the email's local part ("alex.p@x.com" → "alex.p"), else "Player1234". */
export function nicknameFromEmail(email: string, random = Math.random): string {
  const base = (email.split("@")[0] ?? "").replace(/[^A-Za-z0-9 _-]+/g, "").slice(0, 20).trim();
  if (NICKNAME.test(base)) return base;
  return `Player${String(Math.floor(random() * 10_000)).padStart(4, "0")}`;
}

@Injectable()
export class AccountsService {
  private readonly log = new Logger("Accounts");

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: Database,
    private readonly players: PlayersService,
    private readonly mailer: Mailer,
  ) {}

  /**
   * Email + password only; the account is usable immediately (no confirmation email).
   * A taken email is reported (409) so the user knows to sign in instead.
   */
  async register(input: RegisterInput): Promise<{ id: string; nickname: string; currency: string }> {
    const email = normalizeEmail(input.email);
    if (!email) throw new BadRequestException("Enter a valid email address");
    const pwError = validatePasswordStrength(input.password);
    if (pwError) throw new BadRequestException(pwError);
    const requested = typeof input.nickname === "string" ? input.nickname.trim() : "";
    // From the address as typed, so "Ace.Player@…" becomes "AcePlayer" rather than "aceplayer".
    const nickname = NICKNAME.test(requested) ? requested : nicknameFromEmail(String(input.email).trim());
    if (await this.findByEmail(email)) throw new ConflictException(EMAIL_TAKEN);

    const passwordHash = await hashPassword(input.password as string);
    try {
      return await this.db.tx(async (c) => {
        const player = await this.players.createWithin(c, nickname, {
          devSeed: this.config.env === "production" ? 0 : this.config.auth.devGuestStartingBalance,
        });
        // Signing up means accepting the terms (stated on the form); age and country
        // are collected later, before any real-money deposit.
        await c.query(
          "INSERT INTO accounts (player_id, email, password_hash, terms_accepted_at) VALUES ($1, $2, $3, now())",
          [player.id, email, passwordHash],
        );
        return { id: player.id, nickname: player.nickname, currency: player.currency };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException(EMAIL_TAKEN); // concurrent sign-up, same email
      throw err;
    }
  }

  async login(rawEmail: unknown, password: unknown): Promise<{ id: string; nickname: string; currency: string }> {
    const email = normalizeEmail(rawEmail);
    const pw = typeof password === "string" ? password : "";
    const acc = email ? await this.findByEmail(email) : undefined;
    // Always run one scrypt so response time doesn't reveal whether the email exists.
    const ok = await verifyPassword(pw, acc?.password_hash ?? (await dummyHash()));
    if (!acc || !ok) throw new UnauthorizedException("Incorrect email or password");
    const p = await this.players.get(acc.player_id);
    if (p.status === "closed" || p.status === "suspended") throw new ForbiddenException("This account is not active");
    return { id: p.id, nickname: p.nickname, currency: p.currency };
  }

  /**
   * Always resolves the same way (no account enumeration). Mail is sent in the
   * background so SMTP latency can't reveal whether the address has an account.
   */
  async requestPasswordReset(rawEmail: unknown): Promise<void> {
    const email = normalizeEmail(rawEmail);
    if (!email) return;
    const acc = await this.findByEmail(email);
    if (!acc || acc.status === "closed") return;
    const token = randomToken(32);
    await this.db.query(
      "INSERT INTO password_reset_tokens (token_hash, player_id, expires_at) VALUES ($1, $2, $3)",
      [sha256Hex(token), acc.player_id, new Date(Date.now() + RESET_TTL_MS)],
    );
    const link = `${this.config.publicWebUrl}/reset-password?token=${encodeURIComponent(token)}`;
    void this.safeSend({
      to: email,
      subject: "Reset your PokerTop password",
      link,
      text: `Hi ${acc.nickname},\n\nSomeone (hopefully you) asked to reset the password for your PokerTop account. Choose a new password here:\n${link}\n\nThis link expires in 1 hour and can be used once. If you didn't ask for this, ignore this email — your password stays the same.\n\n— PokerTop · Beyond the Table`,
      html: `<p>Hi ${escapeHtml(acc.nickname)},</p><p>Someone (hopefully you) asked to reset the password for your PokerTop account.</p>
<p><a href="${escapeHtml(link)}" style="background:#C9A96E;color:#0B0E13;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:600">Choose a new password</a></p>
<p style="color:#666">This link expires in 1 hour and can be used once. If you didn't ask for this, ignore this email — your password stays the same.</p><p>— PokerTop · Beyond the Table</p>`,
    });
  }

  /**
   * Consumes a single-use reset token, sets the new password and signs out every
   * existing session. The link proves control of the mailbox, so an unconfirmed
   * email becomes confirmed.
   */
  async resetPassword(token: unknown, password: unknown): Promise<{ id: string; nickname: string; currency: string }> {
    if (typeof token !== "string" || token.length < 20 || token.length > 128) throw new BadRequestException(INVALID_RESET);
    // Validate before consuming the token so a weak password doesn't burn the link.
    const pwError = validatePasswordStrength(password);
    if (pwError) throw new BadRequestException(pwError);
    const passwordHash = await hashPassword(password as string);

    const reset = await this.db.tx(async (c) => {
      const r = await c.query<{ player_id: string }>(
        `UPDATE password_reset_tokens SET used_at = now()
          WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
          RETURNING player_id`,
        [sha256Hex(token)],
      );
      const playerId = r.rows[0]?.player_id;
      if (!playerId) return null;
      const acc = await c.query<{ email: string }>(
        `UPDATE accounts SET password_hash = $2, password_changed_at = now(),
                email_verified_at = COALESCE(email_verified_at, now())
          WHERE player_id = $1 RETURNING email`,
        [playerId, passwordHash],
      );
      await c.query("UPDATE players SET session_epoch = session_epoch + 1 WHERE id = $1", [playerId]);
      await c.query("UPDATE password_reset_tokens SET used_at = now() WHERE player_id = $1 AND used_at IS NULL", [playerId]);
      await c.query("UPDATE email_verification_tokens SET used_at = now() WHERE player_id = $1 AND used_at IS NULL", [playerId]);
      return { playerId, email: acc.rows[0]!.email };
    });
    if (!reset) throw new BadRequestException(INVALID_RESET);

    const p = await this.players.get(reset.playerId);
    void this.sendPasswordChanged(reset.email, p.nickname);
    if (p.status === "closed" || p.status === "suspended") throw new ForbiddenException("This account is not active");
    return { id: p.id, nickname: p.nickname, currency: p.currency };
  }

  // ---------------------------------------------------------------------------

  private async findByEmail(email: string) {
    const r = await this.db.query<{ player_id: string; password_hash: string; email_verified_at: Date | null; nickname: string; status: string }>(
      `SELECT a.player_id, a.password_hash, a.email_verified_at, p.nickname, p.status
         FROM accounts a JOIN players p ON p.id = a.player_id WHERE a.email = $1`,
      [email],
    );
    return r.rows[0];
  }

  private async sendPasswordChanged(email: string, nickname: string): Promise<void> {
    const link = `${this.config.publicWebUrl}/forgot-password`;
    await this.safeSend({
      to: email,
      subject: "Your PokerTop password was changed",
      link,
      text: `Hi ${nickname},\n\nThe password for your PokerTop account was just changed, and all other sessions were signed out.\n\nIf this wasn't you, reset your password now: ${link}\nand contact support.\n\n— PokerTop · Beyond the Table`,
      html: `<p>Hi ${escapeHtml(nickname)},</p><p>The password for your PokerTop account was just changed, and all other sessions were signed out.</p><p>If this wasn't you, <a href="${escapeHtml(link)}">reset your password now</a> and contact support.</p><p>— PokerTop · Beyond the Table</p>`,
    });
  }

  /** Mail failures are logged, never leaked to the client (keeps responses uniform). */
  private async safeSend(msg: Parameters<Mailer["send"]>[0]): Promise<void> {
    try {
      await this.mailer.send(msg);
    } catch (err) {
      this.log.error(`email delivery failed: ${(err as Error).message}`);
    }
  }
}
