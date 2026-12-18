import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { WalletService } from "./wallet.service.js";

export interface ReconciliationResult {
  at: string;
  ok: boolean;
  mismatches: number;
  error?: string;
}

/**
 * Periodically proves every wallet balance equals the sum of its ledger.
 * A mismatch means money moved outside the ledger — page someone.
 * Interval: RECONCILIATION_INTERVAL_MS (default 15 min; 0 disables).
 */
@Injectable()
export class ReconciliationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger("Reconciliation");
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  last: ReconciliationResult | null = null;

  constructor(private readonly wallet: WalletService) {}

  onApplicationBootstrap(): void {
    const ms = Number(process.env.RECONCILIATION_INTERVAL_MS ?? 15 * 60_000);
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.timer = setInterval(() => void this.run(), ms).unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async run(): Promise<ReconciliationResult> {
    if (this.running && this.last) return this.last;
    this.running = true;
    try {
      const mismatches = await this.wallet.findLedgerMismatches();
      for (const m of mismatches) {
        // Structured so log-based alerting can match on evt.
        this.log.error(JSON.stringify({ evt: "ledger.mismatch", ...m }));
      }
      this.last = { at: new Date().toISOString(), ok: mismatches.length === 0, mismatches: mismatches.length };
    } catch (err) {
      this.log.error(`reconciliation failed: ${(err as Error).message}`);
      this.last = { at: new Date().toISOString(), ok: false, mismatches: -1, error: "reconciliation failed" };
    } finally {
      this.running = false;
    }
    return this.last;
  }
}
