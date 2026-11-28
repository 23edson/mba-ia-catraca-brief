import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  parseCookie,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
} from "../auth/cookies.js";
import {
  generateId,
  generateSessionToken,
  hashPassword,
  sha256Hex,
  verifyDummyPassword,
  verifyPassword,
} from "../auth/crypto.js";
import {
  registerOrganizerScope,
  requireAuth,
  type UserRole,
} from "../plugins/session-auth.js";

const registerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z
    .string()
    .trim()
    .email()
    .transform((v) => v.toLowerCase()),
  password: z.string().min(6).max(128),
});

const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .transform((v) => v.toLowerCase()),
  password: z.string().min(1),
});

const VALID_TOKEN_RE = /^[0-9a-f]{64}$/;

function isParserError(error: unknown): boolean {
  if (error instanceof SyntaxError) {
    return true;
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("FST_ERR_CTP_")) {
      return true;
    }
  }
  return false;
}

export default async function authRoutes(app: FastifyInstance): Promise<void> {
  if (!app.hasRequestDecorator("user")) {
    app.decorateRequest("user", null);
  }

  app.setErrorHandler((error, _request, reply) => {
    if (isParserError(error)) {
      return reply.code(422).send({
        error: "invalid_request",
        message: "Corpo da requisição inválido.",
      });
    }
    app.log.error(error);
    return reply.code(500).send({ error: "internal_error" });
  });

  app.post("/api/auth/register", async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(422).send({
        error: "invalid_request",
        message: "Dados de cadastro inválidos.",
      });
    }

    const { name, email, password } = parsed.data;
    const passwordHash = await hashPassword(password);
    const userId = generateId("usr");
    const rawToken = generateSessionToken();
    const tokenHash = sha256Hex(rawToken);

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO users (id, name, email, password_hash, role)
         VALUES ($1, $2, $3, $4, 'participant')`,
        [userId, name, email, passwordHash],
      );
      await client.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at)
         VALUES ($1, $2, now() + make_interval(secs => $3))`,
        [tokenHash, userId, SESSION_TTL_SECONDS],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      if ((err as { code?: string }).code === "23505") {
        return reply.code(409).send({
          error: "email_already_registered",
          message: "Este e-mail já está cadastrado.",
        });
      }
      throw err;
    } finally {
      client.release();
    }

    reply.header("Set-Cookie", buildSessionCookieHeader(rawToken));
    return reply.code(201).send({
      user: {
        id: userId,
        name,
        email,
        role: "participant" as const,
      },
    });
  });

  app.post("/api/auth/login", async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(422).send({
        error: "invalid_request",
        message: "Informe e-mail e senha válidos.",
      });
    }

    const { email, password } = parsed.data;
    const res = await app.db.query<{
      id: string;
      name: string;
      email: string;
      password_hash: string;
      role: UserRole;
    }>(
      "SELECT id, name, email, password_hash, role FROM users WHERE lower(email) = $1 LIMIT 1",
      [email],
    );

    const user = res.rows[0];
    if (!user) {
      await verifyDummyPassword(password);
      return reply.code(401).send({
        error: "invalid_credentials",
        message: "E-mail ou senha inválidos.",
      });
    }

    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) {
      return reply.code(401).send({
        error: "invalid_credentials",
        message: "E-mail ou senha inválidos.",
      });
    }

    const rawToken = generateSessionToken();
    const tokenHash = sha256Hex(rawToken);
    await app.db.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, now() + make_interval(secs => $3))`,
      [tokenHash, user.id, SESSION_TTL_SECONDS],
    );

    reply.header("Set-Cookie", buildSessionCookieHeader(rawToken));
    return reply.code(200).send({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  });

  app.get("/api/auth/me", { preHandler: [requireAuth] }, async (request) => ({
    user: request.user,
  }));

  app.post("/api/auth/logout", async (request, reply) => {
    const rawToken = parseCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    if (rawToken && VALID_TOKEN_RE.test(rawToken)) {
      await app.db.query("DELETE FROM sessions WHERE token_hash = $1", [
        sha256Hex(rawToken),
      ]);
    }
    reply.header("Set-Cookie", buildClearSessionCookieHeader());
    return reply.code(200).send({ ok: true });
  });

  await app.register(async (orgApp) => {
    registerOrganizerScope(orgApp);
    orgApp.get("/api/organizer/me", async (request) => ({
      user: request.user,
    }));
  });
}
