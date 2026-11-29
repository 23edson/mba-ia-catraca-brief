import type { FastifyInstance } from "fastify";

interface PublicEventRow {
  id: string;
  name: string;
  starts_at: Date;
  location: string;
  price_cents: number;
}

export default async function eventsRoutes(app: FastifyInstance): Promise<void> {
  // Public: no auth hook; cookies and API keys are ignored.
  app.get("/api/events", async () => {
    const res = await app.db.query<PublicEventRow>(
      `SELECT id, name, starts_at, location, price_cents
       FROM events WHERE status = 'published'
       ORDER BY starts_at ASC, id`,
    );
    return {
      events: res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        startsAt: r.starts_at.toISOString(),
        location: r.location,
        priceCents: r.price_cents,
      })),
    };
  });
}
