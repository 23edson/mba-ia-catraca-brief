---
name: decision-research
description: Conduz research técnica em duas etapas com aprovação obrigatória do usuário e gera/valida Architecture Decision Records (ADRs) em docs/decisions/ (adaptada das skills adr-generator e rfc-generator do t5). Use antes de fechar decisões arquiteturais relevantes (ex.: concorrência R07, gateway assíncrono R06/R08/R11, camada HTTP/DB, isolamento do avaliador).
---

# Decision Research & ADR Generator (Adaptado do t5)

Conduz research técnica estruturada e registra decisões arquiteturais em `docs/decisions/ADR-NNN-<titulo-em-kebab-case>.md` seguindo `references/adr-template.md`.

**Regra central:** nenhuma decisão arquitetural é tomada unilateralmente. A execução ocorre em **duas etapas obrigatórias**, separadas por aprovação explícita do usuário. Honre **RTK** (comandos de terminal/git) e **Ponytail** (preferir a solução mais simples que resolve todos os edge cases, sem over-engineering).

---

## Fluxo em Duas Etapas (Aprovação Obrigatória)

### Etapa 1 — Research e Proposta de Decisão (NÃO gera ADR ainda)

1. **Delimitar o problema e as restrições reais:**
   - Leia as regras relevantes do brief (`../descricao.md` ou `docs/PRD.md`, ex.: `R07`, `R11`, contrato fixo da API, restrição da máquina do avaliador: Linux/macOS + Docker + Git + Node.js LTS).
   - Se já houver código no repositório, verifique os fatos reais no código antes de propor mudanças. Nunca trate arquivos futuros como existentes.
2. **Pesquisar alternativas reais (mínimo 2, ideal 3):**
   - Compare abordagens tecnicamente viáveis para a stack definida em `AGENTS.md` (`Node.js + TypeScript + PostgreSQL + Vite`).
   - Para cada alternativa, documente objetivamente:
     - **Como funciona** (mecanismo concreto);
     - **Prós** e **Contras** reais (sem inventar contras artificiais);
     - **Comportamento sob falha/concorrência** (ex.: 30 requisições simultâneas, crash/restart, resposta tardia após cancelamento);
     - **Complexidade (Ponytail)** (novas dependências, containers extras, superfície de erro);
     - **Como provar que funciona** (teste/experimento reproduzível).
3. **Apresentar relatório de research ao usuário:**
   - Resumo do problema e regras envolvidas (`RXX`);
   - Tabela comparativa das alternativas;
   - Recomendação justificada + trade-off explícito aceito;
   - Questões em aberto / riscos que precisam de validação.
4. **Parar e aguardar aprovação explícita.**
   - Não crie nem edite arquivos em `docs/decisions/` nesta etapa.
   - Não trate silêncio ou perguntas de esclarecimento como aprovação.
   - Se o usuário escolher outra alternativa ou pedir ajustes, incorpore e confirme antes de avançar.

### Etapa 2 — Registro e Validação do ADR (somente após aprovação)

1. Determine o próximo número sequencial (`ADR-001`, `ADR-002`, ...) inspecionando `docs/decisions/`.
2. Crie `docs/decisions/ADR-NNN-<titulo-em-kebab-case>.md` seguindo exatamente `references/adr-template.md` (removendo comentários de instrução e placeholders).
3. **Validação estrutural obrigatória:** execute a partir da raiz do repositório:
   ```bash
   python3 .agents/skills/decision-research/scripts/verificar_adr.py docs/decisions/ADR-NNN-<titulo>.md
   ```
   Corrija todos os `ERRO` e reporte qualquer `AVISO`. Ao fechar um conjunto de ADRs, rode também com `--all`.
4. **Revisão semântica obrigatória (além do script):**
   - Cada afirmação distingue claramente regra do brief (`RXX`), fato verificado no código e análise técnica.
   - **Sem afirmações absolutas indevidas:** evite "garante 100% sem falhas"; especifique exatamente o escopo da garantia (ex.: atomicidade no banco dentro da mesma instância PostgreSQL, o que acontece sob timeout/retry/crash).
   - **Proposto vs. existente:** arquivos/módulos ainda não implementados devem ser descritos como proposta, nunca como código já existente.
   - **Zero caminhos absolutos locais** (`/home/...` ou `file:///`).
   - **Trade-off honesto:** consequências negativas reais e uma linha clara de `Trade-off aceito`.
5. Atualize o resumo de decisões em `AGENTS.md` (link relativo `./docs/decisions/ADR-NNN-...md`) somente se solicitado ou se o ADR fechar uma decisão estrutural da Fase 0.
6. Relate em poucas linhas: caminho do ADR gerado, resultado do `verificar_adr.py`, avisos e questões em aberto. Não faça commit automático sem pedido.

---

## Regras de Conteúdo (herdadas e adaptadas do t5)

1. **Um ADR = uma decisão.** Fluxos detalhados, schemas completos e payloads ficam em `docs/FXX-*/spec.md`.
2. **Sem números ou regras inventadas.** Limites, tempos e erros do produto (ex.: 2–5s, 30–40s, 10s, 409 `sold_out`) devem citar a regra do brief (`R01`–`R13`).
3. **Descartados e adiados** ficam exclusivamente em `## Alternativas consideradas` e `## Questões em aberto` — nunca na seção `## Decisão`.
4. **Caminhos de código verificados:** só cite caminhos literais de código se o arquivo existir no repositório; caso contrário, descreva o componente conceitualmente ou marque `(proposto)`.
5. **Imutabilidade de decisões antigas:** se uma decisão mudar depois, crie um novo ADR marcando o anterior como `Substituído por ADR-NNN`.
