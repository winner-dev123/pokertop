import { Logger } from "@nestjs/common";
import { createApp } from "./app.factory.js";
import { loadConfig } from "./config/config.js";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {
  /* .env is optional; real deployments inject environment variables */
}

async function bootstrap() {
  const config = loadConfig();
  const app = await createApp(config);
  await app.listen(config.port);
  Logger.log(`PokerTop API listening on :${config.port} (${config.env})`, "Bootstrap");
}

bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
