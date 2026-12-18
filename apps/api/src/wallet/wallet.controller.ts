import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AuthGuard, CurrentPlayer } from "../auth/auth.guard.js";
import type { AuthenticatedPlayer } from "../auth/auth.service.js";
import { WalletService } from "./wallet.service.js";

/** Player-facing, read-only wallet views. Mutations happen only via provider callbacks / payment flows. */
@Controller("wallet")
@UseGuards(AuthGuard)
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get()
  async wallets(@CurrentPlayer() who: AuthenticatedPlayer) {
    return { wallets: await this.wallet.listWallets(who.id) };
  }

  @Get("transactions")
  async transactions(@CurrentPlayer() who: AuthenticatedPlayer, @Query("limit") limit?: string) {
    const n = Number.parseInt(limit ?? "50", 10);
    return { items: await this.wallet.listTransactions(who.id, Number.isFinite(n) ? n : 50) };
  }
}
