import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Fixed-window counter keyed by arbitrary strings (IP, email…). In-process;
 * move to Redis (INCR + PEXPIRE) before running multiple API instances.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Throws 429 when `key` has exceeded the limit in the current window. */
  consume(key: string): void {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
      this.hits.set(key, { count: 1, resetAt: t + this.windowMs });
      return;
    }
    if (++entry.count > this.limit) {
      throw new HttpException("Too many attempts. Please wait a few minutes and try again.", HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
