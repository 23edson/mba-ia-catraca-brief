# ADR-003: Camada HTTP, acesso ao PostgreSQL, sessões, fronteira Web/API e isolamento `R13`

| Campo | Valor |
| --- | --- |
| Status | Aceito |
| Data | 2026-11-28 |
| Regras relacionadas | R13, R01, R02, R04, R07 |
| Decisores | Usuário (aprovado com ajustes após Etapa 1 de research) |

## Status

Aceito

## Contexto

A stack base foi definida como Node.js + TypeScript + PostgreSQL (Docker) + Vite nas versões estáveis mais recentes, respeitando a restrição da máquina do avaliador (Linux ou macOS, Docker, Git e Node.js LTS). O produto precisa expor a vitrine, área autenticada de participante, área autenticada de organizador com página de gestão por URL própria (`R04`) e isolamento estrito entre organizadores inclusive por acesso direto à URL (`R13`), além da API de parceiros com contrato fixo autenticado por `X-Api-Key` e ordem rígida de erros (`401 → 422 → 404 → 409`). A arquitetura também precisa suportar SQL transacional explícito para controle de concorrência ([ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md)) e jobs de pagamento ([ADR-002](./ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md)), com subida e derrubada determinísticas a partir de um clone limpo e em worktrees paralelos.

## Decisão

Decidimos estruturar o projeto como monorepo npm workspaces mínimo (backend + frontend Vite/React em TypeScript) adotando **Fastify + Zod + `pg` (migrations SQL versionadas sem ORM pesado)**, **sessões persistidas no PostgreSQL**, **`crypto.scrypt` nativo** e **porta única (`$WEB == $API`)**:

1. **Fronteira Web/API em porta única (`$WEB == $API`):** o Fastify serve tanto as rotas `/api/*` quanto o bundle estático compilado pelo Vite e o fallback SPA (`index.html`) para rotas de interface (como `/organizador/eventos/:id`). Rotas `/api/*` nunca caem no fallback de `index.html`. Em desenvolvimento local opcional, o Vite dev server pode fazer proxy para `/api`, mas o modo padrão de subida do harness expõe uma única porta.
2. **Isolamento de organizador e URL de gestão (`R04`, `R13`):** o isolamento real acontece na API. Toda consulta ou mutação em `/api/organizer/events/:id` (e sub-rotas de edição, publicação, check-in, painel e cancelamento) filtra obrigatoriamente por dono na própria query (`WHERE id = $1 AND organizer_id = $2`) e responde **`404`** (nunca `403`) para evento inexistente ou de outro organizador, evitando vazar existência ou metadados. No frontend, a página de gestão exibe apenas "não encontrado" (sem nome, números ou ingressos). Toda regra de acesso e consulta de evento do organizador fica centralizada em um único guard/repositório (mesma disciplina de fronteira única do `reserveSeat` em [ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md), registrada em `AGENTS.md`). Visitante e participante recebem `401`/`403` na API de organizador e redirecionamento no frontend.
3. **Autenticação separada em dois mundos (plugins Fastify isolados):**
   - Plugin 1 (Cookie de sessão): exclusivo para rotas `/api/*` de participante e organizador.
   - Plugin 2 (`X-Api-Key`): exclusivo para `/api/partner/*`, sem herança cruzada entre os dois plugins.
   - **Garantia da ordem de erros do contrato fixo (`401 → 422 → 404 → 409`):** o hook de validação de `X-Api-Key` roda em **`onRequest`** (antes do parse de corpo do Fastify); a validação de payload usa **Zod manual em `preHandler`** (evitando a validação automática de schema do Fastify que devolveria `400`), mapeando falhas para `422 {"error":"invalid_request"}`; erros de JSON malformado do parser do Fastify (que normalmente viram `400`) são convertidos para `422 {"error":"invalid_request"}` no `setErrorHandler`, executando somente após a chave já ter sido validada em `onRequest`.
4. **Segurança de senhas, sessões, unicidade de e-mail e seed idempotente:**
   - Senhas com `crypto.scrypt` nativo do Node, salt aleatório por usuário e comparação em tempo constante (`crypto.timingSafeEqual`), armazenadas em um único campo no formato `scrypt$N$salt$hash`.
   - Tokens de sessão gerados com 32 bytes aleatórios; persiste-se apenas o hash do token na tabela `sessions`, com expiração explícita e `DELETE` imediato no logout.
   - Cookie configurado como `HttpOnly; SameSite=Lax; Path=/` (sem flag `Secure`, pois o ambiente local obrigatório do avaliador opera sobre HTTP).
   - Unicidade de e-mail garantida via índice/constraint sobre `lower(email)`, impedindo duplicidade por diferença de caixa.
   - Seed idempotente com `INSERT ... ON CONFLICT DO NOTHING` para Organizador A, Organizador B, Participante e chave de parceiro.
5. **Injeção de `pg.Pool`, `buildApp()` e disciplina transacional (ligação com [ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md)):** o `pg.Pool` é instanciado uma única vez com `max` e `connectionTimeoutMillis` em configuração central e injetado via factory `buildApp({ pool, ... })`, permitindo que testes automatizados e rajadas de concorrência exercitem a aplicação sem depender de porta fixa. **Regra obrigatória dentro de transações:** usar exclusivamente o `client` da transação (nunca `pool.query` dentro de `BEGIN...COMMIT`).

## Alternativas consideradas

### Alternativa 1: Express + Prisma ORM + JWT em cookie + duas portas separadas

- **Prós:** Tipagem automática gerada pelo Prisma Client e geração de migrations a partir de schema declarativo; Express é amplamente conhecido.
- **Contras:** Operações críticas como `SELECT ... FOR UPDATE` ([ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md)) e `FOR UPDATE SKIP LOCKED` ([ADR-002](./ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md)) exigem `$queryRaw`, reduzindo o valor do ORM; o Prisma Client exige regeneração (`prisma generate`) após merges entre worktrees paralelos e adiciona download de engine binária no clone limpo; JWT stateless dificulta revogação imediata no logout sem blocklist; duas portas dobram a superfície de falha do harness (`up`/`down` e CORS).
- **Motivo do descarte:** Maior superfície de fricção em worktrees paralelos, clone limpo e harness, além de abstrair mal os locks SQL explícitos exigidos por `R07` e `R11`.

### Alternativa 2: Fastify + Drizzle ORM + sessões no PostgreSQL + duas portas separadas

- **Prós:** Tipagem TypeScript forte próxima ao SQL nativo (suporte a `.for('update')`) e sem engine binária pesada.
- **Contras:** Introduz camada extra de DSL e configuração de CLI (`drizzle-kit`) para um domínio pequeno (~5 tabelas); consultas em lote com `CASE WHEN` (`R11`) ou `SKIP LOCKED` ainda exigem SQL literal; manter dois processos/portas ativos para `$WEB` e `$API` complica CORS, cookies e teardown.
- **Motivo do descarte:** Camada de abstração e processo extra desnecessários para a escala enxuta do MVP (princípio Ponytail).

## Consequências

**Positivas**

- Controle direto e legível sobre transações, locks (`FOR UPDATE`, `SKIP LOCKED`), migrations SQL versionadas e `lower(email)`.
- Porta única (`$WEB == $API`) elimina CORS, simplifica cookies `SameSite=Lax`, reduz processos gerenciados pelo harness e garante teardown limpo com verificação trivial.
- Zero codegen ou binários nativos C++ (`crypto.scrypt` é nativo do Node), reduzindo drasticamente falhas em clone limpo entre Linux/macOS e merges entre worktrees.
- Plugins de autenticação separados (`onRequest` + `preHandler` Zod + `setErrorHandler`) garantem a precedência exata `401 → 422 → 404 → 409` mesmo sob JSON malformado.
- Isolamento `R13` sem vazamento de existência (`404` filtrado por `organizer_id` na query) centralizado em um único guard/repositório.
- `buildApp({ pool })` torna testes de integração e rajadas de concorrência rápidos e independentes de portas.

**Negativas**

- Tipos TypeScript de retorno das queries SQL e migrations precisam ser mantidos manualmente (~5 tabelas).
- Em desenvolvimento no modo porta única, alterações no frontend exigem rebuild do Vite (ou uso opcional de proxy do Vite dev server durante o desenvolvimento, fora do comando de subida padrão).

**Trade-off aceito:** Aceitamos manter SQL, tipos de repositório e migrations manualmente (e servir o build estático do Vite pelo Fastify em porta única) em troca de previsibilidade máxima em clone limpo, ausência de CORS/codegen, controle cirúrgico de locks e simplicidade operacional no harness.

## Estratégia de prova

- **Precedência estrita do contrato da API de parceiros:**
  - Corpo inválido (ou JSON malformado) + chave inválida/ausente juntos → **`401 unauthorized`** (nunca `422` ou `400`).
  - Corpo inválido (ou JSON malformado) + `eventId` inexistente → **`422 invalid_request`** (nunca `404` ou `400`).
  - Evento inexistente/rascunho/cancelado → `404 event_not_available`; sem vaga → `409 sold_out`; ticket inexistente → `404 ticket_not_found`.
- **Isolamento `R13` por lista e por URL direta:**
  - Organizador B requisitando `/api/organizer/events/{id de A}` recebe **`404`** sem nenhum campo do evento; no frontend, a página de gestão exibe apenas "não encontrado".
  - Participante e Visitante recebem `401`/`403` nas rotas de organizador da API e são redirecionados no frontend.
- **Segurança de conta e idempotência:**
  - Cadastro duplicado variando maiúsculas/minúsculas no e-mail é rejeitado; logout invalida imediatamente o token de sessão; senha armazenada como `scrypt$N$salt$hash`.
  - Executar a seed duas vezes consecutivas passa sem erro e sem duplicar registros.
- **Harness em porta única:**
  - Subir de clone limpo valida `$WEB == $API` servindo vitrine e `/api/partner/events`; executar o comando `down` encerra containers e processos deixando a porta única sem resposta.

## Questões em aberto

- Nenhuma no momento — camada backend (`Fastify + Zod + pg`), política de segurança/sessão, isolamento `R13` e fronteira de porta única (`$WEB == $API`) fechados.

## Referências

- Brief: `R01`–`R13`, seção API de parceiros (contrato fixo), seção Tecnologias e restrições e Passos 1, 11, 16 e 17 do Fluxo do avaliador
- Documentos relacionados: [ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md) · [ADR-002](./ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md) · [AGENTS](../../AGENTS.md)
