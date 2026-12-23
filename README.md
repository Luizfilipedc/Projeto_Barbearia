# BarberFlow — Sistema de Gestão para Barbearias

Aplicação Web multi-barbearia para controle operacional em tempo real de cadeiras, barbeiros, cronômetro de atendimento, disponibilidade do estabelecimento, agendamentos próximos, fila de espera e painel gerencial do dono protegido por senha.

## Funcionalidades

- **Multi-barbearia (Multi-tenant):** login e cadastro de estabelecimentos com dados isolados por barbearia.
- **Operação ao vivo (Recepção):**
  - Cadeiras e barbeiros com status (`Livre`, `Em atendimento`, `Em pausa`, `Indisponível`).
  - Cronômetro em tempo real por cadeira (tempo decorrido, restante, barra de progresso e alerta de atraso).
  - Status do local (`Local Livre`, `Movimento Moderado`, `Local Lotado` com tempo estimado de espera, `Fechado`).
  - Próximos agendamentos com marcação de chegada, alerta de conflito de horário e fila de espera presencial.
- **Painel Público / TV (`?painel=<slug>`):** exibição de disponibilidade e previsão de cada cadeira sem expor dados dos clientes.
- **Painel do Dono (protegido por senha):**
  - Acompanhamento remoto de faturamento realizado, projeção do dia, ticket médio e desempenho por barbeiro.
  - Cadastro, edição e remoção de cortes e valores protegidos por senha do dono.
  - Configurações do estabelecimento e alteração da senha do dono.
- **Tema Claro e Escuro:** interface focada em ambiente de trabalho com alternância entre modo claro e escuro.

## Como executar localmente

Requer **Node.js 24+** (sem dependências externas de `npm`).

```bash
npm start
```

Acesse `http://localhost:3001` no navegador.

### Contas de demonstração

- **Barbearia Navalha de Ouro:** `admin@navalhadeouro.com` / `123456` • Senha do Dono: `9999`
- **Studio Corte & Brasa:** `admin@corteebrasa.com` / `123456` • Senha do Dono: `9999`

## Testes

```bash
npm test
```
