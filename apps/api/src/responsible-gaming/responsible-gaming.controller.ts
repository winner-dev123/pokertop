import { Body, Controller, Get, HttpCode, Post, Put, UseGuards } from "@nestjs/common";
import { AuthGuard, CurrentPlayer } from "../auth/auth.guard.js";
import type { AuthenticatedPlayer } from "../auth/auth.service.js";
import { type ExclusionDuration, type LimitPeriod, ResponsibleGamingService } from "./responsible-gaming.service.js";

@Controller("responsible-gaming")
@UseGuards(AuthGuard)
export class ResponsibleGamingController {
  constructor(private readonly rg: ResponsibleGamingService) {}

  @Get()
  status(@CurrentPlayer() who: AuthenticatedPlayer) {
    return this.rg.status(who.id);
  }

  /** Body: { period: "day" | "week" | "month", amount: number (minor units) | null }. */
  @Put("limits")
  setLimit(@CurrentPlayer() who: AuthenticatedPlayer, @Body() body: { period?: LimitPeriod; amount?: number | null }) {
    return this.rg.setLimit(who.id, body?.period as LimitPeriod, body?.amount === undefined ? null : body.amount);
  }

  /** Body: { duration: "24h" | "7d" | "30d" | "6m" | "1y" | "permanent" }. Cannot be undone from the app. */
  @Post("exclusion")
  @HttpCode(201)
  exclude(@CurrentPlayer() who: AuthenticatedPlayer, @Body() body: { duration?: ExclusionDuration }) {
    return this.rg.exclude(who.id, body?.duration as ExclusionDuration);
  }
}
