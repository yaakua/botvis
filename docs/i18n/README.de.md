<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Eine Local-First-, Bot-First-Multi-Agent-Projektsteuerebene und native Desktop-App für Coding-Agents.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Neuestes Release" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT-Lizenz" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="Multi-Agent-Unterstützung" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.fr.md">Français</a> ·
    <strong>Deutsch</strong> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.pt-BR.md">Português</a> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">Website</a> ·
    <a href="https://github.com/yaakua/botvis/releases">Releases</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">Anforderungen &amp; Architektur</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Wails Desktop</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">Relay &amp; Mobile-Protokoll</a> ·
    <a href="../README.md">Dokumentation</a>
  </p>
</div>

---

Botvis ist eine quelloffene, Local-First-Steuerebene (Control Plane) und native Desktop-Anwendung für den gleichzeitigen Betrieb von Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx und ACP-Agenten über Dutzende oder Hunderte von Repositories hinweg.

Aufbauend auf den Open-Source-Grundlagen von [T3 Code](https://github.com/pingdotgg/t3code) und [Up.computer](https://github.com/krl-gr/upcomputer) denkt Botvis die Arbeit mit Coding-Agents im großen Maßstab neu: Statt isolierte Threads Repository für Repository zu verwalten, starten Sie mit **lernfähigen, projektunabhängigen Bots**, die Ihr gesamtes Portfolio verstehen, ein mehrschichtiges Gedächtnis sowie einen Wissens-Ontologie-Graphen pflegen, bei Bedarf dynamische Sub-Executors spawnen, Sitzungen sauber zwischen Anbietern übergeben und Sicherheitsfreigaben lokal durchsetzen.

## Kern-Designphilosophie: Wie sich Botvis von T3 Code unterscheidet

Klassische KI-Coding-GUIs (einschließlich Upstream T3 Code) arbeiten **Projekt-zuerst und Thread-zuerst**: Sie wählen ein einzelnes Repository, öffnen einen an genau einen Provider gebundenen Thread und verfolgen Aufgaben Fenster für Fenster. Sobald Sie jedoch Dutzende heterogene Web-, Mobile-, Desktop-, Service- und Infra-Repositories betreuen, bricht dieses Modell zusammen.

Botvis dreht den Einstieg auf **Bot-First-Orchestrierung über das gesamte Portfolio**, während strikte Ausführungsgrenzen pro Projekt erhalten bleiben:

```text
Benutzer ──▶ Bot (Instruktionen + Skills + 5-Schichten-Gedächtnis + Wissens-Ontologie + Projektbereich)
               │
               ├──▶ Direkter projektfreier Chat (Architektur, Triage, übergreifende Planung)
               ├──▶ Gezielte @Project-Ausführung (Worktree-Lease + Projektgedächtnis + Berechtigungslimit)
               └──▶ Portfolio-Fan-out (dynamisches Spawnen von Runs / Sub-Agents über passende Repos)
```

### Zentrale Architektur-Unterschiede

| Dimension                           | Upstream T3 Code                                                                    | Botvis                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Primäres Paradigma**              | Projekt-zuerst &amp; Thread-zuerst: Repo wählen, anbietergebundenen Thread starten. | **Bot-First Control Plane**: Einstieg im Bot Hub. Bots existieren unabhängig von einzelnen Repos, unterstützen `@Bot` / `@Project`-Routing, freien Chat sowie Portfolio-Fan-out und erzeugen temporäre Executors ohne starres Rollenkorsett.                                                                                                                                                                                                |
| **Desktop-Laufzeit**                | Electron + gebündeltes Chromium (~200-350 MB Paket, Multiprozess-RAM).              | **Natives Go + Wails v3** (`apps/desktop-wails`) mit OS-WebView (`WKWebView`, `WebView2`, `WebKitGTK`) + eingebetteter Pure-Go Control Plane + SQLite WAL. Unterstützt `--standalone` Pure-Go-Modus, Node-Föderation und Headless `botvis-server`.                                                                                                                                                                                          |
| **Projekterkennung &amp; Register** | Manuelles Hinzufügen von Workspaces.                                                | **3-stufiger Verzeichnis-Scanner** (`packages/botvis-discovery`) mit Konfidenz-/Evidenz-Bewertung, Import aus IDE/CLI (VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca), Health-Probes und strikter Trennung von `derivedTags` und benutzereigenen `userTags`/Aliasen/Logos.                                                                                                                                            |
| **Gedächtnis &amp; Ontologie**      | Thread- oder Bot-bezogener Prompt-Kontext.                                          | **5-Schichten-Speichermodell** (`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`) mit gesteuerten Evolutionsvorschlägen (stille Alltagserfassung; Bestätigung bei Konflikten, Vergessen &amp; Promotion) + **Wissens-Ontologie-Graph** (`product_line`, `project`, `environment`, `conversation`, `decision`, `bot`, `concept` mit `depends_on`, `deploys_to`, `consumes_api`, `shares_infra`, `decided_in`, `supersedes`). |
| **Provider-Übergabe &amp; Konten**  | Sitzung ist an einen Provider gebunden.                                             | Entkoppelte `conversationId` mit strukturierten **Context Bundles**, Git-Worktree-Leases, lokaler Kontoerkennung, Echtzeit-Kontingentansicht und automatischem Account-Failover (`AccountAutoSwitchService`).                                                                                                                                                                                                                               |
| **Geheimnisse &amp; Governance**    | Provider-Zugangsdaten &amp; Turn-Berechtigungen.                                    | **Verschlüsselter lokaler Secret Vault** (`AES-256-GCM` + `scrypt`, `0600`) mit Bot/Skill-ACLs, ephemerer Injektion zur Laufzeit, automatischer Ausgabeschwärzung, Freigabe-Gates für Risikoaktionen und unveränderlichem Audit-Log.                                                                                                                                                                                                        |
| **Single Source of Truth**          | Thread- und Task-Listen pro Workspace.                                              | SQLite WAL + Append-only Event-Stream projiziert konsistent in Bot Hub, Global Inbox (Needs-Action-Priorität, unabhängige Lesebestätigungen, idempotente Batch-Ops), Attention Drawer, Cron-Zeitpläne, Portfolio, Ontologie, Vault und Approvals.                                                                                                                                                                                           |
| **Remote &amp; Mobile Entkopplung** | Kopplung an Upstream-Relay.                                                         | **Relay &amp; Mobile Protocol v1** ohne eingehende Ports (`apps/desktop-wails/internal/{auth,relay,gateway}`): rotierende 12h-HMAC-Bootstrap-Tokens, Einmal-Pairing-Codes (`XXXX-XXXX-XXXX-XXXX`) und SHA-256-begrenzte Device-Bearer-Tokens (`bv_dev_*`).                                                                                                                                                                                  |

## Hauptfunktionen

- **Bot-First Hub &amp; Dynamischer Dispatch**: Startet mit genau einem editier- und löschbaren Standard-Bot (`Botvis`) statt einer erzwungenen Rollenhierarchie. Jeder Bot besitzt eigene Instruktionen, Skills, Projekt-Scopes (`all`, `filter`, `explicit`) sowie dedizierte Cron-Zeitpläne, die automatisch aktuelle Erinnerungen und Skills erben.
- **5-Schichten-Gedächtnis &amp; Ontologie-Graph**: Klare Isolation über `Global Shared`, `Bot`, `Project Shared`, `Conversation` und `Task`. Botvis analysiert zudem Repositories und Deployment-Konfigurationen (Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI) zu einem visuellen Ontologie-Graphen.
- **Automatische Projekterkennung &amp; Portfolio-Gesundheit**: Scannt Stammverzeichnisse bis zu 3 Ebenen tief, erkennt Frameworks, Git-Metadaten und Logos und importiert aus VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo und Orca, ohne Benutzertags zu überschreiben.
- **Cross-Provider Handoff &amp; Multi-Account Scheduling**: Übergeben Sie laufende Konversationen samt versioniertem `HandoffContext` (Ziele, Entscheidungen, Basis-Commit, Diff-/Test-Artefakte, geschwärzte Secrets) zwischen Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, Pi, Kiro, Muse Code, fx und ACP.
- **Verschlüsselter Secret Vault &amp; Audit-Trail**: Speichert API-Keys, Tokens, Passwörter und SSH-Schlüssel lokal im AES-256-GCM-Vault. Hochrisikoaktionen (`modify_code`, `git_push`, `deploy`, `delete_resource`, `outbound_message`, `policy_change`) durchlaufen Richtlinienprüfungen und werden unveränderlich protokolliert.
- **Natives Go + Wails v3 Desktop**: Schneller Kaltstart und geringer RAM-Verbrauch ohne gebündeltes Chromium; privilegierte lokale IPC-Aufrufe sind durch ein 256-Bit-Nonce pro Prozess (`X-Botvis-Bridge-Nonce`) abgesichert.

## Systemarchitektur

```text
+-----------------------------------------------------------------------------+
|  Nativer Desktop (Wails v3 + OS WebView) |  Browser / Remote / Mobile UI    |
|  apps/desktop-wails (Go)                 |  apps/web (React 19 + TanStack)  |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  Control Plane &amp; Extension Runtime                                          |
|  - Pure-Go Control Plane (apps/desktop-wails/internal/*):                   |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Node Effect Server (apps/server + packages/botvis-server):               |
|    orchestration-v2, Event Sink, CheckpointStore, MCP-Toolkits, SQLite WAL  |
|  - Botvis Domain-Engines (packages/botvis-{contracts,discovery,             |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | Provider-Adapter + Worktree-Leases
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  Lokaler Zustand (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts    |
+-----------------------------------------------------------------------------+
```

## Repository-Struktur

- `apps/desktop-wails`: Native Go + Wails v3 Desktop-App (`dev.botvis.desktop`), Pure-Go Control Plane, Headless `botvis-server` und Relay &amp; Mobile Protocol v1.
- `apps/web`: React 19 + TanStack Router + Tailwind CSS 4 Benutzeroberfläche.
- `apps/server`: Node.js Effect Server für Event-Sourcing-Orchestrierung, Provider-Treiber, Git-Checkpointing und MCP-Toolkits.
- `packages/botvis-contracts`: Effect-Schemas und Domänentypen für Projekte, Bots, 5-Schichten-Gedächtnis, Ontologie, Tasks, Handoffs, Konten, Freigaben, Secret Vault und Backups.
- `packages/botvis-discovery`: 3-Ebenen-Scanner, Health-Probes, Ontologie-Erkennung und `@Bot` / `@Project`-Intent-Router.
- `packages/botvis-execution`: Projektions-DB, Orchestrator, Context-Assembler, Handoff-Service, Account-Broker, Worktree-Leases, Ontologie-Store, Governance, Scheduler, AES-256-GCM Secret Vault und Backup/Migrations-Engine.
- `packages/botvis-server`: `BOTVIS_SERVER_FEATURE` für `botvis.core`-Migrationen, HTTP/RPC-Endpunkte, Onboarding und Bot-Chat-Bridge.
- `packages/botvis-web`: `BOTVIS_WEB_FEATURE` mit Bot Hub, Portfolio, Global Inbox, Schedules, Accounts, Approvals, Knowledge Ontology Graph und Secret Vault.
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime`: Gemeinsame Schemas, Provider-Adapter, Hintergrundaufgaben, Browser-Automatisierung und Client-Runtime.
- `docs`: Anforderungs- und Architekturpläne, Wails-Architektur, Relay &amp; Mobile-Spezifikation, Branding-Regeln, Benutzerhandbücher und Betriebshandbücher.

## Erste Schritte

### Option 1: Vorgefertigte Desktop-Releases

Laden Sie native Builds von [GitHub Releases](https://github.com/yaakua/botvis/releases) oder [botvis.dev](https://botvis.dev) herunter (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Konfigurieren Sie Ihre Coding-Agents unter **Settings -> Providers**:

- **Codex**: In **Settings -> Providers** mit ChatGPT anmelden oder die [Codex CLI](https://developers.openai.com/codex/cli) installieren und `codex login` ausführen.
- **Claude Code**: [Claude Code](https://claude.com/product/claude-code) installieren und `claude auth login` ausführen.
- **Cursor**: Über **Settings -> Providers -> Cursor** anmelden oder `CURSOR_API_KEY` setzen.
- **OpenCode**: [OpenCode](https://opencode.ai) installieren und `opencode auth login` ausführen.
- **Grok Build**: [Grok Build CLI](https://x.ai/cli) installieren und `grok login` ausführen.
- **Antigravity, Pi, Kiro, Muse Code, fx und ACP Registry**: Direkt in **Settings -> Providers** einrichten (siehe [Provider-Einrichtung](../user/install.md#providers)).

### Option 2: Aus dem Quellcode starten

**Voraussetzungen**: Node.js `24.13.1` oder neuer, `pnpm` (`pnpm@12.14.0` via Corepack), Go `1.26+` (für native Wails-v3-Builds), Git und mindestens eine Coding-Agent-CLI.

```bash
# 1. Workspace-Abhängigkeiten installieren
pnpm install

# 2. Web + Node-Server im Entwicklungsmodus starten
pnpm run dev

# 3. Oder native Go + Wails v3 Desktop-App im Dev-Modus starten
pnpm run dev:desktop

# 4. Oder Wails-App im Standalone-Pure-Go-Modus starten (ohne Node-Upstream)
node scripts/build-wails-desktop.mjs --dev --standalone
```

Weitere Build- und Testbefehle:

```bash
# Natives Wails-Desktop-Bundle für das Host-System bauen (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Go Control-Plane- und Desktop-Tests mit Race-Detector ausführen
pnpm run test:desktop:wails

# Botvis-Branding-Prüfung ausführen
node scripts/check-branding.ts
```

Lokale Zustandsdaten liegen standardmäßig unter `~/.botvis` (`BOTVIS_HOME`, abwärtskompatibel mit `UPCOMPUTER_*` und `T3CODE_*`). Weitere Hinweise finden Sie in [docs/operations/development.md](../operations/development.md) und [docs/WAILS_DESKTOP_ARCHITECTURE.md](../WAILS_DESKTOP_ARCHITECTURE.md).

## Upstream-Quellenangabe &amp; Danksagung

Botvis basiert auf dem Open-Source-Fundament von **[T3 Code](https://github.com/pingdotgg/t3code)** (von [T3 Tools Inc.](https://github.com/pingdotgg)) und **[Up.computer](https://github.com/krl-gr/upcomputer)** (von [Kirill Gurianov](https://github.com/krl-gr)).

Wir danken den Autoren von **T3 Code** sowie den Betreuern und Mitwirkenden von **Up.computer** herzlich dafür, dass sie die Event-Sourced-Effect-Orchestrierung, die Multi-Provider-Adapterschicht, das Git-Checkpointing über versteckte Refs und das erweiterbare Plugin-System als Open Source bereitgestellt haben.

Um die Kompatibilität zum Upstream zu wahren, bleiben interne Paketnamen (`@t3tools/*`), Kompatibilitätsvariablen (`T3CODE_*`) und zentrale Protokollkennungen unverändert, während das gesamte sichtbare Branding, die native Go + Wails v3 Laufzeit und die Botvis-Kontrollebene (`packages/botvis-*`, `apps/desktop-wails`) eigenständig von Botvis gepflegt werden. Siehe [docs/branding.md](../branding.md).

## Lizenz &amp; Markenhinweis

Botvis steht unter der **MIT-Lizenz**, konsistent zu T3 Code und Up.computer. Siehe [LICENSE](../../LICENSE) (unter Beibehaltung der Copyright-Vermerke von **T3 Tools Inc.** und **Kirill Gurianov** sowie ergänzt um **yaakua / Botvis Contributors**) und [third-party-licenses/](../../third-party-licenses/).

Die MIT-Lizenz gilt ausschließlich für den Quellcode und überträgt keine Markenrechte an den Namen, Logos oder visuellen Identitäten von T3 Code, Up.computer oder Botvis. Botvis ist ein unabhängiges Projekt und steht in keiner geschäftlichen Verbindung zu T3 Tools Inc. oder Up.computer.

## Mitwirken &amp; Feedback

Beiträge, Fehlermeldungen und Architektur-Diskussionen sind herzlich willkommen:

- Issues &amp; Feature-Requests: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Leitfaden für Beiträge: [CONTRIBUTING.md](../../CONTRIBUTING.md)
- Sicherheitsrichtlinie: [SECURITY.md](../../SECURITY.md)
