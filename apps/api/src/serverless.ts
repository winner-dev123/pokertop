import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "./app.factory.js";
import { loadConfig } from "./config/config.js";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

let ready: Promise<Handler> | undefined;

/**
 * Serverless entry (Vercel Functions). The Nest app is built once per instance
 * and reused across requests. HTTP only: the /realtime WebSocket needs a
 * long-running server (see main.ts), so the web app runs with
 * NEXT_PUBLIC_REALTIME=off when the API is deployed this way.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  ready ??= createApp(loadConfig()).then((app) => app.getHttpAdapter().getInstance() as Handler);
  let express: Handler;
  try {
    express = await ready;
  } catch (err) {
    ready = undefined; // retry on the next request
    console.error(err instanceof Error ? err.message : err);
    res.statusCode = 503;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ statusCode: 503, message: "Service starting, please retry." }));
    return;
  }
  express(req, res);
}
