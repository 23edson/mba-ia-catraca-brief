import type { FastifyInstance } from "fastify";
import { SESSION_COOKIE_NAME } from "./auth/cookies.js";
import { DEMO_PASSWORD } from "./db/seed.js";

export const ORG_A = "orga@demo.catraca";
export const ORG_B = "orgb@demo.catraca";
export const PARTICIPANT = "participante@demo.catraca";

export async function loginCookie(
  app: FastifyInstance,
  email: string,
): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email, password: DEMO_PASSWORD },
  });
  const header = res.headers["set-cookie"];
  const first = Array.isArray(header) ? header[0] : header;
  const token = (first ?? "").split(";")[0]?.replace(`${SESSION_COOKIE_NAME}=`, "");
  return `${SESSION_COOKIE_NAME}=${token}`;
}

export function isoInDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

export const validEvent = (over: Record<string, unknown> = {}) => ({
  name: "Show E1",
  startsAt: isoInDays(7),
  location: "Bar do Zé",
  capacity: 50,
  priceCents: 4990,
  ...over,
});
