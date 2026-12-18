import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { Database } from "../db/database.js";
import { ReconciliationService } from "../wallet/reconciliation.service.js";

@Controller("health")
export class HealthController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: Database,
    private readonly reconciliation: ReconciliationService,
  ) {}

  @Get()
  async check() {
    try {
      await this.db.query("SELECT 1");
    } catch {
      throw new ServiceUnavailableException({ status: "degraded", database: "down" });
    }
    return {
      status: "ok",
      database: "up",
      // Pass/fail only; mismatch details are staff-only (GET /api/admin/reconciliation).
      ledger: this.reconciliation.last
        ? { status: this.reconciliation.last.ok ? "ok" : "mismatch", checkedAt: this.reconciliation.last.at }
        : { status: "not-run-yet" },
      evenbeter: {
        session: this.config.evenbeter.sessionConfigured ? "configured" : "not-configured",
        wallet: this.config.evenbeter.walletConfigured ? "configured" : "not-configured",
      },
    };
  }
}
