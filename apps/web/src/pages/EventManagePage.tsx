import { type FormEvent, useEffect, useState } from "react";
import {
  ApiError,
  getOrganizerEvent,
  type OrganizerEvent,
  patchEvent,
  publishEvent,
} from "../api";
import { isoToLocalInput, localInputToIso } from "../lib/datetime";
import { formatBrl, parseBrlToCents } from "../lib/money";
import { STATUS_LABEL } from "./OrganizerEventsPage";

const centsToInput = (c: number) => (c / 100).toFixed(2).replace(".", ",");

export function EventManagePage({ id }: { id: string }) {
  const [event, setEvent] = useState<OrganizerEvent | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [name, setName] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [location, setLocation] = useState("");
  const [capacity, setCapacity] = useState("");
  const [price, setPrice] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const load = (ev: OrganizerEvent) => {
    setEvent(ev);
    setName(ev.name);
    setStartsAt(isoToLocalInput(ev.startsAt));
    setLocation(ev.location);
    setCapacity(String(ev.capacity));
    setPrice(centsToInput(ev.priceCents));
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: load only sets state
  useEffect(() => {
    setEvent(null);
    setNotFound(false);
    getOrganizerEvent(id)
      .then(load)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 404) setNotFound(true);
        else setMessage("Não foi possível carregar o evento.");
      });
  }, [id]);

  const run = async (action: () => Promise<OrganizerEvent>) => {
    setMessage(null);
    try {
      load(await action());
    } catch (err) {
      setMessage(
        err instanceof ApiError ? err.message : "Operação não concluída.",
      );
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const iso = localInputToIso(startsAt);
    if (!iso) return setMessage("Informe uma data e hora de início válidas.");
    const priceCents = parseBrlToCents(price);
    if (priceCents === null)
      return setMessage("Informe um preço válido maior que zero (ex.: 49,90).");
    const cap = capacity.trim() === "" ? Number.NaN : Number(capacity);
    void run(() =>
      patchEvent(id, {
        name,
        startsAt: iso,
        location,
        capacity: cap,
        priceCents,
      }),
    );
  };

  if (notFound) return <p>Evento não encontrado</p>;
  if (!event) return message ? <p role="alert">{message}</p> : null;

  const locked = event.status === "cancelled";
  return (
    <section>
      <h1>{event.name}</h1>
      <p>
        Status: <strong>{STATUS_LABEL[event.status]}</strong> ·{" "}
        {formatBrl(event.priceCents)}
      </p>
      <form onSubmit={save} noValidate>
        <div>
          <label htmlFor="m-name">Nome</label>
          <input
            id="m-name"
            value={name}
            disabled={locked}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="m-starts">Início</label>
          <input
            id="m-starts"
            type="datetime-local"
            value={startsAt}
            disabled={locked}
            onChange={(e) => setStartsAt(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="m-location">Local</label>
          <input
            id="m-location"
            value={location}
            disabled={locked}
            onChange={(e) => setLocation(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="m-capacity">Lotação</label>
          <input
            id="m-capacity"
            inputMode="numeric"
            value={capacity}
            disabled={locked}
            onChange={(e) => setCapacity(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="m-price">Preço (R$)</label>
          <input
            id="m-price"
            value={price}
            disabled={locked}
            onChange={(e) => setPrice(e.target.value)}
          />
        </div>
        {message && <p role="alert">{message}</p>}
        <button type="submit" disabled={locked}>
          Salvar
        </button>
      </form>
      {event.status === "draft" && (
        <button type="button" onClick={() => run(() => publishEvent(id))}>
          Publicar
        </button>
      )}
    </section>
  );
}
