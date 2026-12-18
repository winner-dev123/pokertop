import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { createApp } from "./app.factory.js";
import { loadConfig } from "./config/config.js";
import { REALTIME_PATH, RealtimeHub } from "./realtime/realtime.hub.js";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

let ready: Promise<INestApplication> | undefined;

function app(): Promise<INestApplication> {
  ready ??= createApp(loadConfig()).catch((err: unknown) => {
    ready = undefined; // retry on the next request
    throw err;
  });
  return ready;
}

/**
 * Serverless entry (Vercel Functions). Exporting an `http.Server` lets the platform hand us both
 * plain requests and WebSocket upgrades (/realtime). The Nest app is built once per instance and
 * reused. Connections are pinned to one instance and capped in duration by the platform, so the
 * realtime hub keeps presence in Postgres, fans out via NOTIFY, and clients reconnect seamlessly.
 */
const server = createServer((req, res) => {
  app().then(
    (a) => (a.getHttpAdapter().getInstance() as Handler)(req, res),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      res.statusCode = 503;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ statusCode: 503, message: "Service starting, please retry." }));
    },
  );
});

server.on("upgrade", (req, socket, head) => {
  if ((req.url ?? "").split("?")[0] !== REALTIME_PATH) {
    socket.destroy();
    return;
  }
  app().then(
    (a) => a.get(RealtimeHub).handleUpgrade(req, socket, head),
    () => socket.destroy(),
  );
});

export default server;
