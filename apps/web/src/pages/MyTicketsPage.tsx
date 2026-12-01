import { useEffect, useState } from "react";
import {
  type AuthUser,
  listMyTickets,
  type ParticipantTicket,
  type TicketStatus,
} from "../api";
import { formatBrl } from "../lib/money";
import { onNavigate } from "../router";
import type { AuthStatus } from "./OrganizerGuard";

export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  pending: "pendente",
  confirmed: "confirmado",
  declined: "recusado",
  cancelled: "cancelado",
  refunded: "estornado",
};

export function MyTicketsPage({
  user,
  status,
}: {
  user: AuthUser | null;
  status: AuthStatus;
}) {
  const [tickets, setTickets] = useState<ParticipantTicket[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (status !== "authenticated" || user?.role !== "participant") {
      setTickets(null);
      return;
    }
    let active = true;
    setError(false);
    listMyTickets()
      .then((rows) => {
        if (active) setTickets(rows);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [status, user?.role]);

  if (status === "loading") return null;

  if (!user) {
    return (
      <section>
        <h1>Meus ingressos</h1>
        <p>
          Faça{" "}
          <a href="/entrar" onClick={onNavigate("/entrar")}>
            login
          </a>{" "}
          para consultar seus ingressos.
        </p>
      </section>
    );
  }

  if (user.role !== "participant") {
    return (
      <section>
        <h1>Meus ingressos</h1>
        <p>Acesso restrito a participantes.</p>
      </section>
    );
  }

  return (
    <section>
      <h1>Meus ingressos</h1>
      {error && <p role="alert">Não foi possível carregar seus ingressos.</p>}
      {tickets && tickets.length === 0 && (
        <p>Nenhum ingresso comprado ainda.</p>
      )}
      {tickets && tickets.length > 0 && (
        <ul>
          {tickets.map((t) => (
            <li key={t.ticketId} style={{ marginBottom: "1rem" }}>
              <strong>{t.eventName}</strong>
              <div>
                Status: <strong>{TICKET_STATUS_LABEL[t.status]}</strong>
              </div>
              <div>
                Código: <code>{t.code}</code>
              </div>
              <div>Valor: {formatBrl(t.priceCents)}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
