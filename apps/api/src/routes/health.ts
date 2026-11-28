import type { FastifyInstance } from "fastify";

export default async function healthRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.get("/api/health", async (_request, reply) => {
    try {
      await app.db.query("SELECT 1");
      return { status: "ok", db: "ok" };
    } catch {
      return reply.code(503).send({ status: "error", db: "unreachable" });
    }
  });
}
