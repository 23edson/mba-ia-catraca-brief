# Technical Specification: F06 — Check-in e Painel do Organizador

## 1. Technical Overview

**What:**
Implementa o módulo transacional de check-in (`apps/api/src/domain/tickets/check-in.ts`), os endpoints autenticados de check-in (`POST /api/organizer/events/:id/check-in`) e painel do organizador (`GET /api/organizer/events/:id/dashboard`), a integração dessas capacidades na página `/organizador/eventos/:id` (`EventManagePage.tsx`) e o step de regressão E2E da convergência da Wave 4 (`scripts/e2e/steps/60-checkin-dashboard.sh`).

**Why:**
Fecha o fluxo de ponta a ponta da plataforma Catraca convergindo todas as entregas anteriores (`F02` eventos/guard de propriedade, `F03` ingressos da vitrine e cálculo de vagas, `F04` ingressos de parceiro e `checkedIn`, `F05` cancelamento e estorno) em uma operação atômica de validação de entrada (`R10`) e agregação financeira/operacional em tempo real (`R12`).

**Scope:**
- **Included:**
  - Módulo transacional `checkInTicket` em `apps/api/src/domain/tickets/check-in.ts` com lock pessimista na linha do evento (`ADR-001`) e atualização condicional atômica de `used_at` (`R10`).
  - Endpoint `POST /api/organizer/events/:id/check-in` com validação Zod (`trim` + uppercase), guard `registerOrganizerScope` + `findOwnedEventOr404` (`R13`) e precedência exata de 5 passos (`R10`).
  - Endpoint `GET /api/organizer/events/:id/dashboard` agregando ingressos da vitrine e de parceiros (`R03`, `R05`, `R12`, `R13`).
  - Painel com os 6 indicadores (`Confirmados`, `Pendentes`, `Check-ins`, `Vagas disponíveis`, `Receita`, `Estornados`) e formulário de check-in em `EventManagePage.tsx`.
  - Step E2E `scripts/e2e/steps/60-checkin-dashboard.sh` cobrindo `F06` e a convergência `F04 + F05 + F06` (`AC-F06-4`).
- **Excluded:**
  - Atualização em tempo real via WebSocket/SSE ou polling automático no frontend (recarregamento após mutação ou reload da página é suficiente).
  - Leitor de QR Code por câmera ou impressão de ingressos.
  - Novas migrations SQL (a coluna `tickets.used_at` e o índice `idx_tickets_event_status` já existem em `003_tickets_and_payment_jobs.sql`).

---

## 2. Architecture Impact

### Affected Components
- `apps/api/src/domain/tickets/check-in.ts` (New)
- `apps/api/src/domain/tickets/index.ts` (Modified)
- `apps/api/src/routes/organizer-event-checkin.ts` (New)
- `apps/web/src/api.ts` (Modified)
- `apps/web/src/pages/EventManagePage.tsx` (Modified)
- `scripts/e2e/steps/60-checkin-dashboard.sh` (New)

### Data Flow
```mermaid
graph TD
    A["Organizador (/organizador/eventos/:id)"] --> B["EventManagePage.tsx"]
    B --> C["apps/web/src/api.ts"]
    C -->|"POST /api/organizer/events/:id/check-in"| D["organizer-event-checkin.ts"]
    C -->|"GET /api/organizer/events/:id/dashboard"| D
    D -->|"registerOrganizerScope + findOwnedEventOr404 (R13)"| E["owned-event.ts"]
    D -->|"checkInTicket (ADR-001)"| F["domain/tickets/check-in.ts"]
    F -->|"SELECT ... FOR UPDATE events -> tickets"| G["PostgreSQL (events, tickets)"]
    D -->|"SELECT agregado R12"| G
    H["GET /api/partner/tickets/:ticketId (F04)"] -->|"used_at IS NOT NULL -> checkedIn: true"| G
```

---

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Fronteira de escrita e concorrência no check-in (`ADR-001`, `R10`) | `checkInTicket` em `apps/api/src/domain/tickets/check-in.ts` abre transação `READ COMMITTED`, adquire `SELECT ... FOR UPDATE` em `events WHERE id = $1 AND organizer_id = $2` primeiro, depois `SELECT ... FOR UPDATE` no ticket por `(code, event_id)` e executa `UPDATE tickets SET used_at = now() ... WHERE id = $1 AND status = 'confirmed' AND used_at IS NULL`. | `UPDATE` direto sem lock na linha do evento. | Um único lock pessimista na linha do evento preserva a ordem global `events -> payment_jobs -> tickets` (`ADR-001`) e elimina deadlocks/races com `cancelEvent` (`F05`) e `reserveSeat` (`F03`). |
| Endpoint dedicado para o painel (`R12`) | Novo `GET /api/organizer/events/:id/dashboard` retornando as 6 métricas de `R12`. | Embutir `dashboard` no payload de `GET /api/organizer/events/:id`. | Mantém `GET /api/organizer/events/:id` intacto para os contratos/testes existentes de `F02`/`F05` e permite recarregar o painel de forma independente após check-in ou edição. |
| Mapeamento HTTP dos 5 desfechos de `R10` | `200 OK` para `Entrada liberada`; `404` (`ticket_invalid`) para código inexistente/outro evento; `409` (`event_cancelled`, `ticket_not_confirmed`, `ticket_already_used`) para conflitos de estado; `422` para código vazio. | Retornar `200 OK` com `{ admitted: false }` para todos os desfechos. | Status semânticos (`404`/`409`/`422`) integram diretamente com `ApiError` em `apps/web/src/api.ts` e tornam testes HTTP/CLI autoexplicativos sem inspecionar flags booleanas. |
| Isolamento de propriedade (`ADR-003`, `R13`) | Ambos os endpoints rodam sob `registerOrganizerScope` e validam propriedade via `findOwnedEventOr404` (`WHERE id = $1 AND organizer_id = $2` → `404`). | Middleware próprio ou retorno `403` para outro organizador. | Reusa exatamente o guard centralizado de `F02`, garantindo `401` para visitante, `403` para participante e `404` indistinguível para evento alheio/inexistente. |

---

## 4. Component Overview

### Frontend
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/web/src/api.ts` | Modified | Cliente HTTP tipado | Adicionar `OrganizerDashboard`, `CheckInResponse`, `getOrganizerDashboard(id)` e `checkInEventTicket(id, code)`. |
| `apps/web/src/pages/EventManagePage.tsx` | Modified | Painel e check-in do evento | Carregar e exibir os 6 indicadores (`Confirmados`, `Pendentes`, `Check-ins`, `Vagas disponíveis`, `Receita`, `Estornados`); renderizar formulário de check-in (ou aviso `Evento cancelado`) com feedback exato de `R10` e recarga do painel após check-in/edição/publicação/cancelamento. |

### Backend
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/api/src/domain/tickets/check-in.ts` | New | Domínio transacional de check-in | Implementar `checkInTicket(pool, { eventId, organizerId, code })` seguindo a precedência exata de 5 passos (`R10`) e ordem de locks `ADR-001`. |
| `apps/api/src/domain/tickets/index.ts` | Modified | Barrel do domínio de ingressos | Reexportar `checkInTicket`, `CheckInInput` e `CheckInResult`. |
| `apps/api/src/routes/organizer-event-checkin.ts` | New | Rotas HTTP de check-in e painel | Registrar `POST /api/organizer/events/:id/check-in` e `GET /api/organizer/events/:id/dashboard` sob `registerOrganizerScope` com validação Zod e `findOwnedEventOr404`. |

### Database & E2E
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/api/migrations/003_tickets_and_payment_jobs.sql` | Existing (Unchanged) | Schema de `tickets` | Fornece `tickets.used_at`, `tickets.price_cents`, `tickets.status`, `tickets_code_key` e `idx_tickets_event_status`. |
| `scripts/e2e/steps/60-checkin-dashboard.sh` | New | Step E2E de F06 e convergência Wave 4 | Verificar check-in (`R10`), painel (`R12`), `checkedIn` em `GET /api/partner/tickets/:id` e convergência `F04 + F05 + F06` (`AC-F06-4`). |

---

## 5. API Contracts

### Endpoint 1: Check-in de Ingresso
- **Method:** `POST`
- **Path:** `/api/organizer/events/:id/check-in`
- **Authentication:** Cookie `catraca_session` (`organizer`, via `registerOrganizerScope`)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `code` | `string` | Yes | `trim()`, `min(1)`, `max(64)`, convertido para uppercase no servidor | Código do ingresso apresentado pelo participante |

**Request Example:**
```json
{
  "code": "  c1ab23cd  "
}
```

**Response (Success - 200):**

| Field | Type | Description |
|---|---|---|
| `admitted` | `boolean` | Sempre `true` em respostas `200` |
| `code` | `string` | Código normalizado (uppercase) do ingresso |
| `message` | `string` | Sempre `"Entrada liberada"` |
| `usedAt` | `string` | Timestamp ISO-8601 do check-in registrado em `tickets.used_at` |

**Response Example:**
```json
{
  "admitted": true,
  "code": "C1AB23CD",
  "message": "Entrada liberada",
  "usedAt": "2026-12-03T22:15:00.000Z"
}
```

**Error Codes:**

| Code | HTTP Status | Message / Behavior |
|---|---|---|
| `unauthorized` | 401 | Visitante não autenticado |
| `forbidden` | 403 | Usuário autenticado com papel `participant` |
| `event_not_found` | 404 | Evento inexistente ou pertencente a outro organizador (`R13`) |
| `ticket_invalid` | 404 | `"Ingresso inválido para este evento"` (passo 1 de `R10`: código inexistente ou de outro evento) |
| `event_cancelled` | 409 | `"Evento cancelado"` (passo 2 de `R10`: ingresso pertence ao evento, mas evento está `cancelled`) |
| `ticket_not_confirmed` | 409 | `"Ingresso não confirmado"` (passo 3 de `R10`: status `pending`, `declined`, `cancelled` ou `refunded`) |
| `ticket_already_used` | 409 | `"Ingresso já utilizado"` (passo 4 de `R10`: `used_at IS NOT NULL`) |
| `invalid_request` | 422 | Corpo JSON inválido ou `code` ausente/vazio após `trim()` |

---

### Endpoint 2: Painel do Organizador
- **Method:** `GET`
- **Path:** `/api/organizer/events/:id/dashboard`
- **Authentication:** Cookie `catraca_session` (`organizer`, via `registerOrganizerScope`)

**Response (Success - 200):**

| Field | Type | Description |
|---|---|---|
| `eventId` | `string` | ID do evento |
| `eventStatus` | `string` | `"draft" \| "published" \| "cancelled"` |
| `confirmedCount` | `integer` | Total de ingressos com `status = 'confirmed'` (inclui os já com check-in) |
| `pendingCount` | `integer` | Total de ingressos com `status = 'pending'` |
| `checkedInCount` | `integer` | Total de ingressos com `status = 'confirmed' AND used_at IS NOT NULL` |
| `availableSeats` | `integer` | `0` se `eventStatus = 'cancelled'`, senão `capacity - (confirmedCount + pendingCount)` |
| `revenueCents` | `integer` | `SUM(price_cents)` apenas dos ingressos com `status = 'confirmed'` |
| `refundedCount` | `integer` | Total de ingressos com `status = 'refunded'` |

**Response Example:**
```json
{
  "eventId": "evt_123",
  "eventStatus": "published",
  "confirmedCount": 3,
  "pendingCount": 0,
  "checkedInCount": 1,
  "availableSeats": 0,
  "revenueCents": 35000,
  "refundedCount": 0
}
```

**Error Codes:**

| Code | HTTP Status | Description |
|---|---|---|
| `unauthorized` | 401 | Visitante não autenticado |
| `forbidden` | 403 | Usuário autenticado com papel `participant` |
| `event_not_found` | 404 | Evento inexistente ou pertencente a outro organizador (`R13`) |

---

## 6. Data Model

Nenhuma nova tabela ou alteração de DDL é necessária; `F06` consome as tabelas `events` (`002_events.sql`) e `tickets` (`003_tickets_and_payment_jobs.sql`).

### Queries & Locking Invariants
1. **Check-in transacional (`check-in.ts`, `ADR-001`):**
   - `BEGIN`
   - `SELECT * FROM events WHERE id = $1 AND organizer_id = $2 FOR UPDATE` (se vazio: `ROLLBACK` → `event_not_found`).
   - `SELECT id, event_id, status, used_at FROM tickets WHERE code = $1 AND event_id = $2 FOR UPDATE` (se vazio: `ROLLBACK` → `ticket_invalid`).
   - Se `event.status === 'cancelled'`: `ROLLBACK` → `event_cancelled`.
   - Se `ticket.status !== 'confirmed'`: `ROLLBACK` → `ticket_not_confirmed`.
   - Se `ticket.used_at !== null`: `ROLLBACK` → `ticket_already_used`.
   - `UPDATE tickets SET used_at = now(), updated_at = now() WHERE id = $1 AND status = 'confirmed' AND used_at IS NULL RETURNING used_at` → `COMMIT`.
2. **Agregação do Painel (`R12`):**
   - Usa `findOwnedEventOr404` para obter `event` (`id`, `status`, `capacity`).
   - Executa consulta única em `tickets WHERE event_id = $1` com `COUNT(*) FILTER (WHERE status = 'confirmed')::int`, `COUNT(*) FILTER (WHERE status = 'pending')::int`, `COUNT(*) FILTER (WHERE status = 'confirmed' AND used_at IS NOT NULL)::int`, `COALESCE(SUM(price_cents) FILTER (WHERE status = 'confirmed'), 0)::int`, e `COUNT(*) FILTER (WHERE status = 'refunded')::int`.
   - Calcula `availableSeats` via `computeAvailableSeats(event, confirmedCount + pendingCount)`.

---

## 7. Testing Strategy

### Test File Structure
| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `apps/api/src/domain/tickets/check-in.test.ts` | Integration / Concurrency (Vitest + `catraca_test`) | `checkInTicket` | Precedência exata de `R10`, atomicidade em check-ins paralelos, isolamento por evento |
| `apps/api/src/routes/organizer-event-checkin.test.ts` | Integration (Fastify `inject` + `catraca_test`) | `organizer-event-checkin.ts` + `partner.ts` | RBAC (`401`/`403`), isolamento `404` (`R13`), `422` código vazio, `R12` com preços históricos e múltiplos canais, `checkedIn` em `F04` |
| `scripts/e2e/steps/60-checkin-dashboard.sh` | E2E (`curl` contra `./scripts/up.sh`) | Fluxo completo `F06` + convergência `F04 + F05 + F06` | `AC-F06-1`..`AC-F06-4` |

### Key Test Cases
| Test Function / Case | Description | Assertions |
|---|---|---|
| `check_in_precedence_r10` | Testa os 5 passos de `R10` na ordem exata | Código inexistente/outro evento em evento cancelado ainda retorna `ticket_invalid`; código do evento cancelado retorna `event_cancelled`; `pending`/`declined`/`refunded` retornam `ticket_not_confirmed`; segunda submissão retorna `ticket_already_used`; primeira válida retorna `ok: true` |
| `check_in_concurrent_duplicate` | Dispara `Promise.all` com 10 chamadas paralelas para o mesmo código válido | Exatamente `1` retorna `ok: true` e `9` retornam `ticket_already_used`; `used_at` preenchido uma única vez |
| `dashboard_r12_mixed_channels_historical_price` | Cria ingressos via vitrine e via `F04` com alteração de preço e lotação | `confirmedCount=3`, `pendingCount=0`, `checkedInCount=0`, `availableSeats=0`, `revenueCents=35000`, `refundedCount=0` |
| `checkin_updates_partner_checked_in` | Realiza check-in de ingresso comprado via `F04` | `GET /api/partner/tickets/:id` retorna `checkedIn: true` |
| `rbac_and_isolation_r13` | Testa visitante, participante e `Organizador B` em check-in e painel | Visitante `401`, participante `403`, `Organizador B` `404` sem vazar dados |
