# Implementation Plan: F06 — Check-in e Painel do Organizador

**Prerequisites:**
- Node.js LTS (`>= 20`), npm workspaces e Docker Compose v2 (`postgres`) configurados
- Variáveis de ambiente padrão (`COMPOSE_PROJECT_NAME`, `PORT`, `DB_PORT`, `DATABASE_URL`)
- Módulos entregues por `F00`–`F05` (`owned-event.ts`, `session-auth.ts`, `tickets/index.ts`, `partner.ts`, `cancel-event.ts`, `EventManagePage.tsx`)

---

### Stage 1: Backend — Domínio de Check-in e Rotas do Organizador

**1. Domínio Transacional de Check-in** - Criar o módulo de check-in dentro do diretório de escrita de ingressos respeitando a ordem global de locks e a precedência de validação em cinco passos definida na especificação. Reexportar a função e seus tipos no ponto de entrada do domínio de ingressos.

**2. Rotas de Check-in e Painel do Organizador** - Implementar os endpoints autenticados de check-in e de leitura das métricas agregadas do evento sob o escopo de organizador e o guard centralizado de propriedade. Garantir normalização da entrada, mapeamento dos códigos de erro em português e testes automatizados cobrindo precedência, concorrência, isolamento entre organizadores e reflexão em ingressos de parceiros.

---

### Stage 2: Frontend — Painel de Métricas e Formulário de Check-in

**3. Cliente HTTP do Painel e Check-in** - Adicionar ao cliente de API do frontend os tipos e funções para buscar as métricas agregadas do evento e submeter códigos de check-in.

**4. Integração na Página de Gestão do Evento** - Exibir os seis indicadores do painel na página de gestão do organizador e incluir o formulário de check-in com feedback claro das mensagens de retorno, atualizando o painel automaticamente após check-in ou alterações de estado do evento.

---

### Stage 3: Regressão E2E e Validação Final

**5. Step E2E de Check-in, Painel e Convergência Wave 4** - Adicionar o script de passo E2E isolado com prefixo reservado validando o check-in, o painel com preços históricos e múltiplos canais, e a convergência pós-cancelamento entre API de parceiros e painel.

**6. Validação Completa dos Gates** - Executar a suíte completa de gates do repositório confirmando compilação, lint, testes automatizados e verificações mecânicas dos ADRs.
