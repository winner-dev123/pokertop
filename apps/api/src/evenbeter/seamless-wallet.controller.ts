import {
  Body, Controller, ForbiddenException, Headers, HttpCode, Inject, Logger, Param, Post, Req, type RawBodyRequest,
} from "@nestjs/common";
import type { Request } from "express";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { type CallbackResponse, EvenbeterErrorCode, parseMethod } from "./evenbeter.contract.js";
import { response, SeamlessWalletService } from "./seamless-wallet.service.js";

/**
 * Provider → PokerTop Seamless Wallet callbacks. Server-to-server only.
 * Signature is verified against the exact raw bytes BEFORE any parsing is trusted.
 */
@Controller("evenbeter/wallet")
export class SeamlessWalletController {
  private readonly log = new Logger("EvenbeterWallet");

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly service: SeamlessWalletService,
  ) {}

  @Post()
  @HttpCode(200)
  single(@Req() req: RawBodyRequest<Request>, @Headers("sign") sign: string | undefined, @Body() body: unknown) {
    const method = typeof body === "object" && body !== null ? (body as Record<string, unknown>).method : undefined;
    return this.process(req, sign, body, method);
  }

  @Post(":method")
  @HttpCode(200)
  perMethod(
    @Req() req: RawBodyRequest<Request>, @Headers("sign") sign: string | undefined,
    @Body() body: unknown, @Param("method") method: string,
  ) {
    return this.process(req, sign, body, method);
  }

  private async process(req: RawBodyRequest<Request>, sign: string | undefined, body: unknown, rawMethod: unknown): Promise<CallbackResponse> {
    this.assertAllowedSource(req);
    if (!this.service.verifySignature(req.rawBody, sign)) {
      this.log.warn(`rejected callback with invalid signature from ${req.ip}`);
      return response(EvenbeterErrorCode.INVALID_SIGNATURE);
    }
    const method = parseMethod(rawMethod);
    if (!method) return response(EvenbeterErrorCode.INVALID_REQUEST, 0, "unknown method");
    return this.service.handle(method, body);
  }

  private assertAllowedSource(req: Request): void {
    const allowed = this.config.evenbeter.allowedIps;
    if (allowed.length === 0) return; // enforced non-empty in production by config loader
    const ip = (req.ip ?? "").replace(/^::ffff:/, "");
    if (!allowed.includes(ip)) {
      this.log.warn(`rejected callback from non-allowlisted IP ${ip}`);
      throw new ForbiddenException();
    }
  }
}
