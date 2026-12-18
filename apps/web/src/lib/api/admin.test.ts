import { describe, expect, it } from "vitest";
import { newIdempotencyKey } from "./admin";

describe("admin idempotency keys", () => {
  it("match the server's accepted format and are unique", () => {
    const keys = Array.from({ length: 50 }, newIdempotencyKey);
    for (const k of keys) expect(k).toMatch(/^[A-Za-z0-9_-]{8,100}$/); // mirrors apps/api admin.service IDEMPOTENCY_KEY
    expect(new Set(keys).size).toBe(keys.length);
  });
});
