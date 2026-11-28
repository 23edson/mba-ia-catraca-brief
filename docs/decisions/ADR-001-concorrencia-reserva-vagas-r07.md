# ADR-001: Controle de concorrência na reserva de vagas com lock pessimista na linha do evento

| Campo | Valor |
| --- | --- |
| Status | Aceito |
| Data | 2026-11-28 |
| Regras relacionadas | R07, R05, R06, R03, R08, R11 |
| Decisores | Usuário (após Etapa 1 de research técnica) |

## Status

Aceito

## Contexto

Na regra `R07`, as vagas ocupadas de um evento nunca podem ultrapassar sua lotação, mesmo sob compras simultâneas (vitrine e API de parceiros); quando não há vaga disponível, a vitrine deve exibir `Ingressos esgotados` e a API deve responder `409` com `{"error":"sold_out"}`. Pela regra `R05`, vagas ocupadas correspondem aos ingressos em status `pending` ou `confirmed`, e pela regra `R06` cada compra nasce `pending`, já ocupa vaga e responde imediatamente sem aguardar o gateway. Além disso, a edição de lotação (`R03`) não pode ficar abaixo das vagas ocupadas e o cancelamento (`R11`) bloqueia novas vendas. No Fluxo do avaliador (passo 15), 30 compras simultâneas em um evento de lotação 5 (em duas rodadas com eventos novos) devem retornar exatamente `5` respostas `202` e `25` respostas `409`. A stack base definida é Node.js + TypeScript + PostgreSQL (Docker) + Vite.

## Decisão

Decidimos usar lock pessimista por linha do evento no PostgreSQL (`SELECT id, status, capacity, price_cents FROM events WHERE id = $1 FOR UPDATE`) dentro de uma transação `READ COMMITTED` curta para serializar a verificação de disponibilidade e a criação do ingresso `pending`, atendendo `R07` e `R05`–`R06`.

Dentro dessa mesma transação curta:
1. Valida-se o estado do evento (`published` e não cancelado, conforme `R02` e `R11`).
2. Calcula-se a ocupação real consultando a tabela de ingressos (`status IN ('pending', 'confirmed')`) apoiada por índice composto em `(event_id, status)`.
3. Caso haja vaga (`ocupadas < lotação`), insere-se o ingresso com status `pending` e o preço vigente no momento da compra (`R03`, `R12`) e confirma-se a transação (`COMMIT`).
4. O processamento/atraso do gateway de pagamento ocorre estritamente fora da transação de reserva.
5. Operações que alteram o mesmo invariante sobre o evento — redução de lotação (`R03`) e cancelamento de evento (`R11`) — devem adquirir o mesmo lock `FOR UPDATE` na linha do evento para evitar corridas entre compra, edição e cancelamento.
6. **Fronteira única de escrita (mitigação da disciplina de lock):** toda escrita em `tickets` e alterações de lotação/cancelamento de evento ficam concentradas em um único módulo transacional (ex.: `reserveSeat`, `updateCapacity`, `cancelEvent`), sendo proibido executar SQL de escrita em ingressos ou lotação fora desse módulo (regra registrada em `AGENTS.md`).
7. **Ordem global de aquisição de locks (prevenção de deadlock `40P01`):** toda transação que travar mais de uma tabela deve respeitar estritamente a ordem **`events` → `payment_jobs` → `tickets`** (alinhada ao [ADR-002](./ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md)).

## Alternativas consideradas

### Alternativa 1: Isolamento `SERIALIZABLE` (SSI) com retry na aplicação

- **Prós:** Sem lock explícito no SQL; o PostgreSQL detecta conflitos de serialização (*write skew*) automaticamente e elimina a preocupação manual com ordenação de locks.
- **Contras:** Sob rajadas de 30 requisições simultâneas no mesmo evento, gera cascata de aborts `SQLSTATE 40001` (*serialization failure*) e exige lógica de retry com backoff em todos os fluxos concorrentes (`R03`, `R07`, `R11`); se o limite de tentativas estourar para qualquer requisição, retorna `500` em vez de `202`/`409`.
- **Motivo do descarte:** Menor determinismo sob pico concentrado no mesmo evento (risco direto de falhar o passo 15 do avaliador) e maior complexidade de código (contrário ao princípio Ponytail) em comparação ao lock de linha.

### Alternativa 2: Contador desnormalizado (`occupied_seats`) com `UPDATE` condicional e `CHECK`

- **Prós:** Evita `COUNT(*)` na tabela de ingressos a cada compra e permite reforço estrutural via `CHECK (occupied_seats <= capacity AND occupied_seats >= 0)`.
- **Contras:** Introduz estado duplicado para as vagas ocupadas; todo fluxo que libera vaga — recusa do gateway (`R08`) e cancelamento em lote (`R11`) — precisa manter o contador em sincronia exata com os status em `tickets`, criando risco de drift permanente em casos de borda (como respostas tardias do gateway); ainda exige consulta extra para distinguir `404 event_not_available` de `409 sold_out` quando o `UPDATE` afeta zero linhas.
- **Motivo do descarte:** A fonte dupla de verdade aumenta a superfície de bugs entre features (`R08` e `R11`) para um ganho de performance irrelevante na escala de eventos pequenos do brief.

### Alternativa 3: Mutex em memória no processo Node.js ou lock distribuído em Redis

- **Prós:** Um mutex em memória reduz contenção imediata no pool de conexões do banco em processo único; Redis permite coordenação externa ao banco.
- **Contras:** O mutex em memória deixa de garantir `R07` assim que existir mais de um processo ou worker (ex.: worker separado de cancelamento/gateway) acessando o banco; Redis adiciona container, dependência e modos de falha distribuídos (expiração de TTL antes do commit) sem necessidade.
- **Motivo do descarte:** Mutex em memória não oferece garantia transacional no banco de dados e Redis viola simplicidade operacional (Ponytail) e complica o harness de subida/derrubada.

## Consequências

**Positivas**

- Comportamento determinístico sob rajadas no mesmo evento (`5` respostas `202` e `25` respostas `409`, sem falhas `40001`).
- Fonte única de verdade na tabela de ingressos (`tickets`), eliminando risco de dessincronização de saldo com `R08` e `R11`.
- Compras em eventos diferentes continuam executando em paralelo sem contenção entre si.
- Proteção unificada contra corridas entre compra (`R07`), redução de lotação (`R03`) e cancelamento (`R11`) ao reutilizar o lock na mesma linha do evento.
- Nenhuma dependência ou serviço adicional além do PostgreSQL já previsto na stack.

**Negativas**

- Escritas concorrentes sobre o mesmo evento ficam serializadas enquanto a transação de reserva segura o lock.
- Exige disciplina estrita para nunca executar I/O externo (como o gateway) dentro da transação e para dimensionar corretamente o pool de conexões e timeouts (`connectionTimeoutMillis`, `lock_timeout`) para suportar rajadas de 30+ requisições simultâneas.
- A garantia vale dentro da instância PostgreSQL apenas para os fluxos que respeitarem o contrato de adquirir `FOR UPDATE` na linha do evento; qualquer escritor que ignore o lock pode violar o invariante.

**Trade-off aceito:** Aceitamos menor vazão de escrita por evento sob contenção extrema em troca de determinismo exato (`5x 202` + `25x 409`), fonte única de verdade e proteção transacional simples entre `R07`, `R03` e `R11`.

## Estratégia de prova

- **Teste automatizado de integração (nos gates):** contra PostgreSQL real, disparar 30 compras simultâneas em evento novo de lotação 5 (por múltiplas rodadas) e verificar exatamente `5` respostas `202`, `25` respostas `409` (`sold_out`) e `5` registros ocupando vaga no banco.
- **Testes de corrida cross-feature:** executar em paralelo (a) compras simultâneas com tentativa de redução de lotação (`R03`) e (b) compras simultâneas com cancelamento de evento (`R11`), garantindo que a lotação nunca fica abaixo das vagas ocupadas e que nenhum ingresso `pending` nasce após o cancelamento.
- **Rede de segurança somente nos testes (não entra em produção):** após cada rajada/cenário concorrente, executar checagem explícita de invariante no banco (`COUNT(status IN ('pending', 'confirmed')) <= capacity` por evento), opcionalmente reforçada por trigger somente no ambiente de testes.
- **Teste de carga HTTP real (Passo 15 do avaliador):** executar `seq 30 | xargs -P 30` via `curl` contra a API de parceiros em pelo menos 5 eventos novos consecutivos, exigindo `5` respostas `202` e `25` respostas `409` em 100% das rodadas.

## Questões em aberto

- Dimensionamento exato do pool de conexões PostgreSQL (`max`, `connectionTimeoutMillis`) e `lock_timeout` — a definir na spec de infraestrutura/compra e validar no teste de rajada 30x. *(A política de ordenação global de locks foi fechada no item 7 da Decisão: `events` → `payment_jobs` → `tickets`.)*

## Referências

- Brief: `R03`, `R05`, `R06`, `R07`, `R08`, `R11`, `R12` e Passo 15 do Fluxo do avaliador
- Documentos relacionados: [AGENTS](../../AGENTS.md)
