import type { FastifyInstance } from "fastify";
import { sha256Hex } from "../auth/crypto.js";

export interface PartnerKeyInfo {
  id: string;
  label: string;
}

declare module "fastify" {
  interface FastifyRequest {
    partnerKey: PartnerKeyInfo | null;
  }
}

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

export function registerPartnerAuth(app: FastifyInstance): void {
  if (!app.hasRequestDecorator("partnerKey")) {
    app.decorateRequest("partnerKey", null);
  }

  // Partner API accepts JSON only; drop default text/plain parser in this scope
  // so non-JSON bodies raise FST_ERR_CTP_INVALID_MEDIA_TYPE -> 422 invalid_request.
  app.removeContentTypeParser("text/plain");

  // Runs before body parsing so invalid/missing key always yields 401 before 422.
  app.addHook("onRequest", async (request, reply) => {
    const rawKey = request.headers["x-api-key"];
    if (typeof rawKey !== "string" || rawKey.trim().length === 0) {
      return reply.code(401).send({ error: "unauthorized" });
    }

    const keyHash = sha256Hex(rawKey);
    const res = await app.db.query<PartnerKeyInfo>(
      "SELECT id, label FROM partner_api_keys WHERE key_hash = $1 AND active = true LIMIT 1",
      [keyHash],
    );

    const row = res.rows[0];
    if (!row) {
      return reply.code(401).send({ error: "unauthorized" });
    }

    request.partnerKey = row;
  });

  app.setErrorHandler((error, _request, reply) => {
    if (isParserError(error)) {
      return reply.code(422).send({ error: "invalid_request" });
    }
    app.log.error(error);
    return reply.code(500).send({ error: "internal_error" });
  });
}
