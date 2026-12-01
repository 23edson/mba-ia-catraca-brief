import { type FormEvent, useEffect, useState } from "react";
import {
  ApiError,
  type AuthUser,
  listEvents,
  type PublicEvent,
  purchaseTicket,
} from "../api";
import { formatBrl } from "../lib/money";
import { navigate, onNavigate } from "../router";
import type { AuthStatus } from "./OrganizerGuard";

const CARD_RE = /^\d{16}$/;

export function StorefrontPage({
  user,
  status,
}: {
  user: AuthUser | null;
  status: AuthStatus;
}) {
  const [events, setEvents] = useState<PublicEvent[] | null>(null);
  const [error, setError] = useState(false);
  const [cards, setCards] = useState<Record<string, string>>({});
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [buyingId, setBuyingId] = useState<string | null>(null);

  useEffect(() => {
    listEvents()
      .then(setEvents)
      .catch(() => setError(true));
  }, []);

  const handleBuy = async (e: FormEvent, eventId: string) => {
    e.preventDefault();
    const cardNumber = (cards[eventId] ?? "").trim();
    if (!CARD_RE.test(cardNumber)) {
      setItemErrors((prev) => ({
        ...prev,
        [eventId]: "Informe um número de cartão válido com 16 dígitos.",
      }));
      return;
    }

    setItemErrors((prev) => ({ ...prev, [eventId]: "" }));
    setBuyingId(eventId);
    try {
      await purchaseTicket(eventId, cardNumber);
      navigate("/meus-ingressos");
    } catch (err) {
      if (err instanceof ApiError && err.code === "sold_out") {
        setEvents((prev) =>
          prev
            ? prev.map((ev) =>
                ev.id === eventId ? { ...ev, availableSeats: 0 } : ev,
              )
            : prev,
        );
      }
      setItemErrors((prev) => ({
        ...prev,
        [eventId]:
          err instanceof ApiError
            ? err.message
            : "Não foi possível concluir a compra.",
      }));
    } finally {
      setBuyingId(null);
    }
  };

  if (error) return <p role="alert">Não foi possível carregar os eventos.</p>;
  if (!events) return null;

  return (
    <section>
      <h1>Vitrine</h1>
      {events.length === 0 ? (
        <p>Nenhum evento disponível.</p>
      ) : (
        <ul>
          {events.map((ev) => (
            <li key={ev.id} style={{ marginBottom: "1.25rem" }}>
              <strong>{ev.name}</strong>
              <div>
                {new Date(ev.startsAt).toLocaleString("pt-BR", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </div>
              <div>{ev.location}</div>
              <div>{formatBrl(ev.priceCents)}</div>
              {ev.availableSeats <= 0 ? (
                <p>Ingressos esgotados</p>
              ) : (
                <>
                  <div>Vagas disponíveis: {ev.availableSeats}</div>
                  {status !== "loading" && !user && (
                    <p>
                      <a href="/entrar" onClick={onNavigate("/entrar")}>
                        Entre para comprar
                      </a>
                    </p>
                  )}
                  {user?.role === "participant" && (
                    <form onSubmit={(e) => handleBuy(e, ev.id)} noValidate>
                      <label htmlFor={`card-${ev.id}`}>
                        Cartão (16 dígitos)
                      </label>{" "}
                      <input
                        id={`card-${ev.id}`}
                        inputMode="numeric"
                        maxLength={16}
                        value={cards[ev.id] ?? ""}
                        onChange={(e) =>
                          setCards((prev) => ({
                            ...prev,
                            [ev.id]: e.target.value,
                          }))
                        }
                      />{" "}
                      <button type="submit" disabled={buyingId === ev.id}>
                        Comprar
                      </button>
                      {itemErrors[ev.id] && (
                        <p role="alert">{itemErrors[ev.id]}</p>
                      )}
                    </form>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
