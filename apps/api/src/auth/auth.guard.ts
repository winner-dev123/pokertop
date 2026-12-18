import { type CanActivate, createParamDecorator, type ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { type AuthenticatedPlayer, AuthService } from "./auth.service.js";

type AuthedRequest = Request & { player?: AuthenticatedPlayer };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) throw new UnauthorizedException();
    req.player = await this.auth.verify(token);
    return true;
  }
}

export const CurrentPlayer = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthenticatedPlayer => {
  const player = ctx.switchToHttp().getRequest<AuthedRequest>().player;
  if (!player) throw new UnauthorizedException();
  return player;
});
