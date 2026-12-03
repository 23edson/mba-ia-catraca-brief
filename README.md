# Catraca — MVP em Modo Agente

Plataforma de venda de ingressos para eventos pequenos (vitrine pública, área do participante, área do organizador com painel e check-in, e API fixa de parceiros) construída com SDD, Harness Engineering e avaliação independente.

---

## Como rodar

### Pré-requisitos
- **Linux** ou **macOS** (no Windows, usar **WSL**)
- **Docker** com Docker Compose v2 em execução
- **Git**
- **Node.js LTS** (inclui `npm`) e `curl`

### Comandos principais

Na raiz do repositório:

- **Subir o produto (clone limpo + dependências + Postgres + migrations + seed idempotente + build + servidor):**
  ```bash
  ./scripts/up.sh
  ```
- **Derrubar tudo que a subida iniciou (servidor Node e containers do projeto):**
  ```bash
  ./scripts/down.sh
  ```
- **Rodar os gates do projeto (typecheck, lint, testes automatizados de unidade/integração/concorrência e verificações das ADRs):**
  ```bash
  ./scripts/gates.sh
  ```
- **Rodar o fluxo E2E completo no modo padrão real do gateway (com o ambiente já de pé via `./scripts/up.sh`):**
  ```bash
  ./scripts/e2e-evaluator-flow.sh
  ```

> **Modo padrão do gateway:** `./scripts/up.sh` sobe o produto sempre no modo simulado padrão (`0001`/`0002`/outros: 2–5 s; `0003`/`0004`: 30–40 s), sem nenhuma chave externa nem override de atraso.

---

## Endereços

O frontend compilado (Vite/React) e a API (Fastify) são servidos na **mesma porta única** (`3000` por padrão):

- **`$WEB`**: `http://127.0.0.1:3000` (ou `http://localhost:3000`)
- **`$API`**: `http://127.0.0.1:3000` (rotas em `/api/*`, incluindo `/api/partner/*`)

---

## Credenciais (valores de demonstração da seed)

A seed idempotente executada pelo `./scripts/up.sh` cria as seguintes contas e chave de parceiro:

| Perfil | E-mail / Header | Senha / Chave |
|---|---|---|
| **Organizador A** | `orga@demo.catraca` | `catraca123` |
| **Organizador B** | `orgb@demo.catraca` | `catraca123` |
| **Participante da seed** | `participante@demo.catraca` | `catraca123` |
| **Parceiro (API)** | Header `X-Api-Key` | `demo-catraca-partner-key` |

---

## Mapa dos artefatos

- **Entrada para agentes e convenções do harness:** [AGENTS.md](./AGENTS.md) ([GEMINI.md](./GEMINI.md) aponta via symlink para ele)
- **PRD (features, grafo `Consumes`/`Provides`, waves, `R01`–`R13`, cross-feature, fora de escopo):** [docs/PRD.md](./docs/PRD.md)
- **Estado do projeto:** [docs/prd_progress.json](./docs/prd_progress.json)
- **Decisões arquiteturais (ADRs):**
  - [ADR-001 — Concorrência na reserva de vagas (`R07`)](./docs/decisions/ADR-001-concorrencia-reserva-vagas-r07.md)
  - [ADR-002 — Gateway simulado assíncrono e cancelamento (`R06`, `R08`, `R11`)](./docs/decisions/ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md)
  - [ADR-003 — Camada HTTP, Postgres, sessão e fronteira Web/API (`R13`)](./docs/decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md)
  - [ADR-004 — Isolamento do avaliador e imutabilidade dos relatórios](./docs/decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md)

### Features (`spec.md`, `plan.md`, `contract.md` e relatório de avaliação)

| ID | Feature | Spec | Plano | Contrato | Relatório de Avaliação |
|---|---|---|---|---|---|
| `F00` | Harness Mínimo e Fundação | [spec.md](./docs/F00-harness-fundacao/spec.md) | [plan.md](./docs/F00-harness-fundacao/plan.md) | [contract.md](./docs/F00-harness-fundacao/contract.md) | [eval](./docs/F00-harness-fundacao/evals/eval-2026-11-28T22-04-04Z-063f0ce.md) |
| `F01` | Autenticação, Sessões, Seed e Acesso | [spec.md](./docs/F01-auth-sessoes-seed/spec.md) | [plan.md](./docs/F01-auth-sessoes-seed/plan.md) | [contract.md](./docs/F01-auth-sessoes-seed/contract.md) | [eval](./docs/F01-auth-sessoes-seed/evals/eval-2026-11-28T23-19-48Z-bad3aba.md) |
| `F02` | Gestão de Eventos e Vitrine Pública | [spec.md](./docs/F02-gestao-eventos-vitrine/spec.md) | [plan.md](./docs/F02-gestao-eventos-vitrine/plan.md) | [contract.md](./docs/F02-gestao-eventos-vitrine/contract.md) | [eval](./docs/F02-gestao-eventos-vitrine/evals/eval-2026-11-29T00-28-36Z-2f7b300.md) |
| `F03` | Compra, Gateway, Concorrência e Meus Ingressos | [spec.md](./docs/F03-compra-gateway-concorrencia/spec.md) | [plan.md](./docs/F03-compra-gateway-concorrencia/plan.md) | [contract.md](./docs/F03-compra-gateway-concorrencia/contract.md) | [eval](./docs/F03-compra-gateway-concorrencia/evals/eval-2026-12-02T00-05-00Z-34d4e7c.md) |
| `F04` | API de Parceiros (Contrato Fixo) | [spec.md](./docs/F04-api-parceiros/spec.md) | [plan.md](./docs/F04-api-parceiros/plan.md) | [contract.md](./docs/F04-api-parceiros/contract.md) | [eval](./docs/F04-api-parceiros/evals/eval-2026-12-03T00-33-49Z-d1b94fe.md) |
| `F05` | Cancelamento de Eventos e Estorno Assíncrono | [spec.md](./docs/F05-cancelamento/spec.md) | [plan.md](./docs/F05-cancelamento/plan.md) | [contract.md](./docs/F05-cancelamento/contract.md) | [eval](./docs/F05-cancelamento/evals/eval-2026-12-03T00-29-29Z-c2ea834.md) |
| `F06` | Check-in e Painel do Organizador | [spec.md](./docs/F06-checkin-painel/spec.md) | [plan.md](./docs/F06-checkin-painel/plan.md) | [contract.md](./docs/F06-checkin-painel/contract.md) | [eval](./docs/F06-checkin-painel/evals/eval-2026-12-03T23-11-52Z-617f864.md) |

### PRs da Wave 4 paralela (`F04 ∥ F05`) e integração
- **PR #4 (`F04` — API de Parceiros):** https://github.com/23edson/mba-ia-catraca-brief/pull/4 *(primeiro commit em `2026-12-02 20:00:39 -0300`, último em `2026-12-02 22:01:13 -0300`)*
- **PR #5 (`F05` — Cancelamento e Estorno):** https://github.com/23edson/mba-ia-catraca-brief/pull/5 *(primeiro commit em `2026-12-02 20:10:36 -0300`, último em `2026-12-03 19:24:10 -0300`)*
- Demais PRs integrados na `main`: [#1 (`F01`)](https://github.com/23edson/mba-ia-catraca-brief/pull/1), [#2 (`F02`)](https://github.com/23edson/mba-ia-catraca-brief/pull/2), [#3 (`F03`)](https://github.com/23edson/mba-ia-catraca-brief/pull/3), [#6 (`F06`)](https://github.com/23edson/mba-ia-catraca-brief/pull/6).

---

## Decisões

### Stack e por quê
- **Node.js LTS + TypeScript + Fastify + Zod + `pg` + React/Vite + PostgreSQL (Docker Compose)** ([ADR-003](./docs/decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md)): atende exatamente à restrição de ambiente do avaliador (Node.js LTS + Docker + Git), mantém tipagem ponta a ponta sem ORM pesado (migrations SQL puras e controle explícito de transações/locks no `pg`) e entrega frontend e API na mesma porta (`$WEB == $API`), eliminando configuração de CORS e simplificando cookies `HttpOnly`.

### Como `R07` foi garantida sob concorrência
- Toda criação de ingresso (`reserveSeat`), redução/edição de lotação (`updateCapacity`), cancelamento (`cancelEvent`) e check-in (`checkInTicket`) passa por um único módulo transacional em `apps/api/src/domain/tickets/` ([ADR-001](./docs/decisions/ADR-001-concorrencia-reserva-vagas-r07.md)).
- A transação `READ COMMITTED` adquire lock pessimista `SELECT ... FOR UPDATE` na linha do evento em `events` (ordem global de locks `events → payment_jobs → tickets`), conta `pending + confirmed` dentro da própria transação e só insere o ingresso se `ocupadas < capacity`. Isso serializa compras simultâneas no mesmo evento sem deadlocks e garante que `pending + confirmed <= capacity` nunca seja violado, validado tanto nos testes automatizados quanto em rajadas reais de 30 requisições paralelas (`5x 202` e `25x 409`).

### Como a resposta assíncrona do gateway foi implementada
- Na compra (`R06`), a mesma transação que cria o ingresso `pending` grava um registro na tabela `payment_jobs` com `run_at` calculado no SQL conforme os últimos 4 dígitos do cartão (`2–5 s` ou `30–40 s`, faixa rápida `2,0–4,0 s`) e devolve `202` imediatamente ([ADR-002](./docs/decisions/ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md)).
- Um poller recursivo em processo (`payment-poller.ts`, a cada `100 ms`) seleciona jobs vencidos com `FOR UPDATE SKIP LOCKED` e executa atualização condicional `WHERE status = 'pending'` (marcando `done_at` incondicionalmente). Assim, quando o evento é cancelado (`R11`), `cancelEvent` converte `pending → cancelled` e `confirmed → refunded` em transação atômica e qualquer job tardio que finalize depois não sobrescreve o status final do ingresso.

### Como a avaliação foi isolada do implementador
- Cada feature foi avaliada em sessão/contexto completamente novo e vazio, instruído a não ler `plan.md` nem histórico de implementação — apenas `docs/PRD.md`, `docs/F<ID>-*/contract.md`, `AGENTS.md` e o ambiente em execução via `./scripts/up.sh` ([ADR-004](./docs/decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md)).
- Cada relatório (`docs/F<ID>-*/evals/eval-<ISO-ts>-<sha7>.md`) registra data ISO-8601, commit exato avaliado, ferramenta, modelo e evidência executada por item do contrato, sendo commitado separadamente do código e nunca editado posteriormente — propriedade verificada mecanicamente pelo `./scripts/gates.sh` (`scripts/check-guards.mjs`).
