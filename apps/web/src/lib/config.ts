export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/+$/, "");

/**
 * Live WebSocket features (avatar sync at tables, phone camera pairing). Set
 * NEXT_PUBLIC_REALTIME=off when the API runs where WebSockets aren't available
 * (e.g. serverless); tables then run in offline/demo mode.
 */
export const REALTIME_ENABLED = process.env.NEXT_PUBLIC_REALTIME !== "off";

/** ws(s)://<api>/realtime — scheme follows the API's http(s). */
export function realtimeUrl(apiUrl: string = API_URL): string {
  return apiUrl.replace(/^http(s?):\/\//i, (_m, s: string) => `ws${s}://`) + "/realtime";
}
