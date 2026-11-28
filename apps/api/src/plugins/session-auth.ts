import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  buildClearSessionCookieHeader,
  parseCookie,
  SESSION_COOKIE_NAME,
} from "../auth/cookies.js";
import { sha256Hex } from "../auth/crypto.js";

export type UserRole = "participant" | "organizer";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

const VALID_TOKEN_RE = /^[0-9a-f]{64}$/;

export async function resolveSessionUser(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<SessionUser | null> {
  const rawToken = parseCookie(request.headers.cookie, SESSION_COOKIE_NAME);
  if (!rawToken) {
    request.user = null;
    return null;
  }

  if (!VALID_TOKEN_RE.test(rawToken)) {
    reply.header("Set-Cookie", buildClearSessionCookieHeader());
    request.user = null;
    return null;
  }

  const tokenHash = sha256Hex(rawToken);
  const res = await request.server.db.query<{
    id: string;
    name: string;
    email: string;
    role: UserRole;
    expires_at: Date;
  }>(
    `SELECT u.id, u.name, u.email, u.role, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
     LIMIT 1`,
    [tokenHash],
  );

  const row = res.rows[0];
  if (!row) {
    reply.header("Set-Cookie", buildClearSessionCookieHeader());
    request.user = null;
    return null;
  }

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await request.server.db.query("DELETE FROM sessions WHERE token_hash = $1", [
      tokenHash,
    ]);
    reply.header("Set-Cookie", buildClearSessionCookieHeader());
    request.user = null;
    return null;
  }

  const user: SessionUser = {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
  };
  request.user = user;
  return user;
}

export async function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const user = await resolveSessionUser(request, reply);
  if (!user) {
    return reply.code(401).send({
      error: "unauthorized",
      message: "Autenticação obrigatória.",
    });
  }
}

export async function requireParticipant(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const user = await resolveSessionUser(request, reply);
  if (!user) {
    return reply.code(401).send({
      error: "unauthorized",
      message: "Autenticação obrigatória.",
    });
  }
  if (user.role !== "participant") {
    return reply.code(403).send({
      error: "forbidden",
      message: "Acesso restrito a participantes.",
    });
  }
}

export async function requireOrganizer(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const user = await resolveSessionUser(request, reply);
  if (!user) {
    return reply.code(401).send({
      error: "unauthorized",
      message: "Autenticação obrigatória.",
    });
  }
  if (user.role !== "organizer") {
    return reply.code(403).send({
      error: "forbidden",
      message: "Acesso restrito a organizadores.",
    });
  }
}

export function registerOrganizerScope(app: FastifyInstance): void {
  if (!app.hasRequestDecorator("user")) {
    app.decorateRequest("user", null);
  }
  app.addHook("onRequest", requireOrganizer);
}
