<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Un control plane multi-agente local-first e Bot-first con app desktop nativa per coding agent.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Ultima release" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Licenza MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="Supporto multi-agente" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.de.md">Deutsch</a> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.pt-BR.md">Português</a> ·
    <a href="./README.ru.md">Русский</a> ·
    <strong>Italiano</strong>
  </p>

  <p>
    <a href="https://botvis.dev">Sito web</a> ·
    <a href="https://github.com/yaakua/botvis/releases">Release</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">Requisiti &amp; Architettura</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Desktop Wails</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">Protocollo Relay &amp; Mobile</a> ·
    <a href="../README.md">Documentazione</a>
  </p>
</div>

---

Botvis è un control plane open source, local-first, e un'app desktop nativa per orchestrare Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx e agenti ACP su decine o centinaia di repository.

Costruito sulle fondamenta open source di [T3 Code](https://github.com/pingdotgg/t3code) e [Up.computer](https://github.com/krl-gr/upcomputer), Botvis ripensa il lavoro con i coding agent su larga scala: invece di gestire thread isolati un repository alla volta, si parte da **Bot evolutivi indipendenti dal singolo repo** che comprendono l'intero portfolio, sviluppano una memoria a strati e un grafo di ontologia della conoscenza, avviano sotto-esecutori dinamici su richiesta, trasferiscono sessioni tra provider e applicano approvazioni di sicurezza in locale.

## Filosofia di design: come Botvis si differenzia da T3 Code

Le GUI tradizionali per agenti di codice (incluso T3 Code originale) sono **centrate su progetto e thread**: scegli un singolo repository, apri un thread legato a un solo provider e segui il lavoro finestra per finestra. Questo approccio si rompe quando gestisci decine di siti web, app mobili, software desktop, servizi e repository infrastrutturali.

Botvis sposta il punto di ingresso verso un'**orchestrazione Bot-first sull'intero portfolio**, mantenendo confini di esecuzione rigorosi per ogni progetto:

```text
Utente ──▶ Bot (Istruzioni + Skill + Memoria a 5 livelli + Ontologia + Ambito progetti)
             │
             ├──▶ Chat diretta senza vincoli (architettura, triage, pianificazione)
             ├──▶ Esecuzione mirata @Project (lease worktree + memoria progetto + permessi)
             └──▶ Fan-out su portfolio (creazione dinamica di Run / Sub-agent per repo)
```

### Principali differenze architetturali

| Dimensione                                | T3 Code (upstream)                                                                | Botvis                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Paradigma primario**                    | Project-first e thread-first: apri un repo, avvia un thread legato a un provider. | **Control plane Bot-first**: parti dal Bot Hub. I Bot esistono indipendentemente da un singolo repo, supportano routing `@Bot` / `@Project`, chat libera e fan-out su portfolio, creando esecutori temporanei senza organigrammi rigidi imposti.                                                                                                                                                                                                              |
| **Runtime Desktop**                       | Electron + Chromium incluso (~200-350 MB, memoria multi-processo Chromium).       | **Go nativo + Wails v3** (`apps/desktop-wails`) con WebView di sistema (`WKWebView`, `WebView2`, `WebKitGTK`) + control plane pure-Go integrato + SQLite WAL. Modalità `--standalone` pure-Go, federazione Node completa e server headless `botvis-server`.                                                                                                                                                                                                   |
| **Scoperta e registro progetti**          | Aggiunta manuale dei workspace.                                                   | **Scanner limitato a 3 livelli** (`packages/botvis-discovery`) con punteggio di confidenza basato su evidenze, importazione da IDE/CLI esterni (VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca), probe di salute e separazione netta tra `derivedTags` automatici e `userTags`/alias/loghi dell'utente.                                                                                                                                  |
| **Memoria e Ontologia**                   | Contesto limitato al thread o al bot.                                             | **Modello di memoria a 5 livelli** (`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`) con proposte governate (acquisizione silenziosa dei fatti di routine; conferma su conflitti, oblio e promozione) + **Grafo di ontologia della conoscenza** (`product_line`, `project`, `environment`, `conversation`, `decision`, `bot`, `concept` e relazioni `depends_on`, `deploys_to`, `consumes_api`, `shares_infra`, `decided_in`, `supersedes`). |
| **Continuità cross-provider e account**   | Sessione vincolata a un singolo provider.                                         | `conversationId` visibile disaccoppiato dalle sessioni dei provider tramite **Context Bundle** strutturati, lease git worktree, rilevamento locale degli account, quote in tempo reale e failover automatico (`AccountAutoSwitchService`).                                                                                                                                                                                                                    |
| **Segreti e governance**                  | Credenziali dei provider e modalità di permesso.                                  | **Secret Vault locale cifrato** (`AES-256-GCM` + `scrypt`, archivio `0600`) con ACL per Bot/Skill, iniezione effimera a runtime, mascheramento automatico dell'output, approvazioni per azioni ad alto rischio e audit log immutabili.                                                                                                                                                                                                                        |
| **Unica fonte di verità, viste multiple** | Liste di thread e task per workspace.                                             | SQLite WAL + stream di eventi append-only proiettati in Bot Hub, Global Inbox (priorità Needs-Action, ricevute di lettura indipendenti, batch idempotenti), Attention Drawer, Cron Schedules, Portfolio, Ontologia, Vault e Approvazioni.                                                                                                                                                                                                                     |
| **Disaccoppiamento remoto &amp; mobile**  | Accoppiato al relay upstream.                                                     | **Relay &amp; Mobile Protocol v1** senza porte in ingresso (`apps/desktop-wails/internal/{auth,relay,gateway}`): token HMAC rotanti ogni 12h, codici di pairing monouso (`XXXX-XXXX-XXXX-XXXX`) e token Device Bearer SHA-256 con scope limitato (`bv_dev_*`).                                                                                                                                                                                                |

## Funzionalità principali

- **Bot Hub e dispatch dinamico degli esecutori**: Inizia con un solo Bot personale modificabile ed eliminabile (`Botvis`) al posto di una gerarchia prefissata, oppure crea Bot specializzati su misura. Ogni Bot possiede istruzioni, skill, ambito progetti (`all`, `filter`, `explicit`) e pianificazioni Cron dedicate che ereditano dinamicamente memoria e skill aggiornate.
- **Memoria a 5 livelli e grafo di ontologia**: Isola la memoria tra `Global Shared`, `Bot`, `Project Shared`, `Conversation` e `Task`, analizzando inoltre repository e configurazioni di deploy (Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI) per costruire un grafo visuale tra progetti, ambienti, decisioni e conversazioni.
- **Scoperta automatica dei progetti e salute del portfolio**: Scansiona le directory radice fino a 3 livelli di profondità con regole di esclusione, rilevamento di framework e loghi e importazione da VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo e Orca senza sovrascrivere tag e icone personali.
- **Handoff cross-provider e broker multi-account**: Mantieni un'unica conversazione continua passando l'esecuzione tra Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, Pi, Kiro, Muse Code, fx e ACP mediante pacchetti `HandoffContext` versionati (obiettivi, decisioni, commit base, artefatti diff/test e segreti oscurati).
- **Secret Vault cifrato, approvazioni e audit trail**: Proteggi API key, token, password e chiavi SSH in locale con AES-256-GCM e permessi per Bot e Skill. Le azioni critiche (`modify_code`, `git_push`, `deploy`, `delete_resource`, `outbound_message`, `policy_change`) passano da policy di approvazione e log immutabili.
- **Desktop nativo Go + Wails v3**: Avvio rapido e basso consumo di memoria senza Chromium integrato. L'IPC privilegiata usa iniezione pre-`<head>` protetta da nonce casuale a 256 bit per processo (`X-Botvis-Bridge-Nonce`).

## Architettura di sistema

```text
+-----------------------------------------------------------------------------+
|  Desktop nativo (Wails v3 + OS WebView) |  UI Web / Remota / Mobile         |
|  apps/desktop-wails (Go)                |  apps/web (React 19 + TanStack)   |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  Control Plane &amp; Runtime di estensione                                      |
|  - Control Plane pure-Go (apps/desktop-wails/internal/*):                   |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Server Node Effect (apps/server + packages/botvis-server):               |
|    orchestration-v2, Event Sink, CheckpointStore, MCP toolkits, SQLite WAL  |
|  - Motori di dominio Botvis (packages/botvis-{contracts,discovery,          |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | Adattatori provider + Worktree Lease
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  Stato locale (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts       |
+-----------------------------------------------------------------------------+
```

## Struttura del repository

- `apps/desktop-wails`: App desktop nativa Go + Wails v3 (`dev.botvis.desktop`), control plane pure-Go, server headless `botvis-server` e implementazione Relay &amp; Mobile Protocol v1.
- `apps/web`: Interfaccia web e desktop in React 19 + TanStack Router + Tailwind CSS 4.
- `apps/server`: Server Node.js Effect per orchestrazione event-sourced, driver multi-provider, checkpoint git e toolkit MCP.
- `packages/botvis-contracts`: Schemi Effect e tipi di dominio per progetti, bot, memoria a 5 livelli, ontologia, task, handoff, account, approvazioni, vault e backup.
- `packages/botvis-discovery`: Scanner progetti a 3 livelli, probe di salute, scoperta ontologica e router `@Bot` / `@Project`.
- `packages/botvis-execution`: DB di proiezione SQLite, orchestratore, assemblatore di contesto, servizio handoff, broker account, lease worktree, store ontologia, governance, scheduler, vault AES-256-GCM e motore di backup/migrazione.
- `packages/botvis-server`: `BOTVIS_SERVER_FEATURE` con migrazioni `botvis.core`, rotte HTTP/RPC, onboarding e bridge chat per Bot.
- `packages/botvis-web`: `BOTVIS_WEB_FEATURE` con viste Bot Hub, Portfolio, Global Inbox, Schedules, Accounts, Approvals, Knowledge Ontology Graph e Secret Vault.
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime`: Schemi condivisi, adattatori provider, task in background, automazione browser e client runtime.
- `docs`: Piano tecnico e requisiti, architettura Wails, specifica Relay &amp; Mobile, linee guida sul brand, guide utente e runbook operativi.

## Guida introduttiva

### Opzione 1: Release desktop precompilate

Scarica le build native da [GitHub Releases](https://github.com/yaakua/botvis/releases) o [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Collega i tuoi coding agent in **Settings -> Providers**:

- **Codex**: Accedi con ChatGPT in **Settings -> Providers**, oppure installa la [Codex CLI](https://developers.openai.com/codex/cli) ed esegui `codex login`.
- **Claude Code**: Installa [Claude Code](https://claude.com/product/claude-code) ed esegui `claude auth login`.
- **Cursor**: Accedi da **Settings -> Providers -> Cursor**, oppure imposta `CURSOR_API_KEY`.
- **OpenCode**: Installa [OpenCode](https://opencode.ai) ed esegui `opencode auth login`.
- **Grok Build**: Installa la [Grok Build CLI](https://x.ai/cli) ed esegui `grok login`.
- **Antigravity, Pi, Kiro, Muse Code, fx e ACP Registry**: Configura da **Settings -> Providers** (vedi [configurazione provider](../user/install.md#providers)).

### Opzione 2: Esecuzione dal codice sorgente

**Prerequisiti**: Node.js `24.13.1` o superiore, `pnpm` (`pnpm@12.14.0` tramite Corepack), Go `1.26+` (per build desktop Wails v3), Git e almeno una CLI di coding agent.

```bash
# 1. Installa le dipendenze del monorepo
pnpm install

# 2. Avvia web + server Node in modalità sviluppo
pnpm run dev

# 3. Oppure avvia l'app desktop nativa Go + Wails v3 in modalità sviluppo
pnpm run dev:desktop

# 4. Oppure esegui Wails in modalità standalone pure-Go (senza Node)
node scripts/build-wails-desktop.mjs --dev --standalone
```

Altri comandi di build e test:

```bash
# Compila il bundle desktop Wails nativo per il sistema host (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Esegui i test Go di control plane e desktop con race detector
pnpm run test:desktop:wails

# Verifica i controlli di identità del brand Botvis
node scripts/check-branding.ts
```

I dati locali risiedono per impostazione predefinita in `~/.botvis` (`BOTVIS_HOME`, con alias retrocompatibili `UPCOMPUTER_*` e `T3CODE_*`). Consulta [docs/operations/development.md](../operations/development.md) e [docs/WAILS_DESKTOP_ARCHITECTURE.md](../WAILS_DESKTOP_ARCHITECTURE.md).

## Attribuzione e ringraziamenti

Botvis è sviluppato sulle fondamenta open source di **[T3 Code](https://github.com/pingdotgg/t3code)** (di [T3 Tools Inc.](https://github.com/pingdotgg)) e **[Up.computer](https://github.com/krl-gr/upcomputer)** (di [Kirill Gurianov](https://github.com/krl-gr)).

Siamo profondamente grati agli autori di **T3 Code** e ai maintainer e contributori di **Up.computer** per aver progettato e rilasciato in open source il motore di orchestrazione Effect basato su eventi, il layer di adattamento multi-provider, i checkpoint su git ref nascoste e l'architettura estensibile a plugin su cui si poggia Botvis.

Per scelta architetturale, gli scope interni dei pacchetti (`@t3tools/*`), le variabili di compatibilità (`T3CODE_*`) e i protocolli di base restano compatibili con l'upstream, mentre il branding rivolto agli utenti, il runtime nativo Go + Wails v3 e il control plane multi-progetto (`packages/botvis-*`, `apps/desktop-wails`) sono sviluppati e mantenuti in modo indipendente da Botvis. Vedi [docs/branding.md](../branding.md).

## Licenza e avviso sui marchi

Botvis è rilasciato sotto **licenza MIT**, in coerenza con T3 Code e Up.computer. Consulta [LICENSE](../../LICENSE) (che preserva gli avvisi di copyright di **T3 Tools Inc.** e **Kirill Gurianov**, insieme a **yaakua / Botvis Contributors**) e [third-party-licenses/](../../third-party-licenses/).

La licenza MIT copre esclusivamente il codice sorgente e non concede diritti di marchio su nomi, loghi o identità visive di T3 Code, Up.computer o Botvis. Botvis è un progetto indipendente e non è affiliato né approvato da T3 Tools Inc. o Up.computer.

## Contributi e feedback

Contributi, segnalazioni di bug e discussioni architetturali sono benvenuti:

- Issue e richieste di funzionalità: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Guida ai contributi: [CONTRIBUTING.md](../../CONTRIBUTING.md)
- Politica di sicurezza: [SECURITY.md](../../SECURITY.md)
