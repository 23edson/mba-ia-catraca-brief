# ADR-004: Isolamento do avaliador, imutabilidade dos relatórios e checagens mecânicas nos gates

| Campo | Valor |
| --- | --- |
| Status | Aceito |
| Data | 2026-11-28 |
| Regras relacionadas | R01–R13 (verificação de contratos), Requisito 5 (Avaliação independente) |
| Decisores | Usuário (aprovado com ajustes após Etapa 1 de research) |

## Status

Aceito

## Contexto

O Requisito 5 do desafio determina que quem implementou uma feature não pode avaliá-la (*self-evaluation bias*): cada feature deve ser verificada contra o seu contrato (`contract.md`) por um agente com contexto separado e vazio, gerando um novo relatório contendo data, commit avaliado, ferramenta, modelo e veredito por item com evidência observável. Além disso, nenhum relatório pode ser alterado após o commit que o criou (verificado pelo avaliador via `git log` exibindo exatamente 1 commit por relatório), o estado do projeto (`docs/prd_progress.json`) deve refletir o último relatório de cada feature e o `README.md` deve documentar como esse isolamento foi garantido. Confiar apenas em disciplina humana é frágil; portanto, o isolamento e a imutabilidade precisam ser reforçados por regras explícitas e checagens mecânicas nos gates.

## Decisão

Decidimos adotar **Gemini CLI** como ferramenta principal do fluxo (com apoio de subagentes de contexto vazio quando executando em workspace de agente, registrando fielmente no cabeçalho de cada relatório a ferramenta e o modelo efetivamente usados), executando toda avaliação por meio da skill `.agents/skills/evaluator/SKILL.md` (e comando `.gemini/commands/evaluate.toml`) com as seguintes garantias operacionais e mecânicas:

1. **Mecanismo de isolamento (contexto vazio + fronteira de insumos e ambiente):**
   - **Execução principal:** subagente novo de contexto vazio ou sessão headless separada (`gemini -p`), sem nenhum histórico da sessão de implementação. **Plano B documentado:** nova janela manual isolada do Gemini CLI, registrando a sessão independente no cabeçalho do relatório.
   - **Opcional de redução de viés:** quando houver dois modelos disponíveis, pode-se usar um modelo para implementar e outro para avaliar, registrando sempre ferramenta e modelo reais no relatório.
   - **Insumos permitidos ao avaliador:** exclusivamente `docs/PRD.md`, `contract.md` da feature, `AGENTS.md` e o código do repositório. O avaliador **não recebe** histórico de conversa, `plan.md` nem notas/comentários do implementador para evitar contaminação de julgamento.
   - **Permissão de escrita restrita:** o avaliador escreve apenas em `evals/` da feature e na entrada correspondente da feature em `docs/prd_progress.json`. Nunca corrige código, specs, planos ou contratos — apenas reprova.
   - **Ambiente próprio:** o avaliador sobe a stack em clone limpo ou worktree separado usando o comando `up` do harness, sem herdar estado de banco da sessão do implementador.
   - **Evidência executada obrigatória:** cada item do contrato exige saída real de comando, resposta HTTP, consulta ao banco ou screenshot (nunca "li o código e parece certo"). **Regra no template:** item sem evidência executada é reprovado automaticamente (`FAIL`).
2. **Local e nomenclatura dos relatórios:**
   - Todo relatório é salvo em `docs/F<ID>-<slug>/evals/eval-<ISO-ts>-<sha7>.md` (com eventuais screenshots em `docs/F<ID>-<slug>/evals/screenshots-<ISO-ts>-<sha7>/`), evitando colisão em waves paralelas e identificando imediatamente o commit avaliado.
   - Nunca se sobrescreve um relatório existente; `docs/prd_progress.json` aponta sempre para o relatório mais recente da feature.
3. **Ordem estrita de commit (relatório separado do código):**
   - O avaliador só executa contra um **commit limpo** (`git status` vazio), registra `git rev-parse HEAD` no cabeçalho (`**Commit:**`) e no sufixo `<sha7>` do arquivo.
   - O relatório (e a atualização correspondente de `docs/prd_progress.json`) é commitado **depois e em commit próprio**, separado de qualquer código ou correção, garantindo que o SHA citado no cabeçalho sempre exista como estado anterior avaliado.
4. **Ciclo de correção e trilha de auditoria:**
   - Reprovou (`fail`) → implementador (via `.agents/skills/fix-runner/SKILL.md` / `.gemini/commands/fix.toml`) corrige em commit novo → nova sessão isolada de avaliação roda contra o novo commit limpo → gera e commita um novo arquivo `eval-<novo-ts>-<novo-sha7>.md`.
   - Relatórios antigos reprovados permanecem no histórico Git como trilha de auditoria. O status da feature em `docs/prd_progress.json` só muda para `done` quando o relatório mais recente aprova 100% dos itens (`clean`).
5. **Checagens mecânicas obrigatórias no script de gates (roda na branch e na `main`):**
   - **Imutabilidade (1 commit por relatório rastreado):** para cada arquivo rastreado (`git ls-files 'docs/*/evals/eval-*.md'`), `git log --format=%h -- "$f" | wc -l` deve ser exatamente `1` (requer clone não raso; squash merge na `main` preserva 1 commit; relatórios ainda não commitados ficam fora da checagem até serem rastreados).
   - **Existência do SHA avaliado:** extrai o SHA do campo `**Commit:**` e verifica `git cat-file -e <sha>`.
   - **Completude do relatório:** valida presença dos 4 campos de cabeçalho (`Date`, `Commit`, `Tool`, `Model`) e existência de veredito para cada ID de item declarado no `contract.md` da respectiva feature.
   - **Veredito geral do último relatório:** para cada feature marcada como `done` em `docs/prd_progress.json`, valida que o `report_path` existe e possui veredito geral `clean` (zero itens `FAIL`/`BLOCKED`).

## Alternativas consideradas

### Alternativa 1: Avaliação exclusivamente manual em segunda janela interativa sem checagens nos gates

- **Prós:** Separação física direta entre janelas de terminal e controle manual passo a passo.
- **Contras:** Depende apenas de disciplina humana para manter relatórios imutáveis, não misturar relatório com commit de código e cobrir todos os IDs do contrato; mais lenta e propensa a falhas operacionais em waves paralelas.
- **Motivo do descarte:** Mantida apenas como Plano B de invocação (quando subagente/headless não estiver disponível), mas insuficiente como modelo principal sem as checagens mecânicas nos gates.

### Alternativa 2: Exigir obrigatoriamente ferramenta/provedor de LLM distinto em CI externo

- **Prós:** Reduz viés compartilhado entre modelos da mesma família.
- **Contras:** Impõe setup e credenciais de múltiplos provedores não exigidos pelo brief (que aceita a mesma ferramenta em sessão/subagente de contexto vazio).
- **Motivo do descarte:** Overhead desnecessário como obrigação (princípio Ponytail); a troca de modelo fica registrada como melhoria opcional quando dois modelos estiverem disponíveis.

## Consequências

**Positivas**

- Transforma "imutável" e "isolado" de boas intenções em verificações automáticas no script de gates (1 commit por relatório, `git cat-file -e`, 4 metadados, cobertura de IDs do contrato e veredito final `clean`).
- Elimina contaminação de contexto ao bloquear `plan.md`, histórico do implementador e reuso do banco local do implementador.
- Nomenclatura `evals/eval-<ISO-ts>-<sha7>.md` elimina colisões entre waves paralelas e preserva histórico completo de reprovações e correções.
- Skills e comandos citados já existem no repositório (`.agents/skills/evaluator/SKILL.md`, `.agents/skills/fix-runner/SKILL.md`, `.agents/skills/implement-and-evaluate/SKILL.md`, `.gemini/commands/evaluate.toml`, `.gemini/commands/fix.toml`, `.gemini/commands/orchestrate.toml`), e o `README.md` documentará claramente a ferramenta usada.

**Negativas**

- Consome tokens e tempo extras a cada reavaliação, pois o avaliador parte de contexto zerado e sobe ambiente próprio limpo.
- Exige histórico Git completo (`fetch-depth` não raso) para o gate de contagem de commits de relatórios e disciplina para nunca rodar `git commit --amend` em commit contendo relatório.

**Trade-off aceito:** Aceitamos o custo extra de sessão limpa, subida de ambiente isolado e commits separados de relatório em troca de independência real do julgamento e garantias verificadas mecanicamente nos gates.

## Estratégia de prova

- **Gate de imutabilidade (`1 commit`):** testar que um relatório recém-commitado passa no gate e que uma edição simulada em um segundo commit faz o gate falhar com código de saída diferente de zero.
- **Gate de SHA e completude:** testar que um relatório com SHA inexistente, cabeçalho incompleto, item do contrato ausente ou veredito geral `fail` em feature `done` faz o gate falhar.
- **Auditoria do Passo 18 do brief na `main`:** rodar `git log --format="%h %ad" --date=iso -- docs/*/evals/eval-*.md` confirmando 1 commit por relatório, verificar evidências executadas em cada item e validar `docs/prd_progress.json` com todas as features `done` apontando para caminhos existentes e limpos.

## Questões em aberto

- Nenhuma no momento — mecanismo principal (subagente/headless de contexto vazio + Plano B janela manual), convenção `evals/eval-<ISO-ts>-<sha7>.md`, ordem de commit e checagens mecânicas nos gates definidos.

## Referências

- Brief: Requisito 5 (Avaliação independente), Requisito 6 (Estado do projeto), Passo 18 do Fluxo do avaliador e seção Entregável (`README.md`)
- Skills e comandos no repositório: `.agents/skills/evaluator/SKILL.md`, `.agents/skills/evaluator/references/report-template.md`, `.agents/skills/fix-runner/SKILL.md`, `.agents/skills/implement-and-evaluate/SKILL.md`, `.gemini/commands/evaluate.toml`, `.gemini/commands/fix.toml`, `.gemini/commands/orchestrate.toml`
- Documentos relacionados: [AGENTS](../../AGENTS.md)
