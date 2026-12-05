<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Un plano de control multi-agente local-first y centrado en Bots con aplicación de escritorio nativa para agentes de código.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Última versión" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Licencia MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Escritorio: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="Soporte multi-agente" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.de.md">Deutsch</a> ·
    <strong>Español</strong> ·
    <a href="./README.pt-BR.md">Português</a> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">Sitio web</a> ·
    <a href="https://github.com/yaakua/botvis/releases">Versiones</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">Requisitos y Arquitectura</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Escritorio Wails</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">Protocolo Relay y Móvil</a> ·
    <a href="../README.md">Documentación</a>
  </p>
</div>

---

Botvis es un plano de control de código abierto, local-first, y una aplicación de escritorio nativa para ejecutar Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx y agentes ACP en decenas o cientos de repositorios.

Desarrollado sobre la base de código abierto de [T3 Code](https://github.com/pingdotgg/t3code) y [Up.computer](https://github.com/krl-gr/upcomputer), Botvis replantea el trabajo con múltiples agentes de programación a escala: en lugar de gestionar hilos aislados repositorio por repositorio, comienzas con **Bots evolutivos e independientes de un solo repositorio** que comprenden todo tu portafolio, mantienen memoria en capas y un grafo de ontología de conocimiento, crean sub-ejecutores dinámicos bajo demanda, transfieren conversaciones limpiamente entre proveedores y aplican aprobaciones de seguridad localmente.

## Filosofía de diseño central: en qué se diferencia Botvis de T3 Code

Las interfaces tradicionales para agentes de código (incluido T3 Code original) son **orientadas a proyecto y a hilo**: eliges un repositorio, abres un hilo vinculado a un único proveedor y sigues cada tarea ventana por ventana. Ese enfoque se rompe cuando mantienes decenas de sitios web, aplicaciones móviles, software de escritorio, APIs y repositorios de infraestructura.

Botvis invierte el punto de entrada hacia una **orquestación centrada en Bots para todo el portafolio**, manteniendo límites estrictos de ejecución por proyecto:

```text
Usuario ──▶ Bot (Instrucciones + Habilidades + Memoria de 5 capas + Ontología + Alcance)
              │
              ├──▶ Chat directo sin proyecto (arquitectura, triaje, planificación global)
              ├──▶ Ejecución dirigida @Project (concesión de worktree + memoria + permisos)
              └──▶ Fan-out de portafolio (lanza Runs / Sub-agents dinámicos por repositorio)
```

### Diferencias arquitectónicas clave

| Dimensión                                 | T3 Code (original)                                                               | Botvis                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Paradigma principal**                   | Centrado en proyecto e hilo: abrir un repo y comenzar un hilo por proveedor.     | **Plano de control centrado en Bots**: comienza en el Bot Hub. Los Bots existen con independencia de un repo concreto, admiten enrutamiento `@Bot` / `@Project`, chat libre y fan-out de portafolio, y generan ejecutores temporales sin jerarquías rígidas impuestas.                                                                                                                                                                                                                           |
| **Runtime de escritorio**                 | Electron + Chromium empaquetado (~200-350 MB, memoria multiproceso de Chromium). | **Go nativo + Wails v3** (`apps/desktop-wails`) usando el WebView del SO (`WKWebView`, `WebView2`, `WebKitGTK`) + plano de control en Go puro embebido + SQLite WAL. Modos `--standalone` en Go puro, federación Node completa y servidor headless `botvis-server`.                                                                                                                                                                                                                              |
| **Descubrimiento y registro**             | Registro manual de cada workspace.                                               | **Escáner acotado de 3 niveles** (`packages/botvis-discovery`) con puntuación de confianza por evidencia, importador desde IDE/CLI externos (VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca), sondas de salud y separación estricta entre `derivedTags` automáticos y `userTags`/alias/logos del usuario.                                                                                                                                                                   |
| **Memoria y Ontología**                   | Contexto por hilo o por bot.                                                     | **Modelo de memoria de 5 capas** (`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`) con propuestas gobernadas (captura silenciosa de hechos rutinarios; confirmación ante conflictos, olvido o promoción entre proyectos) + **Grafo de ontología de conocimiento** autodescubierto (`product_line`, `project`, `environment`, `conversation`, `decision`, `bot`, `concept` y relaciones `depends_on`, `deploys_to`, `consumes_api`, `shares_infra`, `decided_in`, `supersedes`). |
| **Continuidad multi-proveedor y cuentas** | Sesión atada a un único proveedor.                                               | `conversationId` visible desacoplado de las sesiones del proveedor mediante **Context Bundles** estructurados, concesiones de git worktree, detección local de cuentas, paneles de cuota en tiempo real y conmutación automática ante fallos (`AccountAutoSwitchService`).                                                                                                                                                                                                                       |
| **Secretos y gobernanza**                 | Credenciales de proveedor y modos de permiso por turno.                          | **Bóveda local cifrada (Secret Vault)** (`AES-256-GCM` + `scrypt`, almacenamiento `0600`) con ACL por Bot y Skill, resolución efímera en tiempo de ejecución, enmascaramiento automático en salidas, aprobaciones de alto riesgo y registro de auditoría inmutable.                                                                                                                                                                                                                              |
| **Fuente única, múltiples proyecciones**  | Listas de hilos y tareas por workspace.                                          | SQLite WAL + flujo de eventos append-only proyectado simultáneamente en Bot Hub, Bandeja global Inbox (prioridad Needs-Action, recibos de lectura independientes, lotes idempotentes), cajón Attention, cronogramas Cron, Portafolio, Ontología, Vault y Aprobaciones.                                                                                                                                                                                                                           |
| **Desacoplamiento remoto y móvil**        | Acoplado al relay original.                                                      | **Protocolo Relay y Móvil v1** sin puertos entrantes (`apps/desktop-wails/internal/{auth,relay,gateway}`) con tokens HMAC rotativos de 12 h para el escritorio, códigos de emparejamiento de un solo uso (`XXXX-XXXX-XXXX-XXXX`) y tokens Bearer SHA-256 con alcance limitado (`bv_dev_*`).                                                                                                                                                                                                      |

## Funcionalidades principales

- **Bot Hub y despacho dinámico de ejecutores**: Comienza con un único Bot personal editable y eliminable (`Botvis`) en lugar de una plantilla fija de roles, o crea Bots especializados bajo demanda. Cada Bot posee instrucciones, habilidades, alcance de proyectos (`all`, `filter`, `explicit`) y tareas programadas Cron que heredan dinámicamente su memoria y habilidades vigentes.
- **Memoria de 5 capas y grafo de ontología**: Aísla la memoria en `Global Shared`, `Bot`, `Project Shared`, `Conversation` y `Task`. Además analiza repositorios y configuraciones de despliegue (Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI) para construir un grafo visual que conecta proyectos, entornos, decisiones y conversaciones.
- **Descubrimiento automático y salud del portafolio**: Escanea directorios raíz hasta 3 niveles de profundidad con reglas de exclusión, evidencia de confianza, detección de frameworks/logos e importación desde VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo y Orca sin sobrescribir tus etiquetas ni iconos.
- **Traspaso entre proveedores y gestión de cuotas**: Mantén una misma conversación continua mientras transfieres la ejecución entre Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, Pi, Kiro, Muse Code, fx y ACP mediante paquetes `HandoffContext` versionados (objetivos, decisiones, commit base, artefactos de diff/test y secretos redactados).
- **Bóveda cifrada, aprobaciones y auditoría**: Almacena claves API, tokens, contraseñas y claves SSH localmente con AES-256-GCM y permisos granulares por Bot y Skill. Operaciones sensibles (`modify_code`, `git_push`, `deploy`, `delete_resource`, `outbound_message`, `policy_change`) pasan por políticas de aprobación y auditoría inmutable.
- **Escritorio nativo Go + Wails v3**: Arranque rápido y bajo consumo sin Chromium integrado. El IPC privilegiado usa inyección previa al `<head>` protegida por un nonce aleatorio de 256 bits por proceso (`X-Botvis-Bridge-Nonce`).

## Arquitectura del sistema

```text
+-----------------------------------------------------------------------------+
|  Escritorio nativo (Wails v3 + OS WebView) |  UI Web / Remota / Móvil       |
|  apps/desktop-wails (Go)                   |  apps/web (React 19 + TanStack)|
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  Plano de control y runtime de extensiones                                  |
|  - Plano de control Go puro (apps/desktop-wails/internal/*):                |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Servidor Node Effect (apps/server + packages/botvis-server):             |
|    orchestration-v2, Event Sink, CheckpointStore, MCP toolkits, SQLite WAL  |
|  - Motores de dominio Botvis (packages/botvis-{contracts,discovery,         |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | Adaptadores de proveedor + Worktrees
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  Estado local (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts       |
+-----------------------------------------------------------------------------+
```

## Estructura del repositorio

- `apps/desktop-wails`: Aplicación de escritorio nativa en Go + Wails v3 (`dev.botvis.desktop`), plano de control Go puro, servidor headless `botvis-server` e implementación de Relay &amp; Mobile Protocol v1.
- `apps/web`: Interfaz web y de escritorio con React 19 + TanStack Router + Tailwind CSS 4.
- `apps/server`: Servidor Node.js Effect con orquestación por eventos, controladores multi-proveedor, checkpoints git y toolkits MCP.
- `packages/botvis-contracts`: Esquemas Effect y tipos de dominio para proyectos, bots, memoria en 5 capas, ontología, tareas, handoffs, cuentas, aprobaciones, bóveda de secretos y copias de seguridad.
- `packages/botvis-discovery`: Escáner de proyectos de 3 niveles, sondas de salud, descubrimiento de ontología y enrutador `@Bot` / `@Project`.
- `packages/botvis-execution`: Base de proyecciones SQLite, orquestador, ensamblador de contexto, servicio de handoff, gestor de cuentas, concesiones de worktree, almacén de ontología, gobernanza, planificador, bóveda AES-256-GCM y motor de respaldo/migración.
- `packages/botvis-server`: `BOTVIS_SERVER_FEATURE` con migraciones `botvis.core`, rutas HTTP/RPC, onboarding y puente de chat para Bots.
- `packages/botvis-web`: `BOTVIS_WEB_FEATURE` con las vistas Bot Hub, Portfolio, Global Inbox, Schedules, Accounts, Approvals, Knowledge Ontology Graph y Secret Vault.
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime`: Esquemas compartidos, adaptadores de proveedores, tareas en segundo plano, automatización de navegador y runtime de cliente.
- `docs`: Plan técnico y requisitos, arquitectura Wails, protocolo Relay y Móvil, política de marca, guías de usuario y manuales de operación.

## Primeros pasos

### Opción 1: Descargar binarios precompilados

Descarga compilaciones nativas desde [GitHub Releases](https://github.com/yaakua/botvis/releases) o [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Conecta tus agentes en **Settings -> Providers**:

- **Codex**: Inicia sesión con ChatGPT en **Settings -> Providers**, o instala [Codex CLI](https://developers.openai.com/codex/cli) y ejecuta `codex login`.
- **Claude Code**: Instala [Claude Code](https://claude.com/product/claude-code) y ejecuta `claude auth login`.
- **Cursor**: Inicia sesión desde **Settings -> Providers -> Cursor**, o define `CURSOR_API_KEY`.
- **OpenCode**: Instala [OpenCode](https://opencode.ai) y ejecuta `opencode auth login`.
- **Grok Build**: Instala [Grok Build CLI](https://x.ai/cli) y ejecuta `grok login`.
- **Antigravity, Pi, Kiro, Muse Code, fx y ACP Registry**: Configúralos desde **Settings -> Providers** (ver [guía de proveedores](../user/install.md#providers)).

### Opción 2: Ejecutar desde el código fuente

**Requisitos**: Node.js `24.13.1` o superior, `pnpm` (`pnpm@12.14.0` vía Corepack), Go `1.26+` (para compilar escritorio Wails v3), Git y al menos una CLI de agente de código.

```bash
# 1. Instalar dependencias del monorepo
pnpm install

# 2. Iniciar web + servidor Node en modo desarrollo
pnpm run dev

# 3. O iniciar la app nativa Go + Wails v3 en modo desarrollo
pnpm run dev:desktop

# 4. O ejecutar Wails en modo Go puro autónomo (sin Node)
node scripts/build-wails-desktop.mjs --dev --standalone
```

Comandos adicionales de compilación y pruebas:

```bash
# Compilar paquete nativo Wails para el sistema operativo actual (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Ejecutar pruebas Go del plano de control y escritorio con detector de race
pnpm run test:desktop:wails

# Verificar reglas de identidad de marca Botvis
node scripts/check-branding.ts
```

El estado local se guarda por defecto en `~/.botvis` (`BOTVIS_HOME`, con alias retrocompatibles `UPCOMPUTER_*` y `T3CODE_*`). Consulta [docs/operations/development.md](../operations/development.md) y [docs/WAILS_DESKTOP_ARCHITECTURE.md](../WAILS_DESKTOP_ARCHITECTURE.md).

## Atribución y agradecimientos

Botvis se desarrolla sobre la base de código abierto de **[T3 Code](https://github.com/pingdotgg/t3code)** (por [T3 Tools Inc.](https://github.com/pingdotgg)) y **[Up.computer](https://github.com/krl-gr/upcomputer)** (por [Kirill Gurianov](https://github.com/krl-gr)).

Agradecemos sinceramente a los autores de **T3 Code** y a los mantenedores y colaboradores de **Up.computer** por diseñar y liberar bajo código abierto el motor de orquestación Effect basado en eventos, la capa de adaptadores multi-proveedor, los checkpoints con refs git ocultas y el sistema extensible de plugins que hacen posible Botvis.

Por diseño, los ámbitos internos de paquetes (`@t3tools/*`), las variables de compatibilidad (`T3CODE_*`) y los identificadores centrales de protocolo permanecen alineados con el proyecto original, mientras que la identidad pública, el runtime nativo Go + Wails v3 y el plano de control multi-proyecto (`packages/botvis-*`, `apps/desktop-wails`) son desarrollados y mantenidos de forma independiente por Botvis. Ver [docs/branding.md](../branding.md).

## Licencia y aviso de marca

Botvis se distribuye bajo la **Licencia MIT**, en coherencia con T3 Code y Up.computer. Consulta [LICENSE](../../LICENSE) (conservando los avisos de copyright de **T3 Tools Inc.** y **Kirill Gurianov**, junto a **yaakua / Botvis Contributors**) y [third-party-licenses/](../../third-party-licenses/).

La licencia MIT aplica al código fuente y no concede derechos de marca sobre los nombres, logotipos o identidades visuales de T3 Code, Up.computer o Botvis. Botvis es un proyecto independiente y no está afiliado ni respaldado por T3 Tools Inc. ni Up.computer.

## Contribuciones y comentarios

Las contribuciones, reportes de errores y debates de arquitectura son bienvenidos:

- Incidencias y sugerencias: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Guía de contribución: [CONTRIBUTING.md](../../CONTRIBUTING.md)
- Política de seguridad: [SECURITY.md](../../SECURITY.md)
