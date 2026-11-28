# ADR-NNN: [Decisão em uma frase]

| Campo | Valor |
| --- | --- |
| Status | Proposto / Aceito / Substituído por ADR-NNN |
| Data | AAAA-MM-DD |
| Regras relacionadas | RXX, RYY (ou Infra/Harness) |
| Decisores | [quem aprovou a decisão] |

<!--
REGRAS (apague este bloco no documento final)
- Um ADR = uma decisão. Detalhes de implementação ficam em docs/FXX-*/spec.md.
- Cite sempre a regra do brief (R01–R13) ou fato verificado do código (`caminho:linha`).
- Liste pelo menos 2 alternativas reais consideradas, cada uma com Prós, Contras e Motivo do descarte.
- Consequências devem ter Positivas, Negativas e uma linha explícita "Trade-off aceito:".
- Inclua como provar/verificar a decisão na prática (especialmente para R07 e R11).
- Nunca inclua caminhos absolutos locais (/home/ ou file:///) nem mencione arquivos inexistentes como existentes.
-->

## Status

Aceito

## Contexto

Qual problema técnico, requisito do brief (`RXX`) ou restrição operacional motivou esta decisão. De 3 a 6 linhas, sem misturar solução com problema.

## Decisão

Decidimos [escolha concreta], porque [motivo técnico principal] (atendendo `RXX`).

## Alternativas consideradas

### Alternativa 1: [nome]

- **Prós:** [..]
- **Contras:** [..]
- **Motivo do descarte:** [..]

### Alternativa 2: [nome]

- **Prós:** [..]
- **Contras:** [..]
- **Motivo do descarte:** [..]

## Consequências

**Positivas**

- [..]

**Negativas**

- [..]

**Trade-off aceito:** [o que se ganha em troca do que se perde, em uma frase]

## Estratégia de prova

- [como verificar objetivamente em teste/harness que a decisão cumpre o requisito — ex.: comando, cenários de borda, critério de aprovação]

## Questões em aberto

- [ponto ainda pendente para a spec/implementação, ou "Nenhuma no momento."]

## Referências

- Brief: `RXX`
- Documentos relacionados: [PRD](../PRD.md) · [AGENTS](../../AGENTS.md)
