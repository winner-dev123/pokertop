import {
  type CanActivate, type ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { AuthenticatedPlayer } from "../auth/auth.service.js";
import { Database } from "../db/database.js";

export const STAFF_ROLES = ["support", "finance", "admin"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export type Permission =
  | "players:read"     // search, profile, wallets, ledger, RG status, per-player audit
  | "players:status"   // suspend / reactivate
  | "players:close"    // close an account (terminal)
  | "wallet:adjust"    // manual balance adjustments
  | "ledger:read"      // reconciliation report
  | "audit:read";      // global audit log

const GRANTS: Record<StaffRole, readonly Permission[]> = {
  support: ["players:read", "players:status"],
  finance: ["players:read", "wallet:adjust", "ledger:read"],
  admin: ["players:read", "players:status", "players:close", "wallet:adjust", "ledger:read", "audit:read"],
};

export function permissionsFor(roles: readonly StaffRole[]): Permission[] {
  return [...new Set(roles.flatMap((r) => GRANTS[r] ?? []))].sort();
}

export function isStaffRole(v: unknown): v is StaffRole {
  return typeof v === "string" && (STAFF_ROLES as readonly string[]).includes(v);
}

export interface StaffContext {
  id: string;
  nickname: string;
  roles: StaffRole[];
  permissions: Permission[];
}

@Injectable()
export class StaffService {
  constructor(private readonly db: Database) {}

  /** Read on every request (no caching in the JWT) so a revoked role stops working immediately. */
  async roles(playerId: string): Promise<StaffRole[]> {
    const r = await this.db.query<{ role: StaffRole }>("SELECT role FROM staff_roles WHERE player_id = $1 ORDER BY role", [playerId]);
    return r.rows.map((x) => x.role);
  }
}

const PERMISSION_KEY = "pokertop:permission";
/** Requires AuthGuard to run first: `@UseGuards(AuthGuard, StaffGuard)`. */
export const RequirePermission = (p: Permission) => SetMetadata(PERMISSION_KEY, p);

type StaffRequest = Request & { player?: AuthenticatedPlayer; staff?: StaffContext };

@Injectable()
export class StaffGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly staff: StaffService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<StaffRequest>();
    if (!req.player) throw new UnauthorizedException();
    const roles = await this.staff.roles(req.player.id);
    if (roles.length === 0) throw new ForbiddenException("Staff access only");
    const permissions = permissionsFor(roles);
    const needed = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (needed && !permissions.includes(needed)) throw new ForbiddenException(`Your role doesn't allow this (${needed})`);
    req.staff = { id: req.player.id, nickname: req.player.nickname, roles, permissions };
    return true;
  }
}

export function staffFrom(ctx: ExecutionContext): StaffContext {
  const s = ctx.switchToHttp().getRequest<StaffRequest>().staff;
  if (!s) throw new ForbiddenException();
  return s;
}
