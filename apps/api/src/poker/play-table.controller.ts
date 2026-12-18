import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { AuthGuard, CurrentPlayer } from "../auth/auth.guard.js";
import { type AuthenticatedPlayer, AuthService } from "../auth/auth.service.js";
import { PlayTableService } from "./play-table.service.js";

const chips = z.number().int().positive().max(1_000_000_000);
const SitBody = z.object({ seat: z.number().int().min(0).max(8), buyIn: chips });
const ActBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["fold", "check", "call", "all-in"]) }),
  z.object({ kind: z.enum(["bet", "raise"]), to: chips }),
]);
const TopUpBody = z.object({ amount: chips });
const SitOutBody = z.object({ sittingOut: z.boolean() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestException({ code: "INVALID_REQUEST", message: r.error.issues[0]?.message ?? "Invalid request" });
  return r.data;
}

/** Play-chip Hold'em tables (free chips, no cash value; separate from the real-money wallet). */
@Controller("play")
export class PlayTableController {
  constructor(
    private readonly tables: PlayTableService,
    private readonly auth: AuthService,
  ) {}

  /** Anyone may watch; a signed-in viewer also gets their own hole cards and balance. */
  @Get("tables/:roomId")
  async view(@Param("roomId") roomId: string, @Headers("authorization") authorization?: string) {
    let viewer: AuthenticatedPlayer | null = null;
    const [scheme, token] = (authorization ?? "").split(" ");
    if (scheme === "Bearer" && token) viewer = await this.auth.verify(token);
    return this.tables.view(roomId, viewer);
  }

  @Post("tables/:roomId/sit")
  @UseGuards(AuthGuard)
  @HttpCode(200)
  sit(@Param("roomId") roomId: string, @CurrentPlayer() who: AuthenticatedPlayer, @Body() body: unknown) {
    const b = parse(SitBody, body);
    return this.tables.sit(roomId, who, b.seat, b.buyIn);
  }

  @Post("tables/:roomId/act")
  @UseGuards(AuthGuard)
  @HttpCode(200)
  act(@Param("roomId") roomId: string, @CurrentPlayer() who: AuthenticatedPlayer, @Body() body: unknown) {
    return this.tables.act(roomId, who.id, parse(ActBody, body));
  }

  @Post("tables/:roomId/leave")
  @UseGuards(AuthGuard)
  @HttpCode(200)
  leave(@Param("roomId") roomId: string, @CurrentPlayer() who: AuthenticatedPlayer) {
    return this.tables.leave(roomId, who.id);
  }

  @Post("tables/:roomId/top-up")
  @UseGuards(AuthGuard)
  @HttpCode(200)
  topUp(@Param("roomId") roomId: string, @CurrentPlayer() who: AuthenticatedPlayer, @Body() body: unknown) {
    return this.tables.topUp(roomId, who.id, parse(TopUpBody, body).amount);
  }

  @Post("tables/:roomId/sit-out")
  @UseGuards(AuthGuard)
  @HttpCode(200)
  sitOut(@Param("roomId") roomId: string, @CurrentPlayer() who: AuthenticatedPlayer, @Body() body: unknown) {
    return this.tables.setSittingOut(roomId, who.id, parse(SitOutBody, body).sittingOut);
  }

  @Get("chips")
  @UseGuards(AuthGuard)
  balance(@CurrentPlayer() who: AuthenticatedPlayer) {
    return this.tables.balance(who.id);
  }

  @Post("chips/refill")
  @UseGuards(AuthGuard)
  @HttpCode(200)
  refill(@CurrentPlayer() who: AuthenticatedPlayer) {
    return this.tables.refill(who.id);
  }
}
