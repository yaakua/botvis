<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Локальная мультиагентная панель управления проектами с приоритетом ботов и нативное десктоп-приложение для AI-агентов разработки.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Последний релиз" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Лицензия MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="Поддержка множества агентов" />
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
    <strong>Русский</strong> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">Сайт</a> ·
    <a href="https://github.com/yaakua/botvis/releases">Релизы</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">Требования и архитектура</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Десктоп Wails</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">Протокол Relay &amp; Mobile</a> ·
    <a href="../README.md">Документация</a>
  </p>
</div>

---

Botvis это открытая local-first панель управления (control plane) и нативное десктоп-приложение для работы с Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx и ACP-агентами сразу по десяткам и сотням репозиториев.

Созданный на базе открытого кода [T3 Code](https://github.com/pingdotgg/t3code) и [Up.computer](https://github.com/krl-gr/upcomputer), Botvis переосмысляет работу с кодинг-агентами в масштабе: вместо ведения разрозненных тредов в каждом отдельном репозитории вы начинаете с **развивающихся ботов, не привязанных к одному проекту**, которые видят весь ваш портфель, ведут многоуровневую память и граф онтологии знаний, динамически запускают суб-исполнителей по требованию, передают сессии между провайдерами и обеспечивают локальный контроль безопасности.

## Ключевая философия дизайна: чем Botvis отличается от T3 Code

Классические GUI для кодинг-агентов (включая оригинальный T3 Code) устроены по принципу **«сначала проект, потом тред»**: вы выбираете один репозиторий, открываете тред конкретного провайдера и отслеживаете задачи окно за окном. Эта модель перестаёт работать, когда у вас десятки разнородных сайтов, мобильных и десктоп-приложений, сервисов и инфраструктурных репозиториев.

Botvis переворачивает точку входа в сторону **Bot-first оркестрации по всему портфелю** при сохранении строгих границ выполнения для каждого проекта:

```text
Пользователь ──▶ Бот (Инструкции + Навыки + 5-слойная память + Онтология + Область проектов)
                   │
                   ├──▶ Прямой чат без привязки к проекту (архитектура, триаж, планирование)
                   ├──▶ Точечный запуск @Project (лизинг worktree + память проекта + лимит прав)
                   └──▶ Массовый Fan-out по портфелю (динамический спавн Run / Sub-agent по репо)
```

### Главные архитектурные отличия

| Аспект                                  | Upstream T3 Code                                                                      | Botvis                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Основная парадигма**                  | Сначала проект и тред: выбор репозитория и запуск привязанного к провайдеру треда.    | **Bot-first Control Plane**: старт из Bot Hub. Боты существуют независимо от конкретного репозитория, поддерживают маршрутизацию `@Bot` / `@Project`, свободный чат и fan-out по портфелю, создавая временных исполнителей без навязанной жёсткой оргструктуры.                                                                                                                                                                                          |
| **Десктоп-среда**                       | Electron + встроенный Chromium (~200-350 МБ, многопроцессный расход памяти Chromium). | **Нативный Go + Wails v3** (`apps/desktop-wails`) с системным WebView (`WKWebView`, `WebView2`, `WebKitGTK`) + встроенный pure-Go control plane + SQLite WAL. Режимы `--standalone` (чистый Go), федерация с Node и headless-сервер `botvis-server`.                                                                                                                                                                                                     |
| **Поиск и реестр проектов**             | Ручное добавление рабочих областей.                                                   | **Сканер директорий глубиной до 3 уровней** (`packages/botvis-discovery`) со скорингом достоверности, импортом из внешних IDE/CLI (VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca), проверками состояния и строгим разделением `derivedTags` и пользовательских `userTags`/псевдонимов/логотипов.                                                                                                                                   |
| **Память и онтология знаний**           | Контекст на уровне треда или подсказок бота.                                          | **5-слойная модель памяти** (`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`) с управляемыми предложениями изменений (тихая запись рутинных фактов; подтверждение при конфликтах, забывании и повышении уровня) + **граф онтологии знаний** (`product_line`, `project`, `environment`, `conversation`, `decision`, `bot`, `concept` со связями `depends_on`, `deploys_to`, `consumes_api`, `shares_infra`, `decided_in`, `supersedes`). |
| **Межпровайдерная передача и аккаунты** | Сессия привязана к одному провайдеру.                                                 | Пользовательский `conversationId` отвязан от сессий провайдеров через структурированные **Context Bundles**, аренду git worktree, локальное обнаружение аккаунтов, панель квот в реальном времени и автопереключение при сбоях (`AccountAutoSwitchService`).                                                                                                                                                                                             |
| **Секреты и управление доступом**       | Ключи провайдеров и режимы разрешений хода.                                           | **Локальное шифрованное хранилище Secret Vault** (`AES-256-GCM` + `scrypt`, файл `0600`) с ACL на уровне ботов и навыков, эфемерной подстановкой в рантайме, авторедакцией вывода, политиками подтверждения рисков и неизменяемым журналом аудита.                                                                                                                                                                                                       |
| **Единый источник истины**              | Списки тредов и задач по проектам.                                                    | SQLite WAL + append-only поток событий проецируются в Bot Hub, глобальный Inbox (приоритет Needs-Action, независимые статусы прочтения, идемпотентные массовые операции), панель Attention, Cron-расписания, Портфель, Онтологию, Vault и Подтверждения.                                                                                                                                                                                                 |
| **Удалённый и мобильный доступ**        | Связанность с upstream relay.                                                         | **Relay &amp; Mobile Protocol v1** без открытых входящих портов (`apps/desktop-wails/internal/{auth,relay,gateway}`): 12-часовые ротируемые HMAC-токены для десктопа, одноразовые коды сопряжения (`XXXX-XXXX-XXXX-XXXX`) и SHA-256 Bearer-токены устройств (`bv_dev_*`).                                                                                                                                                                                |

## Ключевые возможности

- **Bot Hub и динамический запуск исполнителей**: При первом запуске создаётся один полностью редактируемый и удаляемый личный бот (`Botvis`) без навязанной ролевой иерархии. Боты имеют инструкции, навыки, область проектов (`all`, `filter`, `explicit`) и собственные Cron-расписания, динамически наследующие актуальную память и навыки.
- **5-слойная память и граф онтологии**: Изоляция памяти по уровням `Global Shared`, `Bot`, `Project Shared`, `Conversation` и `Task`. Парсинг репозиториев и конфигураций деплоя (Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI) строит визуальный граф связей между проектами, окружениями, решениями и диалогами.
- **Автообнаружение проектов и мониторинг портфеля**: Сканирование корневых папок на глубину до 3 уровней, определение фреймворков и логотипов, импорт из VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo и Orca без перезаписи пользовательских тегов и иконок.
- **Передача контекста между провайдерами и квоты аккаунтов**: Единый пользовательский диалог передаётся между Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, Pi, Kiro, Muse Code, fx и ACP с помощью версионированных пакетов `HandoffContext` (цели, решения, базовый коммит, diff/test-артефакты и маскированные секреты).
- **Шифрованный Secret Vault и аудит рисков**: Локальное хранение API-ключей, токенов, паролей и SSH-ключей с AES-256-GCM. Опасные действия (`modify_code`, `git_push`, `deploy`, `delete_resource`, `outbound_message`, `policy_change`) контролируются политиками и фиксируются в аудите.
- **Нативный десктоп на Go + Wails v3**: Быстрый запуск и низкое потребление ОЗУ без встроенного Chromium. Привилегированный IPC защищён инъекцией до `<head>` и 256-битным одноразовым nonce на процесс (`X-Botvis-Bridge-Nonce`).

## Архитектура системы

```text
+-----------------------------------------------------------------------------+
|  Нативный десктоп (Wails v3 + OS WebView) |  Web / Удалённый / Мобильный UI |
|  apps/desktop-wails (Go)                  |  apps/web (React 19 + TanStack) |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  Control Plane и среда расширений                                           |
|  - Pure-Go Control Plane (apps/desktop-wails/internal/*):                   |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Node Effect Server (apps/server + packages/botvis-server):               |
|    orchestration-v2, Event Sink, CheckpointStore, MCP toolkits, SQLite WAL  |
|  - Доменные движки Botvis (packages/botvis-{contracts,discovery,            |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | Адаптеры провайдеров + Worktree Leases
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  Локальное хранилище (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts|
+-----------------------------------------------------------------------------+
```

## Структура репозитория

- `apps/desktop-wails`: Нативное десктоп-приложение на Go + Wails v3 (`dev.botvis.desktop`), pure-Go control plane, headless-сервер `botvis-server` и Relay &amp; Mobile Protocol v1.
- `apps/web`: Веб- и десктоп-интерфейс на React 19 + TanStack Router + Tailwind CSS 4.
- `apps/server`: Node.js Effect-сервер с событийной оркестрацией, драйверами провайдеров, git-чекпоинтами и MCP-инструментами.
- `packages/botvis-contracts`: Effect-схемы и доменные типы для проектов, ботов, 5-слойной памяти, онтологии, задач, handoff-передач, аккаунтов, согласований, vault и резервных копий.
- `packages/botvis-discovery`: 3-уровневый сканер проектов, проверки здоровья, обнаружение онтологии и маршрутизатор `@Bot` / `@Project`.
- `packages/botvis-execution`: База проекций SQLite, оркестратор, сборщик контекста, сервис handoff, брокер аккаунтов, аренда worktree, хранилище онтологии, governance, планировщик, шифрованное хранилище AES-256-GCM и движок бэкапа/миграции.
- `packages/botvis-server`: `BOTVIS_SERVER_FEATURE` с миграциями `botvis.core`, HTTP/RPC-маршрутами, онбордингом и мостом чата ботов.
- `packages/botvis-web`: `BOTVIS_WEB_FEATURE` с экранами Bot Hub, Portfolio, Global Inbox, Schedules, Accounts, Approvals, Knowledge Ontology Graph и Secret Vault.
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime`: Общие контракты, адаптеры провайдеров, фоновые задачи, браузерная автоматизация и клиентский рантайм.
- `docs`: Технический план и требования, архитектура Wails, спецификация Relay &amp; Mobile, правила брендинга, руководства пользователя и регламенты эксплуатации.

## Быстрый старт

### Вариант 1: Готовые сборки

Скачайте нативные сборки со страницы [GitHub Releases](https://github.com/yaakua/botvis/releases) или [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Настройте агентов в разделе **Settings -> Providers**:

- **Codex**: Войдите через ChatGPT в настройках или установите [Codex CLI](https://developers.openai.com/codex/cli) и выполните `codex login`.
- **Claude Code**: Установите [Claude Code](https://claude.com/product/claude-code) и выполните `claude auth login`.
- **Cursor**: Войдите через **Settings -> Providers -> Cursor** или задайте `CURSOR_API_KEY`.
- **OpenCode**: Установите [OpenCode](https://opencode.ai) и выполните `opencode auth login`.
- **Grok Build**: Установите [Grok Build CLI](https://x.ai/cli) и выполните `grok login`.
- **Antigravity, Pi, Kiro, Muse Code, fx и ACP Registry**: Настройка в **Settings -> Providers** (подробнее в [настройке провайдеров](../user/install.md#providers)).

### Вариант 2: Сборка и запуск из исходников

**Требования**: Node.js `24.13.1` или новее, `pnpm` (`pnpm@12.14.0` через Corepack), Go `1.26+` (для нативной сборки Wails v3), Git и хотя бы один установленный CLI-агент.

```bash
# 1. Установить зависимости монорепозитория
pnpm install

# 2. Запустить web + Node-сервер в режиме разработки
pnpm run dev

# 3. Или запустить нативное приложение Go + Wails v3 в dev-режиме
pnpm run dev:desktop

# 4. Или запустить Wails в автономном pure-Go режиме (без Node-процесса)
node scripts/build-wails-desktop.mjs --dev --standalone
```

Дополнительные команды сборки и тестирования:

```bash
# Собрать нативный Wails-пакет для текущей ОС (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Запустить Go-тесты control plane и десктопа с детектором гонок (-race)
pnpm run test:desktop:wails

# Проверить целостность бренда Botvis
node scripts/check-branding.ts
```

Локальные данные по умолчанию хранятся в `~/.botvis` (`BOTVIS_HOME`, с обратной совместимостью для `UPCOMPUTER_*` и `T3CODE_*`). Подробнее см. [docs/operations/development.md](../operations/development.md) и [docs/WAILS_DESKTOP_ARCHITECTURE.md](../WAILS_DESKTOP_ARCHITECTURE.md).

## Происхождение кода и благодарности

Botvis разработан на основе открытых проектов **[T3 Code](https://github.com/pingdotgg/t3code)** (от [T3 Tools Inc.](https://github.com/pingdotgg)) и **[Up.computer](https://github.com/krl-gr/upcomputer)** (от [Кирилла Гурьянова](https://github.com/krl-gr)).

Мы искренне благодарим авторов **T3 Code** и мейнтейнеров и контрибьюторов **Up.computer** за создание и публикацию в open source событийно-ориентированного движка оркестрации Effect, слоя адаптеров для множества провайдеров, механизма чекпоинтов через скрытые git-refs и расширяемой системы плагинов, которые легли в основу Botvis.

Для сохранения совместимости внутренние имена пакетов (`@t3tools/*`), совместимые переменные среды (`T3CODE_*`) и базовые сетевые протоколы оставлены совместимыми с upstream, тогда как пользовательский бренд, нативный рантайм Go + Wails v3 и мультипроектный control plane (`packages/botvis-*`, `apps/desktop-wails`) развиваются командой Botvis самостоятельно. См. [docs/branding.md](../branding.md).

## Лицензия и товарные знаки

Botvis распространяется под **лицензией MIT**, полностью согласованной с T3 Code и Up.computer. См. [LICENSE](../../LICENSE) (с сохранением уведомлений об авторском праве **T3 Tools Inc.** и **Kirill Gurianov**, а также добавлением **yaakua / Botvis Contributors**) и каталог [third-party-licenses/](../../third-party-licenses/).

Лицензия MIT распространяется только на исходный код и не предоставляет прав на названия, логотипы и визуальные знаки T3 Code, Up.computer или Botvis. Botvis является независимым проектом и не аффилирован с T3 Tools Inc. или Up.computer.

## Вклад в проект и обратная связь

Будем рады вашим баг-репортам, предложениям и Pull Request:

- Баги и идеи: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Руководство контрибьютора: [CONTRIBUTING.md](../../CONTRIBUTING.md)
- Политика безопасности: [SECURITY.md](../../SECURITY.md)
