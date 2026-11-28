import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "../db/migrate.js";
import { createPool } from "../db/pool.js";
import { DEMO_PARTNER_API_KEY, DEMO_PASSWORD, runSeed } from "../db/seed.js";
import { registerPartnerAuth } from "./partner-auth.js";
import { registerOrganizerScope } from "./session-auth.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);

function extractCookiePair(setCookie: string | string[] | undefined): string {
  const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  expect(header).toBeDefined();
  return (header ?? "").split(";")[0] ?? "";
}

describe("isolated auth plugins (partner-auth & organizerScope)", () => {
  beforeAll(async () => {
    await runMigrations(pool);
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE sessions, users, partner_api_keys CASCADE");
    await runSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  async function buildTestApp() {
    const app = await buildApp({ pool });
    await app.register(async (partnerApp) => {
      registerPartnerAuth(partnerApp);
      partnerApp.post("/api/partner/probe", async (request) => ({
        ok: true,
        partnerId: request.partnerKey?.id,
        body: request.body,
      }));
    });
    await app.register(async (orgApp) => {
      registerOrganizerScope(orgApp);
      orgApp.get("/api/organizer/probe-a", async (request) => ({
        route: "a",
        userId: request.user?.id,
      }));
      orgApp.post("/api/organizer/probe-b", async (request) => ({
        route: "b",
        userId: request.user?.id,
      }));
    });
    return app;
  }

  it("rejects missing key, wrong key, and valid session cookie with 401 unauthorized", async () => {
    const app = await buildTestApp();
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "orga@demo.catraca", password: DEMO_PASSWORD },
      });
      const orgCookie = extractCookiePair(login.headers["set-cookie"]);
      expect(orgCookie).toContain(`${SESSION_COOKIE_NAME}=`);

      const missing = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        payload: { ok: true },
      });
      expect(missing.statusCode).toBe(401);
      expect(missing.json()).toEqual({ error: "unauthorized" });

      const wrong = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: { "x-api-key": "wrong-key" },
        payload: { ok: true },
      });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json()).toEqual({ error: "unauthorized" });

      const cookieOnly = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: { cookie: orgCookie },
        payload: { ok: true },
      });
      expect(cookieOnly.statusCode).toBe(401);
      expect(cookieOnly.json()).toEqual({ error: "unauthorized" });
    } finally {
      await app.close();
    }
  });

  it("returns 401 unauthorized for invalid key + malformed JSON or text/plain before body parsing", async () => {
    const app = await buildTestApp();
    try {
      const malformedMissingKey = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: { "content-type": "application/json" },
        payload: "{invalid",
      });
      expect(malformedMissingKey.statusCode).toBe(401);
      expect(malformedMissingKey.json()).toEqual({ error: "unauthorized" });

      const malformedWrongKey = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: {
          "x-api-key": "wrong",
          "content-type": "application/json",
        },
        payload: "{invalid",
      });
      expect(malformedWrongKey.statusCode).toBe(401);
      expect(malformedWrongKey.json()).toEqual({ error: "unauthorized" });

      const textPlainWrongKey = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: {
          "x-api-key": "wrong",
          "content-type": "text/plain",
        },
        payload: "hello",
      });
      expect(textPlainWrongKey.statusCode).toBe(401);
      expect(textPlainWrongKey.json()).toEqual({ error: "unauthorized" });
    } finally {
      await app.close();
    }
  });

  it("returns 422 invalid_request for valid key + malformed JSON, empty JSON, or Content-Type text/plain", async () => {
    const app = await buildTestApp();
    try {
      const malformedJson = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: {
          "x-api-key": DEMO_PARTNER_API_KEY,
          "content-type": "application/json",
        },
        payload: "{invalid",
      });
      expect(malformedJson.statusCode).toBe(422);
      expect(malformedJson.json()).toEqual({ error: "invalid_request" });

      const emptyJson = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: {
          "x-api-key": DEMO_PARTNER_API_KEY,
          "content-type": "application/json",
        },
        payload: "",
      });
      expect(emptyJson.statusCode).toBe(422);
      expect(emptyJson.json()).toEqual({ error: "invalid_request" });

      const textPlain = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: {
          "x-api-key": DEMO_PARTNER_API_KEY,
          "content-type": "text/plain",
        },
        payload: "hello",
      });
      expect(textPlain.statusCode).toBe(422);
      expect(textPlain.json()).toEqual({ error: "invalid_request" });
    } finally {
      await app.close();
    }
  });

  it("allows valid seeded X-Api-Key with valid JSON without affecting sibling cookie routes", async () => {
    const app = await buildTestApp();
    try {
      const okPartner = await app.inject({
        method: "POST",
        url: "/api/partner/probe",
        headers: {
          "x-api-key": DEMO_PARTNER_API_KEY,
          "content-type": "application/json",
        },
        payload: JSON.stringify({ hello: "world" }),
      });
      expect(okPartner.statusCode).toBe(200);
      expect(okPartner.json()).toEqual({
        ok: true,
        partnerId: "key_demo_partner",
        body: { hello: "world" },
      });

      // Sibling web route keeps its own JSON/validation behavior
      const loginOk = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "participante@demo.catraca", password: DEMO_PASSWORD },
      });
      expect(loginOk.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("registerOrganizerScope enforces 401/403/200 across all routes mounted inside the scope", async () => {
    const app = await buildTestApp();
    try {
      const pLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "participante@demo.catraca", password: DEMO_PASSWORD },
      });
      const pCookie = extractCookiePair(pLogin.headers["set-cookie"]);

      const oLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "orga@demo.catraca", password: DEMO_PASSWORD },
      });
      const oCookie = extractCookiePair(oLogin.headers["set-cookie"]);

      for (const req of [
        { method: "GET" as const, url: "/api/organizer/probe-a" },
        { method: "POST" as const, url: "/api/organizer/probe-b" },
      ]) {
        expect((await app.inject(req)).statusCode).toBe(401);
        expect(
          (
            await app.inject({
              ...req,
              headers: { "x-api-key": DEMO_PARTNER_API_KEY },
            })
          ).statusCode,
        ).toBe(401);
        expect(
          (await app.inject({ ...req, headers: { cookie: pCookie } }))
            .statusCode,
        ).toBe(403);
        expect(
          (await app.inject({ ...req, headers: { cookie: oCookie } }))
            .statusCode,
        ).toBe(200);
      }
    } finally {
      await app.close();
    }
  });
});
