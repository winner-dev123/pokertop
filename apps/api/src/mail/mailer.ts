import { Inject, Injectable, Logger } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";
import { APP_CONFIG, type AppConfig } from "../config/config.js";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Primary call-to-action link (shown in the dev outbox). */
  link?: string;
}

export interface OutboxEntry {
  to: string;
  subject: string;
  text: string;
  link?: string;
  sentAt: string;
}

const OUTBOX_LIMIT = 50;

/**
 * Sends via SMTP when SMTP_URL is configured. Otherwise, in development/test,
 * messages go to an in-memory outbox and the log so flows can be tested without
 * a mail server. In production without SMTP, mail is disabled: messages are
 * dropped (never stored or logged with their links) and a warning is logged.
 */
@Injectable()
export class Mailer {
  private readonly log = new Logger("Mailer");
  private readonly transport: Transporter | null;
  private readonly outbox: OutboxEntry[] = [];

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.transport = config.mail.smtpUrl ? nodemailer.createTransport(config.mail.smtpUrl) : null;
    if (!this.transport && config.env === "production") {
      this.log.warn("SMTP_URL is not configured: emails (password reset) will NOT be sent.");
    }
  }

  get usesOutbox(): boolean {
    return this.transport === null && this.config.env !== "production";
  }

  async send(msg: MailMessage): Promise<void> {
    if (this.transport) {
      await this.transport.sendMail({ from: this.config.mail.from, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html });
      this.log.log(`sent "${msg.subject}" to ${maskEmail(msg.to)}`);
      return;
    }
    if (this.config.env === "production") {
      this.log.warn(`email not sent (no SMTP_URL): "${msg.subject}" to ${maskEmail(msg.to)}`);
      return;
    }
    this.outbox.unshift({ to: msg.to, subject: msg.subject, text: msg.text, link: msg.link, sentAt: new Date().toISOString() });
    this.outbox.length = Math.min(this.outbox.length, OUTBOX_LIMIT);
    this.log.warn(`[DEV OUTBOX — no SMTP_URL configured] "${msg.subject}" to ${msg.to}${msg.link ? `\n  → ${msg.link}` : ""}`);
  }

  /** Dev outbox contents (empty when real SMTP is in use). */
  messages(): readonly OutboxEntry[] {
    return this.outbox;
  }
}

export function maskEmail(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 2)}***@${domain}`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
