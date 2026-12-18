import "reflect-metadata";
import { type INestApplication, Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import helmet from "helmet";
import type { AppConfig } from "./config/config.js";
import { AppModule } from "./app.module.js";
import { Database, migrate } from "./db/database.js";
import { RealtimeHub } from "./realtime/realtime.hub.js";

/** Builds a fully wired app (used by main.ts and integration tests). */
export async function createApp(config: AppConfig, opts: { logger?: false } = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    // Seamless Wallet signatures are computed over the exact raw bytes.
    rawBody: true,
    logger: opts.logger === false ? false : undefined,
  });
  if (config.trustProxy) app.set("trust proxy", 1);
  app.use(helmet());
  app.setGlobalPrefix("api");
  app.enableCors({ origin: [config.webOrigin, config.publicWebUrl], credentials: false });
  app.enableShutdownHooks();

  await migrate(app.get(Database).pool, (m) => Logger.log(m, "Migrations"));
  await app.init();
  app.get(RealtimeHub).attach(app.getHttpServer());
  return app;
}
