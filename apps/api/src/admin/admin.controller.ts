import { Body, Controller, createParamDecorator, type ExecutionContext, Get, Ip, Param, Post, Query, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard.js";
import { type AdjustInput, AdminService } from "./admin.service.js";
import { RequirePermission, type StaffContext, StaffGuard, staffFrom } from "./staff.js";

const CurrentStaff = createParamDecorator((_: unknown, ctx: ExecutionContext) => staffFrom(ctx));

/** Back office. Every route needs a signed-in player with at least one staff role. */
@Controller("admin")
@UseGuards(AuthGuard, StaffGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get("me")
  me(@CurrentStaff() staff: StaffContext) {
    return { id: staff.id, nickname: staff.nickname, roles: staff.roles, permissions: staff.permissions };
  }

  @Get("players")
  @RequirePermission("players:read")
  search(@Query("q") q: unknown) {
    return this.admin.search(q);
  }

  @Get("players/:id")
  @RequirePermission("players:read")
  player(@Param("id") id: string) {
    return this.admin.player(id);
  }

  @Post("players/:id/status")
  @RequirePermission("players:status")
  setStatus(
    @CurrentStaff() staff: StaffContext, @Param("id") id: string,
    @Body() body: { status?: unknown; reason?: unknown }, @Ip() ip: string,
  ) {
    return this.admin.setStatus(staff, id, body?.status, body?.reason, ip);
  }

  @Post("players/:id/adjustments")
  @RequirePermission("wallet:adjust")
  adjust(@CurrentStaff() staff: StaffContext, @Param("id") id: string, @Body() body: AdjustInput, @Ip() ip: string) {
    return this.admin.adjust(staff, id, body ?? {}, ip);
  }

  @Get("audit")
  @RequirePermission("audit:read")
  audit(@Query("limit") limit?: string, @Query("before") before?: string) {
    return this.admin.audit({ limit: Number(limit) || 50, before });
  }

  @Get("reconciliation")
  @RequirePermission("ledger:read")
  reconciliation() {
    return this.admin.reconciliation();
  }
}
