import { Body, Controller, Get, HttpCode, Inject, Ip, NotFoundException, Post } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { AuthService } from "../auth/auth.service.js";
import { RateLimiter } from "../common/rate-limiter.js";
import { Mailer } from "../mail/mailer.js";
import { AccountsService, normalizeEmail, type RegisterInput } from "./accounts.service.js";

const RESET_NEUTRAL = { status: "reset_sent" } as const;
const MIN15 = 15 * 60_000;

@Controller("auth")
export class AccountsController {
  // Per-IP and per-email throttles (in-process; Redis when multi-instance).
  private readonly registerByIp: RateLimiter;
  private readonly emailSends = new RateLimiter(3, MIN15);
  private readonly loginByIp: RateLimiter;
  private readonly loginByEmail = new RateLimiter(10, MIN15);
  private readonly resetByIp: RateLimiter;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly accounts: AccountsService,
    private readonly auth: AuthService,
  ) {
    const perIp = config.accounts.ipLimitPer15Min;
    this.registerByIp = new RateLimiter(perIp, MIN15);
    this.loginByIp = new RateLimiter(perIp * 3, MIN15);
    this.resetByIp = new RateLimiter(perIp * 3, MIN15);
  }

  /** Email + password; returns a session straight away (201). */
  @Post("register")
  @HttpCode(201)
  async register(@Body() body: RegisterInput, @Ip() ip: string) {
    this.registerByIp.consume(ip);
    const player = await this.accounts.register(body ?? {});
    return { token: await this.auth.issue({ id: player.id, nickname: player.nickname }), player };
  }

  @Post("login")
  @HttpCode(200)
  async login(@Body() body: { email?: unknown; password?: unknown }, @Ip() ip: string) {
    this.loginByIp.consume(ip);
    const email = normalizeEmail(body?.email);
    if (email) this.loginByEmail.consume(email);
    const player = await this.accounts.login(body?.email, body?.password);
    return { token: await this.auth.issue({ id: player.id, nickname: player.nickname }), player };
  }

  @Post("forgot-password")
  @HttpCode(202)
  async forgotPassword(@Body() body: { email?: unknown }, @Ip() ip: string) {
    this.registerByIp.consume(ip);
    const email = normalizeEmail(body?.email);
    if (email) this.emailSends.consume(email);
    await this.accounts.requestPasswordReset(body?.email);
    return RESET_NEUTRAL;
  }

  @Post("reset-password")
  @HttpCode(200)
  async resetPassword(@Body() body: { token?: unknown; password?: unknown }, @Ip() ip: string) {
    this.resetByIp.consume(ip);
    const player = await this.accounts.resetPassword(body?.token, body?.password);
    return { token: await this.auth.issue({ id: player.id, nickname: player.nickname }), player };
  }
}

/** Development mailbox. 404 in production or whenever real SMTP delivery is configured. */
@Controller("dev")
export class DevOutboxController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly mailer: Mailer,
  ) {}

  @Get("outbox")
  outbox() {
    if (this.config.env === "production" || !this.mailer.usesOutbox) throw new NotFoundException();
    return { messages: this.mailer.messages() };
  }
}
