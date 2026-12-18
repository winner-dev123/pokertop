export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/+$/, "");

/** ws(s)://<api>/realtime — scheme follows the API's http(s). */
export function realtimeUrl(apiUrl: string = API_URL): string {
  return apiUrl.replace(/^http(s?):\/\//i, (_m, s: string) => `ws${s}://`) + "/realtime";
}
