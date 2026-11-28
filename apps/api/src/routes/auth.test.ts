import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import {
  generateSessionToken,
  SCRYPT_N,
  sha256Hex,
} from "../auth/crypto.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "../db/migrate.js";
import { createPool } from "../db/pool.js";
import { DEMO_PARTNER_API_KEY, DEMO_PASSWORD, runSeed } from "../db/seed.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);

function getSetCookieHeader(header: string | string[] | undefined): string {
  if (Array.isArray(header)) return header[0] ?? "";
  return header ?? "";
}

function extractToken(setCookie: string): string {
  const firstPart = setCookie.split(";")[0] ?? "";
  return firstPart.replace(`${SESSION_COOKIE_NAME}=`, "");
}

describe("routes/auth", () => {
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

  it("registers participant atomically, normalizes email, stores scrypt hash and hashed session token, and sets non-Secure HttpOnly cookie", async () => {
    const app = await buildApp({ pool });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: {
          name: "  Nova Participante  ",
          email: "  Nova.Participante@Example.com  ",
          password: "password123",
        },
      });

      expect(res.statusCode).toBe(201);
      const body = res.json() as {
        user: { id: string; name: string; email: string; role: string };
      };
      expect(body.user.name).toBe("Nova Participante");
      expect(body.user.email).toBe("nova.participante@example.com");
      expect(body.user.role).toBe("participant");

      const setCookie = getSetCookieHeader(res.headers["set-cookie"]);
      expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).toContain("Path=/");
      expect(setCookie).not.toContain("Secure");

      const rawToken = extractToken(setCookie);
      expect(rawToken).toMatch(/^[0-9a-f]{64}$/);

      const userRow = await pool.query<{
        password_hash: string;
        role: string;
      }>("SELECT password_hash, role FROM users WHERE id = $1", [body.user.id]);
      expect(userRow.rows[0]?.role).toBe("participant");
      expect(userRow.rows[0]?.password_hash).toMatch(
        new RegExp(`^scrypt\\$${SCRYPT_N}\\$[0-9a-f]{32}\\$[0-9a-f]{128}$`),
      );

      const sessionRow = await pool.query<{ token_hash: string }>(
        "SELECT token_hash FROM sessions WHERE user_id = $1",
        [body.user.id],
      );
      expect(sessionRow.rows).toHaveLength(1);
      expect(sessionRow.rows[0]?.token_hash).toBe(sha256Hex(rawToken));
      expect(sessionRow.rows[0]?.token_hash).not.toBe(rawToken);
    } finally {
      await app.close();
    }
  });

  it("ignores client-supplied role in register payload (always creates participant)", async () => {
    const app = await buildApp({ pool });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: {
          name: "Tentativa",
          email: "escalate@example.com",
          password: "password123",
          role: "organizer",
        },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().user.role).toBe("participant");

      const cookiePair = getSetCookieHeader(res.headers["set-cookie"]).split(
        ";",
      )[0];
      const orgCheck = await app.inject({
        method: "GET",
        url: "/api/organizer/me",
        headers: { cookie: cookiePair },
      });
      expect(orgCheck.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("rejects duplicate registration differing by email case or whitespace with 409 and exact message", async () => {
    const app = await buildApp({ pool });
    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: {
          name: "Ana",
          email: "Ana@Example.com",
          password: "password123",
        },
      });
      expect(first.statusCode).toBe(201);

      const dup = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: {
          name: "Outra Ana",
          email: "  ana@example.com  ",
          password: "password456",
        },
      });
      expect(dup.statusCode).toBe(409);
      expect(dup.json()).toEqual({
        error: "email_already_registered",
        message: "Este e-mail já está cadastrado.",
      });
    } finally {
      await app.close();
    }
  });

  it("handles 5 concurrent registrations for the same email cleanly (1x 201, 4x 409, zero 500)", async () => {
    const app = await buildApp({ pool });
    try {
      const variants = [
        "race@example.com",
        "RACE@example.com",
        "  Race@Example.com ",
        "race@EXAMPLE.COM",
        "rAcE@example.com",
      ];

      const responses = await Promise.all(
        variants.map((email) =>
          app.inject({
            method: "POST",
            url: "/api/auth/register",
            payload: { name: "Race User", email, password: "password123" },
          }),
        ),
      );

      const codes = responses.map((r) => r.statusCode).sort((a, b) => a - b);
      expect(codes).toEqual([201, 409, 409, 409, 409]);

      for (const r of responses.filter((x) => x.statusCode === 409)) {
        expect(r.json()).toEqual({
          error: "email_already_registered",
          message: "Este e-mail já está cadastrado.",
        });
      }

      const countRes = await pool.query<{ count: string }>(
        "SELECT COUNT(*) AS count FROM users WHERE lower(email) = 'race@example.com'",
      );
      expect(Number(countRes.rows[0]?.count)).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("rejects invalid registration payload with 422", async () => {
    const app = await buildApp({ pool });
    try {
      const badName = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { name: "   ", email: "ok@example.com", password: "password123" },
      });
      expect(badName.statusCode).toBe(422);

      const badEmail = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { name: "Ok", email: "not-an-email", password: "password123" },
      });
      expect(badEmail.statusCode).toBe(422);

      const badPass = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { name: "Ok", email: "ok@example.com", password: "123" },
      });
      expect(badPass.statusCode).toBe(422);
      expect(badPass.headers["set-cookie"]).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("logs in seeded organizer and returns current user via GET /api/auth/me", async () => {
    const app = await buildApp({ pool });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "ORGA@demo.catraca", password: DEMO_PASSWORD },
      });
      expect(login.statusCode).toBe(200);
      expect(login.json()).toEqual({
        user: {
          id: "usr_orga",
          name: "Organizador A",
          email: "orga@demo.catraca",
          role: "organizer",
        },
      });

      const setCookie = getSetCookieHeader(login.headers["set-cookie"]);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).toContain("Path=/");
      expect(setCookie).not.toContain("Secure");

      const cookiePair = setCookie.split(";")[0];
      const me = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: cookiePair },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json()).toEqual(login.json());
    } finally {
      await app.close();
    }
  });

  it("rejects wrong password and unknown email with identical 401 and no cookie", async () => {
    const app = await buildApp({ pool });
    try {
      const wrongPass = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "participante@demo.catraca", password: "wrong" },
      });
      const unknownEmail = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "desconhecido@example.com", password: "wrong" },
      });

      expect(wrongPass.statusCode).toBe(401);
      expect(unknownEmail.statusCode).toBe(401);
      expect(wrongPass.json()).toEqual(unknownEmail.json());
      expect(wrongPass.headers["set-cookie"]).toBeUndefined();
      expect(unknownEmail.headers["set-cookie"]).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("rejects login with invalid Content-Type or malformed JSON with 422 (never 500)", async () => {
    const app = await buildApp({ pool });
    try {
      const textPlain = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { "content-type": "text/plain" },
        payload: "not-json",
      });
      expect(textPlain.statusCode).toBe(422);

      const xml = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { "content-type": "application/xml" },
        payload: "<x/>",
      });
      expect(xml.statusCode).toBe(422);

      const badJson = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { "content-type": "application/json" },
        payload: "{bad",
      });
      expect(badJson.statusCode).toBe(422);
    } finally {
      await app.close();
    }
  });

  it("logout deletes session row immediately, revokes cookie, and is idempotent without cookie", async () => {
    const app = await buildApp({ pool });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "participante@demo.catraca", password: DEMO_PASSWORD },
      });
      const setCookie = getSetCookieHeader(login.headers["set-cookie"]);
      const rawToken = extractToken(setCookie);
      const cookiePair = setCookie.split(";")[0];

      const logout = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: { cookie: cookiePair },
      });
      expect(logout.statusCode).toBe(200);
      expect(getSetCookieHeader(logout.headers["set-cookie"])).toContain(
        "Max-Age=0",
      );

      const dbRow = await pool.query(
        "SELECT 1 FROM sessions WHERE token_hash = $1",
        [sha256Hex(rawToken)],
      );
      expect(dbRow.rowCount).toBe(0);

      const meAfter = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: cookiePair },
      });
      expect(meAfter.statusCode).toBe(401);

      // Idempotent cookie-less logout
      const logoutNoCookie = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
      });
      expect(logoutNoCookie.statusCode).toBe(200);
      expect(logoutNoCookie.json()).toEqual({ ok: true });
      expect(
        getSetCookieHeader(logoutNoCookie.headers["set-cookie"]),
      ).toContain("Max-Age=0");
    } finally {
      await app.close();
    }
  });

  it("rejects expired session cookie and malformed cookie token with 401 and clears cookie", async () => {
    const app = await buildApp({ pool });
    try {
      const expiredToken = generateSessionToken();
      const expiredHash = sha256Hex(expiredToken);
      await pool.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at)
         VALUES ($1, 'usr_participant', now() - interval '1 minute')`,
        [expiredHash],
      );

      const expiredRes = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${expiredToken}` },
      });
      expect(expiredRes.statusCode).toBe(401);
      expect(getSetCookieHeader(expiredRes.headers["set-cookie"])).toContain(
        "Max-Age=0",
      );

      const remaining = await pool.query(
        "SELECT 1 FROM sessions WHERE token_hash = $1",
        [expiredHash],
      );
      expect(remaining.rowCount).toBe(0);

      const malformedRes = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: `${SESSION_COOKIE_NAME}=%%%not-hex%%%` },
      });
      expect(malformedRes.statusCode).toBe(401);
      expect(malformedRes.json().error).toBe("unauthorized");

      const emptyCookieRes = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: `${SESSION_COOKIE_NAME}=` },
      });
      expect(emptyCookieRes.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("enforces R13 role checks on /api/organizer/me", async () => {
    const app = await buildApp({ pool });
    try {
      expect(
        (await app.inject({ method: "GET", url: "/api/organizer/me" }))
          .statusCode,
      ).toBe(401);

      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/organizer/me",
            headers: { "x-api-key": DEMO_PARTNER_API_KEY },
          })
        ).statusCode,
      ).toBe(401);

      const pLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "participante@demo.catraca", password: DEMO_PASSWORD },
      });
      const pCookie = getSetCookieHeader(pLogin.headers["set-cookie"]).split(
        ";",
      )[0];
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/organizer/me",
            headers: { cookie: pCookie },
          })
        ).statusCode,
      ).toBe(403);

      const oLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "orga@demo.catraca", password: DEMO_PASSWORD },
      });
      const oCookie = getSetCookieHeader(oLogin.headers["set-cookie"]).split(
        ";",
      )[0];
      const oRes = await app.inject({
        method: "GET",
        url: "/api/organizer/me",
        headers: { cookie: oCookie },
      });
      expect(oRes.statusCode).toBe(200);
      expect(oRes.json().user.id).toBe("usr_orga");
    } finally {
      await app.close();
    }
  });
});
