import { useEffect, useState } from "react";
import { listEvents, type PublicEvent } from "../api";
import { formatBrl } from "../lib/money";

export function StorefrontPage() {
  const [events, setEvents] = useState<PublicEvent[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    listEvents()
      .then(setEvents)
      .catch(() => setError(true));
  }, []);

  if (error) return <p role="alert">Não foi possível carregar os eventos.</p>;
  if (!events) return null;

  return (
    <section>
      <h1>Vitrine</h1>
      {events.length === 0 ? (
        <p>Nenhum evento disponível.</p>
      ) : (
        <ul>
          {events.map((e) => (
            <li key={e.id}>
              <strong>{e.name}</strong>
              <div>
                {new Date(e.startsAt).toLocaleString("pt-BR", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </div>
              <div>{e.location}</div>
              <div>{formatBrl(e.priceCents)}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
