import type { FastifyInstance } from "fastify";
import { computeAvailableSeats } from "../domain/tickets/index.js";

interface PublicEventRow {
  id: string;
  name: string;
  starts_at: Date;
  location: string;
  capacity: number;
  status: "draft" | "published" | "cancelled";
  price_cents: number;
  occupied_seats: number;
}

export default async function eventsRoutes(app: FastifyInstance): Promise<void> {
  // Public: no auth hook; cookies and API keys are ignored.
  app.get("/api/events", async () => {
    const res = await app.db.query<PublicEventRow>(
      `SELECT
         e.id,
         e.name,
         e.starts_at,
         e.location,
         e.capacity,
         e.status,
         e.price_cents,
         COUNT(t.id)::int AS occupied_seats
       FROM events e
       LEFT JOIN tickets t
         ON t.event_id = e.id AND t.status IN ('pending', 'confirmed')
       WHERE e.status = 'published'
       GROUP BY e.id
       ORDER BY e.starts_at ASC, e.id ASC`,
    );
    return {
      events: res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        startsAt: r.starts_at.toISOString(),
        location: r.location,
        priceCents: r.price_cents,
        availableSeats: computeAvailableSeats(r, r.occupied_seats),
      })),
    };
  });
}
