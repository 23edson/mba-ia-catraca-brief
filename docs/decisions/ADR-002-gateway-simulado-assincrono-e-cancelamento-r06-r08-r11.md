# ADR-002: Gateway simulado assíncrono com tabela `payment_jobs` e poller `SKIP LOCKED`

| Campo | Valor |
| --- | --- |
| Status | Aceito |
| Data | 2026-11-28 |
| Regras relacionadas | R06, R08, R11, R05 |
| Decisores | Usuário (aprovado com ajustes após Etapa 1 de research e revisão de deadlock/latência) |

## Status

Aceito

## Contexto

Pela regra `R06`, cada compra nasce com status `pending`, já ocupa vaga (`R05`) e responde imediatamente (`202` na API de parceiros) sem aguardar o gateway de pagamento. No modo padrão do produto, o gateway é simulado pelo final do cartão de 16 dígitos (`0001` aprova em 2–5s; `0002` recusa em 2–5s; `0003` aprova em 30–40s; `0004` recusa em 30–40s; outros recusam em 2–5s), transitando o ingresso para `confirmed` ou `declined` (`R08`, liberando a vaga na recusa). Pela regra `R11`, o cancelamento de um evento publicado é irreversível: em até 10 segundos, ingressos `confirmed` passam a `refunded` e `pending` passam a `cancelled`, e qualquer resposta do gateway que chegue posteriormente (como um cartão `0003` respondendo após 30–40s) não pode alterar o status de nenhum deles.

## Decisão

Decidimos implementar o processamento assíncrono do gateway simulado com uma **tabela `payment_jobs` no PostgreSQL** gravada na mesma transação de reserva do [ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md) e consumida por um **poller no próprio processo da API** usando `FOR UPDATE SKIP LOCKED`, sem fila externa nem worker separado:

1. **Fronteira modular do gateway simulado:** o gateway simulado não roda como serviço/processo separado; um módulo `gateway` expõe `schedule(cardLast4)` retornando `{ outcome, delayMs }`, preservando a fronteira de substituição caso um gateway real venha a ser integrado no futuro.
2. **Privacidade e persistência mínima:** o número completo do cartão nunca é persistido — `payment_jobs` armazena apenas `ticket_id`, `outcome` (e opcionalmente `card_last4`), `run_at` e `done_at`.
3. **Faixas de atraso com folga real e relógio único no banco:** sem variáveis de override definidas, o atraso sorteado permanece dentro das faixas do brief com margem segura para poll, commit e recarregamento de página, e `run_at` é **calculado no SQL do PostgreSQL** (`now() + make_interval(secs => $delaySecs)`) — nunca no relógio do Node — eliminando qualquer skew de clock frente ao `now()` do poller:
   - `0001` (`confirmed`), `0002` (`declined`) e outros finais (`declined`): sorteio entre **2,0 s e 4,0 s** (dentro de 2–5 s, deixando ~900 ms de margem para o limite de 5 s).
   - `0003` (`confirmed`) e `0004` (`declined`): sorteio entre **30,0 s e 39,0 s** (dentro de 30–40 s).
4. **Índice parcial e claim curto sem segurar transação durante o atraso:** criar o índice parcial `CREATE INDEX ON payment_jobs (run_at) WHERE done_at IS NULL;` para manter o polling barato. O poller executa a cada **100 ms** (`GATEWAY_POLL_MS` padrão `100`) em transações curtas sem I/O externo:
   ```sql
   SELECT id, ticket_id, outcome
   FROM payment_jobs
   WHERE run_at <= now() AND done_at IS NULL
   ORDER BY run_at
   FOR UPDATE SKIP LOCKED
   LIMIT 10;
   ```
   Na mesma transação (respeitando a ordem global de locks **`events` → `payment_jobs` → `tickets`** do [ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md)), para cada job capturado:
   - Executa `UPDATE tickets SET status = $outcome WHERE id = $ticket_id AND status = 'pending'`.
   - Marca `UPDATE payment_jobs SET done_at = now() WHERE id = $job_id` **incondicionalmente, mesmo quando o `UPDATE tickets` afetar 0 linhas** (ticket já `cancelled` ou `refunded` por `R11`), evitando reprocessamento em loop infinito a cada poll.
5. **Resiliência e ciclo de vida do poller (no processo da API):**
   - Agendamento via **`setTimeout` recursivo** (nunca `setInterval`), garantindo que dois ciclos nunca se sobreponham.
   - Todo ciclo é envolvido em **`try/catch`** com log estruturado de erro, impedindo que uma exceção transitória mate o loop e deixe ingressos presos em `pending`.
   - **Shutdown limpo:** ao encerrar o servidor, interrompe novos agendamentos e **aguarda o ciclo em andamento concluir** antes de fechar o pool do PostgreSQL.
   - **Recuperação no boot:** automática e sem lógica especial — o poller captura quaisquer jobs vencidos, inclusive os que venceram enquanto a API estava fora.
6. **Cancelamento irreversível (`R11`) sem tocar em `payment_jobs` (prevenção de deadlock `40P01`):** na mesma transação que adquire `FOR UPDATE` na linha do evento ([ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md)), marca o evento como `cancelled` e atualiza em lote `confirmed → refunded` e `pending → cancelled`. **Não há limpeza de `payment_jobs` no cancelamento**: tocar `payment_jobs` depois de travar `tickets` inverteria a ordem de locks em relação ao poller (`payment_jobs → tickets`), provocando deadlocks `40P01` sob carga. A garantia de `R11` vem integralmente do `WHERE status = 'pending'` e os jobs vencidos são encerrados pelo `done_at` incondicional.
7. **Variáveis de ambiente exclusivas de teste:** `GATEWAY_FAST_MS` (quando definida, substitui todos os atrasos) e `GATEWAY_POLL_MS` (padrão `100`). O modo padrão de subida (incluindo o Docker Compose padrão) não deve definir nenhum override de atraso.

## Alternativas consideradas

### Alternativa 1: `setTimeout` em memória no processo Node.js com guarda `WHERE status = 'pending'`

- **Prós:** Implementação mínima, sem tabela adicional e sem loop de polling periódico; a guarda `WHERE status = 'pending'` também impede sobrescrita pós-cancelamento (`R11`).
- **Contras:** Volátil — qualquer reinício ou crash do processo Node durante os 30–40s de cartões lentos (`0003`/`0004`) perde o agendamento e deixa ingressos presos em `pending` indefinidamente; não há atomicidade entre o `COMMIT` da compra e o agendamento do timer; não coordena múltiplas instâncias.
- **Motivo do descarte:** Perda silenciosa de agendamentos em reinícios durante janelas de 30–40s e ausência de garantia transacional entre criação do ingresso e disparo do pagamento.

### Alternativa 2: Fila externa (Redis/BullMQ ou RabbitMQ) com worker separado

- **Prós:** Suporte nativo a jobs atrasados, retries e observabilidade de fila em arquiteturas distribuídas.
- **Contras:** Introduz container, porta e dependências extras no harness de subida/derrubada; cria risco de *dual-write* entre PostgreSQL e broker caso não se implemente outbox; ainda exige guarda condicional `WHERE status = 'pending'` no banco para `R11`.
- **Motivo do descarte:** Aumenta a superfície de falha dos comandos de `up`/`down` e adiciona complexidade desproporcional ao MVP (contrário ao princípio Ponytail).

### Alternativa 3: Limpar `payment_jobs` pendentes dentro da transação de cancelamento (`R11`)

- **Prós:** Evita que o poller leia jobs de eventos já cancelados após o vencimento de `run_at`.
- **Contras:** Cria inversão de ordem de locks entre cancelamento (`events → tickets → payment_jobs`) e poller (`payment_jobs → tickets`), disparando deadlocks `40P01` sob cancelamento concorrente com o poller (ou exigiria travar `payment_jobs` antes de `tickets` em todo cancelamento).
- **Motivo do descarte:** Risco real de deadlock `40P01` sem ganho funcional — `WHERE status = 'pending'` + `done_at` incondicional já encerram os jobs com segurança.

## Consequências

**Positivas**

- Atomicidade entre a reserva do ingresso `pending` (`R06`) e o agendamento do pagamento, sem *dual-write* e sem skew de relógio (`now()` único no PostgreSQL).
- Ausência de deadlock `40P01` entre poller e cancelamento pela ordem global `events → payment_jobs → tickets` e pela não manipulação de `payment_jobs` em `R11`.
- Durabilidade automática frente a reinícios do processo Node e segurança sob múltiplas instâncias da API via `FOR UPDATE SKIP LOCKED` + `UPDATE` condicional.
- Folga confortável (~900 ms) abaixo do teto de 5 s para confirmação do cartão `0001` com poll de 100 ms sobre índice parcial.
- Nenhum container ou processo extra além do PostgreSQL e da própria API, e nenhum número completo de cartão persistido.

**Negativas**

- Adiciona uma tabela (`payment_jobs`), índice parcial e loop de polling a cada 100 ms no processo da API, exigindo controle rigoroso de `setTimeout` recursivo, `try/catch` e drenagem no shutdown.
- Jobs de eventos cancelados permanecem na tabela até o vencimento de `run_at`, quando o poller os marca com `done_at` sem alterar `tickets`.

**Trade-off aceito:** Aceitamos manter uma tabela de jobs e um poller recursivo de 100 ms (com drenagem no shutdown e jobs de eventos cancelados encerrados no vencimento) em troca de durabilidade real, zero *dual-write*, prevenção de deadlock `40P01` e nenhum container adicional.

## Estratégia de prova

- **Perfis de cartão e validação (`R06`, `R08`):** testes automatizados com `GATEWAY_FAST_MS` cobrindo `0001`, `0002`, `0003`, `0004`, final genérico, rejeição de cartão != 16 dígitos antes de criar ingresso e liberação de vaga em `declined`.
- **Guarda de configuração padrão:** teste automatizado que falha caso a configuração padrão do Docker Compose ou scripts de subida definam `GATEWAY_FAST_MS` ou qualquer override de atraso.
- **Latência no modo padrão (`p100 < 5 s`):** teste que dispara múltiplas compras com cartão `0001` no modo padrão (sem `GATEWAY_FAST_MS`) e mede o tempo até `confirmed`, exigindo **p100 abaixo de 5 s** (não apenas uma única amostra).
- **Teste de reinício:** criar compra com cartão `0003`, encerrar o processo da API, subir novamente e verificar que o ingresso resolve corretamente após `run_at`.
- **Teste de duas instâncias:** executar dois pollers concorrentes contra o mesmo PostgreSQL e validar que nenhum job produz processamento duplicado e todos recebem `done_at`.
- **Teste de rajada de cancelamento contra poller ativo (`R11` + zero `40P01`):** disparar compras `0001` com `GATEWAY_FAST_MS` baixo e cancelar eventos concorrentemente em loop de N iterações no instante do vencimento dos jobs, assertando **zero erros `40P01` (deadlock)**, nenhum ingresso `confirmed` ou `pending` restante em evento cancelado e todos os jobs vencidos marcados com `done_at`.
- **Validação no modo padrão real (Fluxo do avaliador, passos 5–8 e 12–14):** executar sem override de atraso, confirmando confirmação ≤5 s (`0001`), recusa/aprovação em 30–40 s (`0004`/`0003`) e permanência de `cancelled` após 45 s.

## Questões em aberto

- Nenhuma no momento — alternativa (`payment_jobs` + poller), faixa rápida (`2,0–4,0 s`), polling (`100 ms`), ordem global de locks (`events → payment_jobs → tickets`), `run_at` no SQL e variáveis de ambiente (`GATEWAY_FAST_MS`, `GATEWAY_POLL_MS`) definidos.

## Referências

- Brief: `R05`, `R06`, `R08`, `R11`, seção Gateway de pagamento simulado e Passos 5–8 e 12–14 do Fluxo do avaliador
- Documentos relacionados: [ADR-001](./ADR-001-concorrencia-reserva-vagas-r07.md) · [AGENTS](../../AGENTS.md)
