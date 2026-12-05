<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Un plan de contrôle multi-agents local-first et orienté Bot, doté d'une application desktop native pour les agents de code.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Dernière version" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Licence MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop : Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="Support multi-agents" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <strong>Français</strong> ·
    <a href="./README.de.md">Deutsch</a> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.pt-BR.md">Português</a> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">Site web</a> ·
    <a href="https://github.com/yaakua/botvis/releases">Téléchargements</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">Spécifications &amp; Architecture</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Architecture Wails</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">Protocole Relay &amp; Mobile</a> ·
    <a href="../README.md">Documentation</a>
  </p>
</div>

---

Botvis est un plan de contrôle open source, local-first et une application desktop native conçue pour orchestrer Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx et les agents ACP sur des dizaines ou des centaines de dépôts.

Développé sur les fondations open source de [T3 Code](https://github.com/pingdotgg/t3code) et [Up.computer](https://github.com/krl-gr/upcomputer), Botvis repense le pilotage d'agents à grande échelle : au lieu de gérer des fils isolés dépôt par dépôt, vous démarrez depuis des **Bots évolutifs et indépendants d'un projet unique** qui comprennent votre portefeuille, enrichissent une mémoire en couches et un graphe d'ontologie de connaissances, génèrent dynamiquement des sous-exécuteurs à la demande, transfèrent le contexte d'un fournisseur à l'autre et appliquent des validations de sécurité localement.

## Philosophie de conception : en quoi Botvis diffère de T3 Code

Les interfaces classiques pour agents de code (y compris T3 Code en amont) sont **centrées sur le projet et le fil de discussion** : vous choisissez un dépôt, ouvrez un fil lié à un seul fournisseur et suivez les tâches fenêtre par fenêtre. Ce modèle s'effondre dès que vous maintenez des dizaines de sites web, applications mobiles, logiciels desktop, API et dépôts d'infrastructure.

Botvis inverse le point d'entrée vers une **orchestration orientée Bot à l'échelle du portefeuille**, tout en préservant des frontières d'exécution strictes par projet :

```text
Utilisateur ──▶ Bot (Instructions + Compétences + Mémoire 5 couches + Ontologie + Périmètre)
                  │
                  ├──▶ Discussion libre sans projet (architecture, triage, planification globale)
                  ├──▶ Exécution ciblée @Project (bail de worktree + mémoire projet + plafond d'accès)
                  └──▶ Fan-out sur portefeuille (dispatch dynamique de Runs / Sub-agents par dépôt)
```

### Comparatif architectural

| Dimension                                       | T3 Code (amont)                                                                | Botvis                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Paradigme principal**                         | Orienté projet et fil : ouvrir un dépôt, démarrer un fil lié à un fournisseur. | **Plan de contrôle orienté Bot** : démarrez dans le Bot Hub. Les Bots existent indépendamment d'un dépôt, prennent en charge `@Bot` / `@Project`, les discussions libres et le fan-out multi-projets, et créent des exécuteurs temporaires sans organigramme rigide imposé.                                                                                                                                                                                                                       |
| **Runtime Desktop**                             | Electron + Chromium embarqué (~200-350 Mo, empreinte mémoire multi-processus). | **Go natif + Wails v3** (`apps/desktop-wails`) utilisant la WebView du système (`WKWebView`, `WebView2`, `WebKitGTK`) + plan de contrôle pur Go embarqué + SQLite WAL. Modes `--standalone` pur Go, fédération Node complète et serveur headless `botvis-server`.                                                                                                                                                                                                                                 |
| **Découverte multi-projets**                    | Ajout manuel de chaque espace de travail.                                      | **Scanner borné sur 3 niveaux** (`packages/botvis-discovery`) avec score de confiance par preuves, import depuis IDE/CLI externes (VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca), sondes de santé et séparation stricte entre `derivedTags` automatiques et `userTags`/alias/logos utilisateur.                                                                                                                                                                            |
| **Mémoire &amp; Ontologie**                     | Contexte limité au fil ou au bot.                                              | **Modèle de mémoire à 5 couches** (`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`) avec propositions d'évolution gouvernées (capture silencieuse des faits courants ; confirmation sur conflits, oubli et promotion inter-projets) + **Graphe d'ontologie** auto-découvert (`product_line`, `project`, `environment`, `conversation`, `decision`, `bot`, `concept` et relations typées `depends_on`, `deploys_to`, `consumes_api`, `shares_infra`, `decided_in`, `supersedes`). |
| **Continuité multi-fournisseurs &amp; Comptes** | Session liée à un fournisseur unique.                                          | `conversationId` utilisateur découplé des sessions natives grâce aux **Context Bundles** structurés, baux de worktree git, découverte locale des comptes, suivi des quotas en temps réel et bascule automatique (`AccountAutoSwitchService`).                                                                                                                                                                                                                                                     |
| **Secrets &amp; Gouvernance**                   | Identifiants fournisseur et modes d'autorisation par tour.                     | **Coffre-fort local chiffré** (`AES-256-GCM` + `scrypt`, fichier `0600`) avec ACL par Bot et Compétence, injection éphémère à l'exécution, masquage automatique des sorties, portes d'approbation sur actions risquées et journaux d'audit immuables.                                                                                                                                                                                                                                             |
| **Source unique, projections multiples**        | Liste de fils et tâches par workspace.                                         | SQLite WAL + flux d'événements append-only projetés simultanément vers le Bot Hub, la boîte de réception globale Inbox (priorité Needs-Action, accusés de lecture indépendants, actions par lot idempotentes), le tiroir Attention, les planifications Cron, le Portefeuille, l'Ontologie, le Vault et les Approbations.                                                                                                                                                                          |
| **Découplage distant &amp; mobile**             | Couplage au relais amont.                                                      | **Protocole Relay &amp; Mobile v1** sans port entrant (`apps/desktop-wails/internal/{auth,relay,gateway}`) : jetons HMAC rotatifs 12h pour le shell local, codes d'appairage à usage unique (`XXXX-XXXX-XXXX-XXXX`) et jetons Bearer scopés SHA-256 (`bv_dev_*`).                                                                                                                                                                                                                                 |

## Fonctionnalités principales

- **Bot Hub &amp; Dispatch dynamique d'exécuteurs** : Démarrez avec un seul Bot personnel modifiable et supprimable (`Botvis`) au lieu d'une hiérarchie imposée, ou créez vos Bots spécialisés à la demande. Chaque Bot dispose d'instructions, de compétences, d'un périmètre de projets (`all`, `filter`, `explicit`) et de tâches Cron dédiées héritant dynamiquement de sa mémoire et de ses compétences à jour.
- **Mémoire à 5 couches &amp; Graphe d'ontologie** : Isole la mémoire sur 5 niveaux (`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`) tout en indexant vos dépôts et configurations de déploiement (Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI) dans un graphe visuel reliant projets, environnements, décisions et conversations.
- **Découverte automatique &amp; Santé du portefeuille** : Scannez vos répertoires racines jusqu'à 3 niveaux de profondeur avec règles d'exclusion, score de confiance, détection de logos/frameworks et file de validation. Importez depuis VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo et Orca sans jamais écraser vos tags ou icônes personnalisés.
- **Transfert inter-fournisseurs &amp; Courtage de quotas** : Conservez une conversation utilisateur continue tout en transférant l'exécution entre Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, Pi, Kiro, Muse Code, fx et ACP via des paquets `HandoffContext` versionnés (objectifs, décisions, commit de base, artefacts de diff/tests et secrets masqués).
- **Coffre-fort chiffré, Approbations &amp; Audit** : Protégez vos clés API, jetons et clés SSH dans un coffre AES-256-GCM local avec contrôle d'accès par Bot et Compétence. Les actions sensibles (`modify_code`, `git_push`, `deploy`, `delete_resource`, `outbound_message`, `policy_change`) passent par des politiques d'approbation et une piste d'audit immuable.
- **Application native Go + Wails v3** : Démarrage rapide et faible consommation mémoire sans Chromium embarqué. Les appels IPC privilégiés sont protégés par un nonce aléatoire 256 bits par processus (`X-Botvis-Bridge-Nonce`).

## Architecture système

```text
+-----------------------------------------------------------------------------+
|  Desktop natif (Wails v3 + WebView OS)  |  Navigateur / Distant / Mobile    |
|  apps/desktop-wails (Go)                |  apps/web (React 19 + TanStack)   |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  Plan de contrôle &amp; Runtime d'extensions                                    |
|  - Plan de contrôle pur Go (apps/desktop-wails/internal/*) :                |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Serveur Node Effect (apps/server + packages/botvis-server) :             |
|    orchestration-v2, Event Sink, CheckpointStore, outils MCP, SQLite WAL    |
|  - Moteurs de domaine Botvis (packages/botvis-{contracts,discovery,         |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | Adaptateurs fournisseurs + Baux Worktree
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  État local (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts, Backups|
+-----------------------------------------------------------------------------+
```

## Structure du dépôt

- `apps/desktop-wails` : Application desktop native Go + Wails v3 (`dev.botvis.desktop`), plan de contrôle pur Go, serveur headless `botvis-server` et implémentation du protocole Relay &amp; Mobile v1.
- `apps/web` : Interface web et desktop en React 19 + TanStack Router + Tailwind CSS 4.
- `apps/server` : Serveur Node.js Effect assurant l'orchestration par événements, les pilotes multi-fournisseurs, les points de contrôle git et les serveurs MCP.
- `packages/botvis-contracts` : Schémas Effect et types métier pour projets, bots, mémoire 5 couches, ontologie, tâches, transferts, comptes, approbations, coffre-fort et sauvegardes.
- `packages/botvis-discovery` : Scanner de projets sur 3 niveaux, sondes de santé, découverte d'ontologie et routeur `@Bot` / `@Project`.
- `packages/botvis-execution` : Base de projections SQLite, orchestrateur, assembleur de contexte, service de handoff, courtier de comptes, baux worktree, registre d'ontologie, gouvernance, planificateur, coffre-fort AES-256-GCM et moteur de sauvegarde/migration.
- `packages/botvis-server` : `BOTVIS_SERVER_FEATURE` enregistrant les migrations `botvis.core`, routes HTTP/RPC, onboarding et pont de discussion Bot.
- `packages/botvis-web` : `BOTVIS_WEB_FEATURE` fournissant les vues Bot Hub, Portfolio, Global Inbox, Schedules, Accounts, Approvals, Knowledge Ontology Graph et Secret Vault.
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime` : Contrats partagés, adaptateurs fournisseurs, tâches en arrière-plan, automatisation navigateur et runtime client.
- `docs` : Spécifications, architecture Wails, protocole Relay &amp; Mobile, charte de marque, guides utilisateur et manuels d'exploitation.

## Démarrage rapide

### Option 1 : Versions compilées

Téléchargez les binaires natifs depuis [GitHub Releases](https://github.com/yaakua/botvis/releases) ou [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Configurez vos agents dans **Settings -> Providers** :

- **Codex** : Connectez-vous avec ChatGPT dans **Settings -> Providers**, ou installez [Codex CLI](https://developers.openai.com/codex/cli) et exécutez `codex login`.
- **Claude Code** : Installez [Claude Code](https://claude.com/product/claude-code) et exécutez `claude auth login`.
- **Cursor** : Connectez-vous via **Settings -> Providers -> Cursor**, ou définissez `CURSOR_API_KEY`.
- **OpenCode** : Installez [OpenCode](https://opencode.ai) et exécutez `opencode auth login`.
- **Grok Build** : Installez [Grok Build CLI](https://x.ai/cli) et exécutez `grok login`.
- **Antigravity, Pi, Kiro, Muse Code, fx et ACP Registry** : Configuration directe dans **Settings -> Providers** (voir [configuration des fournisseurs](../user/install.md#providers)).

### Option 2 : Exécution depuis les sources

**Prérequis** : Node.js `24.13.1` ou ultérieur, `pnpm` (`pnpm@12.14.0` via Corepack), Go `1.26+` (pour le build desktop Wails v3), Git et au moins un CLI d'agent de code.

```bash
# 1. Installer les dépendances du monorepo
pnpm install

# 2. Démarrer l'interface web et le serveur Node en mode dev
pnpm run dev

# 3. Ou lancer l'application desktop native Go + Wails v3 en mode dev
pnpm run dev:desktop

# 4. Ou exécuter l'application Wails en mode pur Go autonome (sans Node)
node scripts/build-wails-desktop.mjs --dev --standalone
```

Commandes complémentaires de build et de test :

```bash
# Construire le bundle desktop Wails natif pour l'OS hôte (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Exécuter les tests Go du plan de contrôle et du desktop avec détecteur de race
pnpm run test:desktop:wails

# Vérifier l'intégrité de l'identité Botvis
node scripts/check-branding.ts
```

Les données locales sont enregistrées par défaut dans `~/.botvis` (`BOTVIS_HOME`, avec prise en charge rétrocompatible de `UPCOMPUTER_*` et `T3CODE_*`). Consultez [docs/operations/development.md](../operations/development.md) et [docs/WAILS_DESKTOP_ARCHITECTURE.md](../WAILS_DESKTOP_ARCHITECTURE.md).

## Attribution &amp; Remerciements

Botvis est développé à partir des bases open source **[T3 Code](https://github.com/pingdotgg/t3code)** (par [T3 Tools Inc.](https://github.com/pingdotgg)) et **[Up.computer](https://github.com/krl-gr/upcomputer)** (par [Kirill Gurianov](https://github.com/krl-gr)).

Nous remercions chaleureusement les auteurs de **T3 Code** ainsi que les mainteneurs et contributeurs d'**Up.computer** pour avoir conçu et publié en open source le moteur d'orchestration Effect orienté événements, la couche d'adaptation multi-fournisseurs, les points de contrôle git cachés et le système de plugins extensibles sur lesquels repose Botvis.

Par choix d'ingénierie, les portées de paquets internes (`@t3tools/*`), les variables de compatibilité (`T3CODE_*`) et les protocoles de base restent alignés avec l'amont, tandis que l'identité utilisateur, le runtime natif Go + Wails v3 et le plan de contrôle multi-projets Botvis (`packages/botvis-*`, `apps/desktop-wails`) sont développés et maintenus de manière indépendante. Voir [docs/branding.md](../branding.md).

## Licence &amp; Marque

Botvis est distribué sous **licence MIT**, conformément à T3 Code et Up.computer. Voir [LICENSE](../../LICENSE) (préservant les mentions de copyright de **T3 Tools Inc.** et **Kirill Gurianov**, complétées par **yaakua / Botvis Contributors**) ainsi que [third-party-licenses/](../../third-party-licenses/).

La licence MIT porte uniquement sur le code source et n'accorde aucun droit sur les noms, logos ou identités visuelles T3 Code, Up.computer ou Botvis. Botvis est un projet indépendant et n'est ni affilié à ni approuvé par T3 Tools Inc. ou Up.computer.

## Contribuer &amp; Retours

Les contributions, signalements de bugs et discussions d'architecture sont les bienvenus :

- Tickets et suggestions : [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Guide de contribution : [CONTRIBUTING.md](../../CONTRIBUTING.md)
- Politique de sécurité : [SECURITY.md](../../SECURITY.md)
