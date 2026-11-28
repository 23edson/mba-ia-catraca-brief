import { describe, expect, it } from "vitest";
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  parseCookie,
  SESSION_COOKIE_NAME,
} from "./cookies.js";
import {
  generateSessionToken,
  hashPassword,
  SCRYPT_N,
  sha256Hex,
  verifyDummyPassword,
  verifyPassword,
} from "./crypto.js";

describe("auth/crypto and cookies", () => {
  it("hashes password in scrypt$16384$salt$hash format with unique per-user salts", async () => {
    const h1 = await hashPassword("catraca123");
    const h2 = await hashPassword("catraca123");

    const pattern = new RegExp(
      `^scrypt\\$${SCRYPT_N}\\$[0-9a-f]{32}\\$[0-9a-f]{128}$`,
    );
    expect(h1).toMatch(pattern);
    expect(h2).toMatch(pattern);
    expect(h1).not.toBe(h2);

    expect(await verifyPassword("catraca123", h1)).toBe(true);
    expect(await verifyPassword("wrong-pass", h1)).toBe(false);
    expect(await verifyPassword("catraca123", "malformed-hash")).toBe(false);
    await expect(verifyDummyPassword("any-pass")).resolves.toBeUndefined();
  });

  it("generates 32-byte random session tokens and SHA-256 digests", () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();

    expect(t1).toMatch(/^[0-9a-f]{64}$/);
    expect(t2).toMatch(/^[0-9a-f]{64}$/);
    expect(t1).not.toBe(t2);

    const d1 = sha256Hex(t1);
    expect(d1).toMatch(/^[0-9a-f]{64}$/);
    expect(d1).not.toBe(t1);
  });

  it("builds HttpOnly SameSite=Lax Path=/ cookie without Secure flag and handles malformed Cookie headers", () => {
    const token = generateSessionToken();
    const setHeader = buildSessionCookieHeader(token);
    expect(setHeader).toContain(`${SESSION_COOKIE_NAME}=${token}`);
    expect(setHeader).toContain("HttpOnly");
    expect(setHeader).toContain("SameSite=Lax");
    expect(setHeader).toContain("Path=/");
    expect(setHeader).not.toContain("Secure");

    const clearHeader = buildClearSessionCookieHeader();
    expect(clearHeader).toContain(`${SESSION_COOKIE_NAME}=;`);
    expect(clearHeader).toContain("Max-Age=0");
    expect(clearHeader).not.toContain("Secure");

    expect(
      parseCookie(`other=1; ${SESSION_COOKIE_NAME}=${token}; foo=bar`, SESSION_COOKIE_NAME),
    ).toBe(token);
    expect(parseCookie("===; bad; catraca_session=", SESSION_COOKIE_NAME)).toBeNull();
    expect(parseCookie("catraca_session=%%%not-hex%%%", SESSION_COOKIE_NAME)).toBe(
      "%%%not-hex%%%",
    );
    expect(parseCookie(undefined, SESSION_COOKIE_NAME)).toBeNull();
  });
});
