import { type FormEvent, useEffect, useState } from "react";
import {
  ApiError,
  createEvent,
  listOrganizerEvents,
  type OrganizerEvent,
} from "../api";
import { localInputToIso } from "../lib/datetime";
import { parseBrlToCents } from "../lib/money";
import { onNavigate } from "../router";

export const STATUS_LABEL = {
  draft: "Rascunho",
  published: "Publicado",
  cancelled: "Cancelado",
} as const;

export function OrganizerEventsPage() {
  const [events, setEvents] = useState<OrganizerEvent[] | null>(null);
  const [name, setName] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [location, setLocation] = useState("");
  const [capacity, setCapacity] = useState("");
  const [price, setPrice] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    listOrganizerEvents()
      .then(setEvents)
      .catch(() => setEvents([]));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const iso = localInputToIso(startsAt);
    if (!iso) return setMessage("Informe uma data e hora de início válidas.");
    const priceCents = parseBrlToCents(price);
    if (priceCents === null)
      return setMessage("Informe um preço válido maior que zero (ex.: 49,90).");
    if (!name.trim()) return setMessage("Nome é obrigatório.");
    if (!location.trim()) return setMessage("Local é obrigatório.");
    const cap = capacity.trim() === "" ? Number.NaN : Number(capacity);
    setSubmitting(true);
    try {
      // NaN serializes as null and is rejected by the server with its 422 message.
      const created = await createEvent({
        name,
        startsAt: iso,
        location,
        capacity: cap,
        priceCents,
      });
      setEvents((prev) => [created, ...(prev ?? [])]);
      setName("");
      setStartsAt("");
      setLocation("");
      setCapacity("");
      setPrice("");
    } catch (err) {
      setMessage(
        err instanceof ApiError
          ? err.message
          : "Não foi possível criar o evento.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section>
      <h1>Área do organizador</h1>
      <h2>Meus eventos</h2>
      {events && events.length === 0 && <p>Nenhum evento criado ainda.</p>}
      <ul>
        {events?.map((ev) => (
          <li key={ev.id}>
            <a
              href={`/organizador/eventos/${ev.id}`}
              onClick={onNavigate(`/organizador/eventos/${ev.id}`)}
            >
              {ev.name}
            </a>{" "}
            — {STATUS_LABEL[ev.status]}
          </li>
        ))}
      </ul>
      <h2>Novo evento</h2>
      <form onSubmit={submit} noValidate>
        <div>
          <label htmlFor="ev-name">Nome</label>
          <input
            id="ev-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="ev-starts">Início</label>
          <input
            id="ev-starts"
            type="datetime-local"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="ev-location">Local</label>
          <input
            id="ev-location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="ev-capacity">Lotação</label>
          <input
            id="ev-capacity"
            inputMode="numeric"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="ev-price">Preço (R$)</label>
          <input
            id="ev-price"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </div>
        {message && <p role="alert">{message}</p>}
        <button type="submit" disabled={submitting}>
          Criar evento
        </button>
      </form>
    </section>
  );
}
