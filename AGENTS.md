# Catraca — AGENTS.md

Porta de entrada para agentes de código neste repositório (`GEMINI.md` aponta para este arquivo via symlink).

## Stack Definida (Fase 0)
- **Base**: Node.js (compatível com Node.js LTS) + TypeScript + PostgreSQL (Docker) + Vite (React + TypeScript) — sempre nas versões estáveis mais recentes.
- **Backend**: Node.js + TypeScript + Fastify + `pg` (SQL/migrations diretas, sem ORM pesado) + Vitest.
- **Concorrência (`R07`)**: transação PostgreSQL com `SELECT ... FOR UPDATE` na linha do evento ao reservar vaga.
- **Gateway simulado (`R06`, `R08`, `R11`)**: resposta imediata `202 pending` + finalização assíncrona com atraso configurável via env (default fiel ao brief: 2–5s / 30–40s) e guarda atômica `WHERE id = $1 AND status = 'pending'`.

## Harness (Ambiente e Gates)
> Comandos a serem preenchidos na inicialização do scaffold do produto (Wave 1 / harness mínimo):
- **Subir ambiente (clone limpo + seed idempotente)**: *(a definir no scaffold, ex.: `./scripts/up.sh`)*
- **Derrubar ambiente (portas + containers)**: *(a definir no scaffold, ex.: `./scripts/down.sh`)*
- **Rodar gates e testes automatizados**: *(a definir no scaffold, ex.: `./scripts/gates.sh`)*

## Regras de Desenvolvimento (RTK + Ponytail)
1. **RTK (Rust Token Killer)**: em comandos de terminal/git, use `rtk` como primeira escolha quando houver equivalente (`rtk git status`, `rtk ls`, `rtk grep`). Só use o comando bruto se o RTK não suportar a operação.
2. **Ponytail (Lazy Senior Dev Mode)**: menor mudança completa que atende 100% do requisito. Sem abstrações especulativas, sem código morto, sem over-engineering. Nunca corte validação em trust boundaries, controle de concorrência (`R07`), isolamento de acesso (`R13`), integridade no cancelamento (`R11`) ou tratamento de erros.
3. **Sem arquivos temporários na raiz**: nunca deixe scripts ou artefatos temporários soltos na raiz do projeto.

## Mapa de Artefatos
- **PRD**: `docs/PRD.md`
- **Estado do projeto**: `docs/prd_progress.json`
- **Features (spec, plano, contrato e relatórios)**: `docs/F<ID>-<slug>/{spec.md, plan.md, contract.md, eval-report-<ts>.md}`
- **Skills SDD/Harness**: `.agents/skills/{prd-writer,spec-writer,implement-feature,evaluator,fix-runner,implement-and-evaluate}/`
- **Comandos Gemini CLI**: `.gemini/commands/{prd,spec,implement,evaluate,fix,orchestrate}.toml`
- **Configuração Gemini CLI**: `.gemini/settings.json`

## Fluxo SDD + Harness
| Comando | Skill | Papel |
|---|---|---|
| `/prd` | `prd-writer` | Gera `docs/PRD.md` (R01–R13, ≥5 features, Consumes/Provides, DAG, waves, critérios cross-feature, fora de escopo) + `docs/prd_progress.json`. |
| `/spec` | `spec-writer` | Gera `spec.md`, `plan.md` e `contract.md` por feature (ou em batch por wave). |
| `/implement` | `implement-feature` | Implementa fase a fase (1 commit/fase), produz pré-requisitos do contrato e atualiza `docs/prd_progress.json` para `implemented`. |
| `/evaluate` | `evaluator` | **Sempre em contexto isolado** (subagente limpo ou nova sessão `gemini -p`). Exercita o contrato diretamente e gera `eval-report-<ts>.md` imutável. |
| `/fix` | `fix-runner` | Corrige `FAIL`/`BLOCKED` do último `eval-report` (Modo A) ou resolve conflitos de merge/PR (Modo B). |
| `/orchestrate` | `implement-and-evaluate` | Orquestra `implement-feature` → `evaluator` isolado → `fix-runner` + PR no GitHub. |

## Regras Invioláveis
1. **Avaliação independente**: quem implementou não avalia; `evaluator` sempre roda em contexto novo/vazio.
2. **Imutabilidade de relatórios**: após commitar `eval-report-<ts>.md`, nunca o edite (deve constar em exatamente 1 commit no `git log`). Nova avaliação cria novo arquivo com novo timestamp.
3. **Metadados obrigatórios em 0todo relatório**: data (ISO-8601), commit avaliado (`git rev-parse HEAD`), ferramenta, modelo e veredito por item com evidência observável.
4. **Estado sincronizado**: `docs/prd_progress.json` deve refletir o estado real e apontar para o `eval-report` mais recente de cada feature.
5. **Invariantes críticos do brief**:
   - **R07**: compras simultâneas (30 paralelas em lotação 5) resultam em exatamente `5` respostas `202` e `25` respostas `409` (`sold_out`).
   - **R11**: cancelamento é irreversível; respostas tardias do gateway nunca sobrescrevem `cancelled`/`refunded`.
   - **R13**: isolamento estrito entre organizadores (inclusive via URL direta) e bloqueio para visitante/participante.
