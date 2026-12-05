<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Um plano de controle multi-agente local-first e orientado a Bots, com aplicativo desktop nativo para agentes de código.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Último lançamento" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Licença MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="Suporte multi-agente" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.de.md">Deutsch</a> ·
    <a href="./README.es.md">Español</a> ·
    <strong>Português</strong> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">Site</a> ·
    <a href="https://github.com/yaakua/botvis/releases">Releases</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">Requisitos &amp; Arquitetura</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Desktop Wails</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">Protocolo Relay &amp; Mobile</a> ·
    <a href="../README.md">Documentação</a>
  </p>
</div>

---

Botvis é um plano de controle open source, local-first, e aplicativo desktop nativo para executar Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx e agentes ACP em dezenas ou centenas de repositórios.

Construído sobre a base open source do [T3 Code](https://github.com/pingdotgg/t3code) e do [Up.computer](https://github.com/krl-gr/upcomputer), o Botvis reinventa o uso de múltiplos agentes de código em escala: em vez de gerenciar threads isoladas repositório por repositório, você começa por **Bots evolutivos e independentes de um único projeto** que compreendem todo o seu portfólio, mantêm memória em camadas e um grafo de ontologia de conhecimento, criam sub-executores dinâmicos sob demanda, transferem sessões entre provedores com segurança e aplicam aprovações localmente.

## Filosofia de design central: como o Botvis difere do T3 Code

Interfaces tradicionais para agentes de código (incluindo o T3 Code original) são **orientadas a projeto e a thread**: você escolhe um repositório, abre uma thread presa a uma sessão de provedor e acompanha tudo janela por janela. Esse modelo entra em colapso quando você mantém dezenas de sites, aplicativos móveis, softwares desktop, serviços e repositórios de infraestrutura.

O Botvis inverte o ponto de entrada para uma **orquestração orientada a Bots em todo o portfólio**, mantendo fronteiras rígidas de execução por projeto:

```text
Usuário ──▶ Bot (Instruções + Skills + Memória em 5 camadas + Ontologia + Escopo de Projetos)
              │
              ├──▶ Chat direto sem vínculo (arquitetura, triagem, planejamento global)
              ├──▶ Execução direcionada @Project (lease de worktree + memória + teto de permissão)
              └──▶ Fan-out de portfólio (criação dinâmica de Runs / Sub-agents entre repositórios)
```

### Principais diferenças arquiteturais

| Dimensão                             | T3 Code (upstream)                                                                | Botvis                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Paradigma principal**              | Orientado a projeto e thread: abrir um repo, iniciar thread ligada a um provedor. | **Plano de controle orientado a Bots**: comece no Bot Hub. Bots existem independentemente de um repositório, suportam roteamento `@Bot` / `@Project`, chat livre e fan-out de portfólio, criando executores temporários sem organograma fixo imposto.                                                                                                                                                                                                                |
| **Runtime Desktop**                  | Electron + Chromium embutido (~200-350 MB, consumo multiprocesso do Chromium).    | **Go nativo + Wails v3** (`apps/desktop-wails`) com WebView do SO (`WKWebView`, `WebView2`, `WebKitGTK`) + plano de controle em Go puro embarcado + SQLite WAL. Suporta modo `--standalone` em Go puro, federação Node completa e servidor headless `botvis-server`.                                                                                                                                                                                                 |
| **Descoberta e registro**            | Adição manual de workspaces.                                                      | **Scanner limitado a 3 níveis** (`packages/botvis-discovery`) com pontuação de confiança por evidências, importador de IDEs/CLIs externas (VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca), sondas de saúde e separação estrita entre `derivedTags` automáticas e `userTags`/aliases/logos do usuário.                                                                                                                                          |
| **Memória e Ontologia**              | Contexto por thread ou prompt de bot.                                             | **Modelo de memória em 5 camadas** (`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`) com propostas governadas (registro silencioso de fatos rotineiros; confirmação para conflitos, esquecimento e promoção) + **Grafo de ontologia de conhecimento** (`product_line`, `project`, `environment`, `conversation`, `decision`, `bot`, `concept` com relações `depends_on`, `deploys_to`, `consumes_api`, `shares_infra`, `decided_in`, `supersedes`). |
| **Continuidade entre provedores**    | Sessão presa a um único provedor.                                                 | `conversationId` visível desacoplado das sessões nativas usando **Context Bundles** estruturados, leases de git worktree, descoberta local de contas, painéis de cota em tempo real e failover automático (`AccountAutoSwitchService`).                                                                                                                                                                                                                              |
| **Segredos e governança**            | Credenciais de provedor e modos de permissão.                                     | **Cofre local criptografado (Secret Vault)** (`AES-256-GCM` + `scrypt`, arquivo `0600`) com ACLs por Bot/Skill, injeção efêmera em tempo de execução, mascaramento automático de saídas, aprovações de risco e trilha de auditoria imutável.                                                                                                                                                                                                                         |
| **Fonte única, múltiplas projeções** | Listas de threads e tarefas por workspace.                                        | SQLite WAL + stream de eventos append-only projetado simultaneamente no Bot Hub, Inbox global (prioridade Needs-Action, recibos de leitura independentes, ações em lote idempotentes), gaveta Attention, Cron Schedules, Portfólio, Ontologia, Vault e Aprovações.                                                                                                                                                                                                   |
| **Desacoplamento remoto e mobile**   | Acoplado ao relay do upstream.                                                    | **Protocolo Relay &amp; Mobile v1** sem portas de entrada (`apps/desktop-wails/internal/{auth,relay,gateway}`): tokens HMAC rotativos de 12h para bootstrap desktop, códigos de pareamento únicos (`XXXX-XXXX-XXXX-XXXX`) e tokens Device Bearer SHA-256 com escopo (`bv_dev_*`).                                                                                                                                                                                    |

## Recursos principais

- **Bot Hub &amp; Despacho dinâmico de executores**: Comece com um único Bot pessoal editável e removível (`Botvis`) em vez de uma hierarquia fixa de papéis, ou crie Bots especializados sob demanda. Cada Bot possui instruções, skills, escopo de projetos (`all`, `filter`, `explicit`) e agendamentos Cron que herdam dinamicamente sua memória e skills mais recentes.
- **Memória em 5 camadas &amp; Grafo de ontologia**: Isola memórias entre `Global Shared`, `Bot`, `Project Shared`, `Conversation` e `Task`, além de indexar repositórios e arquivos de deploy (Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI) em um grafo visual conectando projetos, ambientes, decisões e conversas.
- **Descoberta automática e saúde do portfólio**: Escaneia diretórios raiz até 3 níveis de profundidade com regras de exclusão, evidências de confiança, detecção de frameworks/logos e importação de VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo e Orca preservando tags e ícones do usuário.
- **Handoff entre provedores e cotas multi-conta**: Mantenha uma conversa contínua enquanto transfere a execução entre Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, Pi, Kiro, Muse Code, fx e ACP via pacotes `HandoffContext` versionados (metas, decisões, commit base, artefatos de diff/testes e segredos redigidos).
- **Cofre criptografado, aprovações e auditoria**: Armazene chaves API, tokens, senhas e chaves SSH em cofre local AES-256-GCM com controle por Bot e Skill. Ações de risco (`modify_code`, `git_push`, `deploy`, `delete_resource`, `outbound_message`, `policy_change`) exigem aprovação e geram logs imutáveis.
- **Desktop nativo Go + Wails v3**: Inicialização rápida e baixo uso de memória sem Chromium embutido. A IPC privilegiada usa injeção pré-`<head>` protegida por nonce aleatório de 256 bits por processo (`X-Botvis-Bridge-Nonce`).

## Arquitetura do sistema

```text
+-----------------------------------------------------------------------------+
|  Desktop nativo (Wails v3 + OS WebView) |  UI Web / Remota / Mobile         |
|  apps/desktop-wails (Go)                |  apps/web (React 19 + TanStack)   |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  Plano de controle &amp; Runtime de extensões                                   |
|  - Plano de controle Go puro (apps/desktop-wails/internal/*):               |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Servidor Node Effect (apps/server + packages/botvis-server):             |
|    orchestration-v2, Event Sink, CheckpointStore, MCP toolkits, SQLite WAL  |
|  - Motores de domínio Botvis (packages/botvis-{contracts,discovery,         |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | Adaptadores de provedor + Worktrees
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  Estado local (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts       |
+-----------------------------------------------------------------------------+
```

## Estrutura do repositório

- `apps/desktop-wails`: Aplicativo desktop nativo em Go + Wails v3 (`dev.botvis.desktop`), plano de controle Go puro, servidor headless `botvis-server` e implementação do Relay &amp; Mobile Protocol v1.
- `apps/web`: Interface web e desktop em React 19 + TanStack Router + Tailwind CSS 4.
- `apps/server`: Servidor Node.js Effect com orquestração por eventos, drivers multi-provedor, checkpointing git e toolkits MCP.
- `packages/botvis-contracts`: Schemas Effect e tipos de domínio para projetos, bots, memória em 5 camadas, ontologia, tarefas, handoffs, contas, aprovações, secret vault e backups.
- `packages/botvis-discovery`: Scanner de projetos em 3 níveis, sondas de saúde, descoberta de ontologia e roteador `@Bot` / `@Project`.
- `packages/botvis-execution`: Banco de projeções SQLite, orquestrador, montador de contexto, serviço de handoff, broker de contas, leases de worktree, store de ontologia, governança, agendador, cofre AES-256-GCM e motor de backup/migração.
- `packages/botvis-server`: `BOTVIS_SERVER_FEATURE` com migrações `botvis.core`, rotas HTTP/RPC, onboarding e ponte de chat de Bots.
- `packages/botvis-web`: `BOTVIS_WEB_FEATURE` com Bot Hub, Portfolio, Global Inbox, Schedules, Accounts, Approvals, Knowledge Ontology Graph e Secret Vault.
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime`: Schemas compartilhados, adaptadores, tarefas em segundo plano, automação de navegador e runtime de cliente.
- `docs`: Plano técnico e requisitos, arquitetura Wails, protocolo Relay &amp; Mobile, diretrizes de marca, guias de usuário e operação.

## Primeiros passos

### Opção 1: Releases pré-compiladas

Baixe builds nativos em [GitHub Releases](https://github.com/yaakua/botvis/releases) ou [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Conecte seus agentes em **Settings -> Providers**:

- **Codex**: Entre com ChatGPT em **Settings -> Providers**, ou instale a [Codex CLI](https://developers.openai.com/codex/cli) e execute `codex login`.
- **Claude Code**: Instale o [Claude Code](https://claude.com/product/claude-code) e execute `claude auth login`.
- **Cursor**: Entre via **Settings -> Providers -> Cursor**, ou defina `CURSOR_API_KEY`.
- **OpenCode**: Instale o [OpenCode](https://opencode.ai) e execute `opencode auth login`.
- **Grok Build**: Instale a [Grok Build CLI](https://x.ai/cli) e execute `grok login`.
- **Antigravity, Pi, Kiro, Muse Code, fx e ACP Registry**: Configure em **Settings -> Providers** (veja [configuração de provedores](../user/install.md#providers)).

### Opção 2: Executar a partir do código-fonte

**Pré-requisitos**: Node.js `24.13.1` ou superior, `pnpm` (`pnpm@12.14.0` via Corepack), Go `1.26+` (para builds desktop Wails v3), Git e ao menos uma CLI de agente de código.

```bash
# 1. Instalar dependências do workspace
pnpm install

# 2. Iniciar web + servidor Node em modo dev
pnpm run dev

# 3. Ou iniciar o aplicativo nativo Go + Wails v3 em modo dev
pnpm run dev:desktop

# 4. Ou executar o app Wails em modo Go puro autônomo (sem Node)
node scripts/build-wails-desktop.mjs --dev --standalone
```

Comandos adicionais de build e teste:

```bash
# Compilar pacote nativo Wails para o sistema atual (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Executar testes Go do plano de controle e desktop com detector de race
pnpm run test:desktop:wails

# Verificar consistência da marca Botvis
node scripts/check-branding.ts
```

O estado local fica em `~/.botvis` por padrão (`BOTVIS_HOME`, com aliases retrocompatíveis `UPCOMPUTER_*` e `T3CODE_*`). Veja [docs/operations/development.md](../operations/development.md) e [docs/WAILS_DESKTOP_ARCHITECTURE.md](../WAILS_DESKTOP_ARCHITECTURE.md).

## Atribuição e agradecimentos

O Botvis é desenvolvido sobre a base open source do **[T3 Code](https://github.com/pingdotgg/t3code)** (por [T3 Tools Inc.](https://github.com/pingdotgg)) e do **[Up.computer](https://github.com/krl-gr/upcomputer)** (por [Kirill Gurianov](https://github.com/krl-gr)).

Somos profundamente gratos aos autores do **T3 Code** e aos mantenedores e contribuidores do **Up.computer** por criarem e disponibilizarem em código aberto o motor de orquestração Effect orientado a eventos, a camada de adaptadores multi-provedor, os checkpoints em refs git ocultas e a arquitetura extensível de plugins sobre os quais o Botvis foi construído.

Por decisão técnica, escopos internos de pacotes (`@t3tools/*`), prefixos de variáveis de compatibilidade (`T3CODE_*`) e protocolos centrais permanecem alinhados ao upstream, enquanto a identidade visual, o runtime nativo Go + Wails v3 e o plano de controle multi-projeto (`packages/botvis-*`, `apps/desktop-wails`) são desenvolvidos e mantidos de forma independente pelo Botvis. Veja [docs/branding.md](../branding.md).

## Licença e aviso de marca

O Botvis é licenciado sob a **Licença MIT**, em conformidade com o T3 Code e o Up.computer. Veja [LICENSE](../../LICENSE) (preservando os avisos de copyright da **T3 Tools Inc.** e de **Kirill Gurianov**, juntamente com **yaakua / Botvis Contributors**) e [third-party-licenses/](../../third-party-licenses/).

A licença MIT cobre apenas o código-fonte e não concede direitos sobre os nomes, logotipos ou identidades visuais de T3 Code, Up.computer ou Botvis. O Botvis é um projeto independente, sem afiliação ou endosso da T3 Tools Inc. ou do Up.computer.

## Contribuições e feedback

Contribuições, relatos de bugs e discussões arquiteturais são muito bem-vindos:

- Issues e solicitações: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Guia de contribuição: [CONTRIBUTING.md](../../CONTRIBUTING.md)
- Política de segurança: [SECURITY.md](../../SECURITY.md)
