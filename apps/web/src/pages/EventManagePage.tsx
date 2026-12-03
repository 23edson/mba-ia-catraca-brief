import { type FormEvent, useEffect, useState } from "react";
import {
  ApiError,
  cancelEvent,
  checkInEventTicket,
  getOrganizerDashboard,
  getOrganizerEvent,
  type OrganizerDashboard,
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
  const [dashboard, setDashboard] = useState<OrganizerDashboard | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [name, setName] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [location, setLocation] = useState("");
  const [capacity, setCapacity] = useState("");
  const [price, setPrice] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkInCode, setCheckInCode] = useState("");
  const [checkInBusy, setCheckInBusy] = useState(false);
  const [checkInFeedback, setCheckInFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  const load = (ev: OrganizerEvent) => {
    setEvent(ev);
    setConfirmingCancel(false);
    setName(ev.name);
    setStartsAt(isoToLocalInput(ev.startsAt));
    setLocation(ev.location);
    setCapacity(String(ev.capacity));
    setPrice(centsToInput(ev.priceCents));
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: load only sets state
  useEffect(() => {
    setEvent(null);
    setDashboard(null);
    setNotFound(false);
    setConfirmingCancel(false);
    setCheckInCode("");
    setCheckInFeedback(null);
    Promise.all([getOrganizerEvent(id), getOrganizerDashboard(id)])
      .then(([ev, dash]) => {
        load(ev);
        setDashboard(dash);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 404) setNotFound(true);
        else setMessage("Não foi possível carregar o evento.");
      });
  }, [id]);

  const refreshDashboard = async () => {
    const dash = await getOrganizerDashboard(id);
    setDashboard(dash);
  };

  const run = async (action: () => Promise<OrganizerEvent>) => {
    setMessage(null);
    setBusy(true);
    try {
      load(await action());
      await refreshDashboard();
    } catch (err) {
      setMessage(
        err instanceof ApiError ? err.message : "Operação não concluída.",
      );
    } finally {
      setBusy(false);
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

  const submitCheckIn = async (e: FormEvent) => {
    e.preventDefault();
    setCheckInFeedback(null);
    if (checkInCode.trim() === "") {
      setCheckInFeedback({ ok: false, text: "Informe o código do ingresso." });
      return;
    }
    setCheckInBusy(true);
    try {
      const res = await checkInEventTicket(id, checkInCode);
      setCheckInFeedback({ ok: true, text: res.message });
      setCheckInCode("");
      await refreshDashboard();
    } catch (err) {
      setCheckInFeedback({
        ok: false,
        text: err instanceof ApiError ? err.message : "Falha no check-in.",
      });
    } finally {
      setCheckInBusy(false);
    }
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

      {dashboard && (
        <section aria-label="Painel do evento">
          <h2>Painel do evento</h2>
          <dl>
            <div>
              <dt>Confirmados</dt>
              <dd>{dashboard.confirmedCount}</dd>
            </div>
            <div>
              <dt>Pendentes</dt>
              <dd>{dashboard.pendingCount}</dd>
            </div>
            <div>
              <dt>Check-ins</dt>
              <dd>{dashboard.checkedInCount}</dd>
            </div>
            <div>
              <dt>Vagas disponíveis</dt>
              <dd>{dashboard.availableSeats}</dd>
            </div>
            <div>
              <dt>Receita</dt>
              <dd>{formatBrl(dashboard.revenueCents)}</dd>
            </div>
            <div>
              <dt>Estornados</dt>
              <dd>{dashboard.refundedCount}</dd>
            </div>
          </dl>
        </section>
      )}

      <section aria-label="Check-in">
        <h2>Check-in</h2>
        {locked ? (
          <output>Evento cancelado</output>
        ) : (
          <form onSubmit={submitCheckIn} noValidate>
            <div>
              <label htmlFor="checkin-code">Código do ingresso</label>
              <input
                id="checkin-code"
                value={checkInCode}
                disabled={checkInBusy}
                onChange={(e) => setCheckInCode(e.target.value)}
              />
            </div>
            <button type="submit" disabled={checkInBusy}>
              Validar entrada
            </button>
            {checkInFeedback &&
              (checkInFeedback.ok ? (
                <output>{checkInFeedback.text}</output>
              ) : (
                <p role="alert">{checkInFeedback.text}</p>
              ))}
          </form>
        )}
      </section>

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
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => publishEvent(id))}
        >
          Publicar
        </button>
      )}
      {event.status === "published" &&
        (!confirmingCancel ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMessage(null);
              setConfirmingCancel(true);
            }}
          >
            Cancelar evento
          </button>
        ) : (
          <div>
            <p>Esta ação é irreversível. Deseja cancelar este evento?</p>
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => cancelEvent(id))}
            >
              Confirmar cancelamento
            </button>{" "}
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmingCancel(false)}
            >
              Voltar
            </button>
          </div>
        ))}
    </section>
  );
}
