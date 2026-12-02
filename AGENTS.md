# Catraca — AGENTS.md

Porta de entrada para agentes de código neste repositório (`GEMINI.md` aponta para este arquivo via symlink).

## Stack Definida (Fase 0)
- **Base**: Node.js (compatível com Node.js LTS) + TypeScript + PostgreSQL (Docker) + Vite — versões estáveis mais recentes.
- **Decisões arquiteturais registradas (`docs/decisions/`)**:
  - [ADR-001](docs/decisions/ADR-001-concorrencia-reserva-vagas-r07.md) (**Aceito**): Concorrência na reserva de vagas (`R07`) via lock pessimista `SELECT ... FOR UPDATE` na linha do evento em transação `READ COMMITTED` curta, fronteira única de escrita e ordem global de locks `events → payment_jobs → tickets`.
  - [ADR-002](docs/decisions/ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md) (**Aceito**): Gateway simulado via tabela `payment_jobs` (índice parcial `WHERE done_at IS NULL`, `run_at` calculado no SQL, faixa rápida `2,0–4,0 s`) + poller recursivo (`100 ms`, `SKIP LOCKED`, `try/catch`, drenagem no shutdown), `WHERE status = 'pending'` + `done_at` incondicional, sem limpeza de `payment_jobs` em `R11` e `GATEWAY_FAST_MS`/`GATEWAY_POLL_MS` exclusivos de teste.
  - [ADR-003](docs/decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md) (**Aceito**): Monorepo npm workspaces com Fastify + Zod + `pg` (SQL/migrations diretas), sessões `HttpOnly` no Postgres (`crypto.scrypt` + hash do token), porta única (`$WEB == $API`), plugins de auth isolados (`onRequest` para `X-Api-Key` + `preHandler` Zod) e `buildApp({ pool })`.
  - [ADR-004](docs/decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md) (**Aceito**): Avaliador isolado (contexto vazio, sem `plan.md`/histórico, ambiente próprio via `up`), relatórios em `docs/F<ID>-<slug>/evals/eval-<ISO-ts>-<sha7>.md` commitados separadamente contra commit limpo, evidência executada obrigatória e checagens mecânicas nos gates (1 commit/relatório, SHA válido, 4 metadados, cobertura de IDs e veredito `clean`).

## Harness (Ambiente, Gates e E2E)
- **Subir ambiente (clone limpo + migrations + seed idempotente + porta única `$WEB == $API`)**: `./scripts/up.sh`
- **Derrubar ambiente (somente processo e containers do `COMPOSE_PROJECT_NAME` atual; idempotente)**: `./scripts/down.sh`
- **Rodar gates e testes automatizados (sobe/derruba Postgres se parado; usa banco isolado `catraca_test`)**: `./scripts/gates.sh`
- **Rodar regressão E2E contínua (modo padrão do gateway, sem override de atraso)**: `./scripts/e2e-evaluator-flow.sh`
- **Verificador mecânico dos ADRs (executável em diretórios/repos isolados)**: `node scripts/check-guards.mjs --root <dir> --check <adr001|adr002|adr004|all>`

### Isolamento entre Worktrees / Stacks Paralelas
Defina variáveis de ambiente distintas por worktree para evitar colisão de porta ou container:
- `COMPOSE_PROJECT_NAME` (padrão: `catraca`, ex.: `catraca_f04`, `catraca_f05`)
- `PORT` (padrão: `3000`, porta única `$WEB == $API`)
- `DB_PORT` (padrão: `54329` — evita colisão com Postgres local na `5432`)
- `DATABASE_URL` (padrão: `postgres://catraca:catraca@127.0.0.1:${DB_PORT}/catraca`)

### Credenciais Demo da Seed Idempotente (definidas em F01)
- **Organizador A**: `orga@demo.catraca` / senha `catraca123`
- **Organizador B**: `orgb@demo.catraca` / senha `catraca123`
- **Participante da seed**: `participante@demo.catraca` / senha `catraca123`
- **Chave de Parceiro (`X-Api-Key`)**: `demo-catraca-partner-key`

### Prefixos Reservados de Steps E2E (`scripts/e2e/steps/NN-*.sh`)
Cada feature adiciona apenas arquivos com seu prefixo reservado (nunca edita arquivos de outra feature), garantindo zero conflito na Wave 4 paralela:
- `00-*.sh` → `F00` (Harness/Health)
- `10-*.sh` → `F01` (Auth/Seed/RBAC)
- `20-*.sh` → `F02` (Eventos/Vitrine)
- `30-*.sh` → `F03` (Compra/Gateway/Concorrência)
- `40-*.sh` → `F04` (API de Parceiros)
- `50-*.sh` → `F05` (Cancelamento/Estorno)
- `60-*.sh` → `F06` (Check-in/Painel)

### Regra de Conflito em Waves Paralelas (`docs/prd_progress.json`)
- Conflitos em `docs/prd_progress.json` entre branches paralelas (ex.: Wave 4 `F04 ∥ F05`) são esperados e resolvidos no segundo merge da wave preservando integralmente a entrada de ambas as features.

## Regras de Desenvolvimento (RTK + Ponytail + Context7)
1. **RTK (Rust Token Killer)**: em comandos de terminal/git, use `rtk` como primeira escolha quando houver equivalente (`rtk git status`, `rtk ls`, `rtk grep`). Só use o comando bruto se o RTK não suportar a operação.
2. **Ponytail (Lazy Senior Dev Mode)**: menor mudança completa que atende 100% do requisito. Sem abstrações especulativas, sem código morto, sem over-engineering. Nunca corte validação em trust boundaries, controle de concorrência (`R07`), isolamento de acesso (`R13`), integridade no cancelamento (`R11`) ou tratamento de erros.
3. **Context7 MCP (documentação da stack)**: ao especificar, configurar ou implementar recursos usando bibliotecas da stack (Fastify, `@fastify/static`, Zod, `pg`, Vite, React, Vitest, Biome), consulte o MCP `context7` (`resolve-library-id` + `query-docs`) para confirmar APIs e opções atuais antes de assumir comportamento de memória.
4. **Sem arquivos temporários na raiz**: nunca deixe scripts ou artefatos temporários soltos na raiz do projeto.

## Mapa de Artefatos
- **Decisões arquiteturais (ADRs)**: `docs/decisions/ADR-NNN-<titulo>.md`
- **PRD**: `docs/PRD.md`
- **Módulo de eventos (F02)**: `apps/api/src/domain/events/owned-event.ts` (guard `findOwnedEvent`/`findOwnedEventOr404`), `apps/api/src/routes/{events,organizer-events}.ts`, `apps/web/src/pages/{Storefront,OrganizerEvents,EventManage}Page.tsx`
- **Módulo de compra, concorrência e gateway (F03)**: `apps/api/migrations/003_tickets_and_payment_jobs.sql`, `apps/api/src/domain/gateway/simulated-gateway.ts`, `apps/api/src/domain/tickets/{index,reserve-seat,update-capacity,payment-poller}.ts`, `apps/api/src/routes/purchases.ts`, `apps/web/src/pages/MyTicketsPage.tsx`
- **Estado do projeto**: `docs/prd_progress.json`
- **Features (spec, plano, contrato e relatórios)**: `docs/F<ID>-<slug>/{spec.md, plan.md, contract.md, evals/eval-<ISO-ts>-<sha7>.md}`
- **Template canônico de relatório de avaliação**: `docs/_templates/eval-report.md`
- **Skills SDD/Harness**: `.agents/skills/{decision-research,prd-writer,spec-writer,implement-feature,evaluator,fix-runner,implement-and-evaluate}/`
- **Comandos Gemini CLI**: `.gemini/commands/{decision,prd,spec,implement,evaluate,fix,orchestrate}.toml`
- **Configuração Gemini CLI**: `.gemini/settings.json`

## Fluxo SDD + Harness
| Comando | Skill | Papel |
|---|---|---|
| `/decision` | `decision-research` | Research técnica em 2 etapas (com aprovação obrigatória) → gera e valida ADR em `docs/decisions/`. |
| `/prd` | `prd-writer` | Gera `docs/PRD.md` (R01–R13, ≥5 features, Consumes/Provides, DAG, waves, critérios cross-feature, fora de escopo) + `docs/prd_progress.json`. |
| `/spec` | `spec-writer` | Gera `spec.md`, `plan.md` e `contract.md` por feature (ou em batch por wave). |
| `/implement` | `implement-feature` | Implementa fase a fase (1 commit/fase), produz pré-requisitos do contrato e atualiza `docs/prd_progress.json` para `implemented`. |
| `/evaluate` | `evaluator` | **Sempre em contexto isolado** (sem `plan.md`/histórico, contra commit limpo). Exercita o contrato diretamente e gera `evals/eval-<ISO-ts>-<sha7>.md` imutável. |
| `/fix` | `fix-runner` | Corrige `FAIL`/`BLOCKED` do último relatório em `evals/` (Modo A) ou resolve conflitos de merge/PR (Modo B). |
| `/orchestrate` | `implement-and-evaluate` | Orquestra `implement-feature` → `evaluator` isolado → `fix-runner` + PR no GitHub. |

## Regras Invioláveis
1. **Avaliação independente**: quem implementou não avalia; `evaluator` roda em contexto novo/vazio (sem `plan.md` nem histórico do implementador), em ambiente próprio limpo e contra commit limpo (`git status` vazio).
2. **Imutabilidade e commit separado de relatórios**: relatórios ficam em `docs/F<ID>-<slug>/evals/eval-<ISO-ts>-<sha7>.md`, são commitados em commit próprio separado do código e nunca mais editados (verificado mecanicamente nos gates: 1 commit por relatório rastreado + `git cat-file -e <sha>`).
3. **Metadados e evidência executada obrigatórios**: todo relatório registra data (ISO-8601), commit avaliado (`git rev-parse HEAD`), ferramenta, modelo e veredito com evidência executada para cada ID do contrato — item sem evidência executada é reprovado automaticamente (`FAIL`).
4. **Estado sincronizado**: `docs/prd_progress.json` deve refletir o estado real e apontar para o último relatório em `evals/` de cada feature (status só vira `done` quando o relatório mais recente aprova 100% dos itens).
5. **Invariantes críticos do brief**:
   - **R07**: compras simultâneas (30 paralelas em lotação 5) resultam em exatamente `5` respostas `202` e `25` respostas `409` (`sold_out`). Toda escrita em `tickets`, edição de lotação (`R03`) e cancelamento (`R11`) deve passar exclusivamente pelo módulo transacional único que adquire `SELECT ... FOR UPDATE` na linha do evento (ex.: `reserveSeat`, `updateCapacity`, `cancelEvent`); **é proibido executar SQL de escrita em ingressos ou lotação fora desse módulo**. Dentro de qualquer transação (`BEGIN...COMMIT`), use **exclusivamente o `client` da transação** (nunca `pool.query`).
   - **R11**: cancelamento é irreversível; respostas tardias do gateway nunca sobrescrevem `cancelled`/`refunded`.
   - **R13**: isolamento estrito entre organizadores (inclusive via URL direta) e bloqueio para visitante/participante. Toda consulta/mutação em `/api/organizer/events/:id` deve passar por um único guard/repositório que filtra `WHERE id = $1 AND organizer_id = $2` e responde **`404`** para evento alheio (nunca `403`, sem vazar existência ou dados). Plugins Fastify de sessão (cookie) e parceiro (`X-Api-Key` em `onRequest`) nunca herdam um do outro.
