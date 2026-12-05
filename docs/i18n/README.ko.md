<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>로컬 우선, Bot 중심의 멀티 에이전트 프로젝트 컨트롤 플레인 및 네이티브 데스크톱 워크스페이스.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="최신 릴리스" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT 라이선스" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="멀티 에이전트 지원" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <strong>한국어</strong> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.de.md">Deutsch</a> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.pt-BR.md">Português</a> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">웹사이트</a> ·
    <a href="https://github.com/yaakua/botvis/releases">릴리스</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">요구사항 및 아키텍처</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Wails 데스크톱</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">릴레이 &amp; 모바일 프로토콜</a> ·
    <a href="../README.md">문서</a>
  </p>
</div>

---

Botvis는 Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx 및 ACP 에이전트를 수십에서 수백 개의 리포지토리에 걸쳐 통합 운영할 수 있는 오픈소스 로컬 우선 컨트롤 플레인이자 네이티브 데스크톱 앱입니다.

[T3 Code](https://github.com/pingdotgg/t3code)와 [Up.computer](https://github.com/krl-gr/upcomputer)의 오픈소스 기반 위에서 개발된 Botvis는 대규모 멀티 프로젝트 환경에서의 에이전트 협업 방식을 새롭게 정의합니다. 한 번에 하나의 저장소를 열어 스레드를 관리하는 대신, 포트폴리오를 이해하고 계층적 메모리와 지식 온톨로지 그래프를 진화시키며 필요 시 동적 하위 실행자를 생성하고 프로바이더 간 작업을 안전하게 인계하며 로컬 보안 승인을 집행하는 **성장 가능한 Bot**에서 출발합니다.

## 핵심 설계 철학: Botvis가 T3 Code와 다른 점

기존 AI 코딩 GUI(업스트림 T3 Code 포함)는 **프로젝트 우선·스레드 우선** 방식입니다. 단일 저장소를 고르고 단일 프로바이더 세션에 묶인 스레드를 열어 창마다 작업을 추적합니다. 하지만 웹사이트, 앱, 데스크톱 소프트웨어, 백엔드, 인프라 저장소를 수십 개 이상 유지보수하기 시작하면 이 구조는 금세 한계에 부딪힙니다.

Botvis는 실행 경계의 엄격한 격리를 유지하면서도 진입점을 **Bot 우선, 포트폴리오 전체 오케스트레이션**으로 전환합니다:

```text
사용자 ──▶ Bot (고유 지침 + 스킬 + 5계층 메모리 + 지식 온톨로지 + 프로젝트 관할 범위)
             │
             ├──▶ 프로젝트 미지정 직접 대화 (아키텍처 논의, 크로스 레포 분석, 계획)
             ├──▶ @Project 지정 실행 (Worktree 리스 + 프로젝트 메모리 + 권한 상한)
             └──▶ 포트폴리오 Fan-out (관할 저장소 전반에 작업별 Run / Sub-agent 동적 파견)
```

### 주요 아키텍처 비교

| 항목                                      | 업스트림 T3 Code                                                              | Botvis                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **기본 패러다임**                         | 프로젝트 우선·스레드 우선: 저장소를 선택하고 프로바이더에 묶인 스레드를 시작. | **Bot 우선 컨트롤 플레인**: Bot 허브에서 시작. Bot은 특정 저장소에 종속되지 않으며 `@Bot` / `@Project` 라우팅, 미바인딩 대화, 포트폴리오 Fan-out을 지원하고 고정된 직무 체계 없이 임시 실행자를 동적 생성합니다.                                                                                                                                                                                                  |
| **데스크톱 런타임**                       | Electron + 번들 Chromium(약 200-350 MB, 다중 Chromium 프로세스 메모리).       | **네이티브 Go + Wails v3**(`apps/desktop-wails`). OS 내장 WebView(`WKWebView`, `WebView2`, `WebKitGTK`) + 임베디드 순수 Go 컨트롤 플레인 + SQLite WAL 사용. `--standalone` 순수 Go 모드, Node 연동 모드, 헤드리스 `botvis-server` 지원.                                                                                                                                                                           |
| **프로젝트 탐색 및 레지스트리**           | 워크스페이스를 수동 등록.                                                     | **3단계 제한 디렉터리 스캐너**(`packages/botvis-discovery`): 신뢰도 증거 점수, 외부 IDE/CLI(VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca) 프로젝트 가져오기, 헬스 프로브, 자동 `derivedTags`와 사용자 `userTags`/별칭/로고의 엄격한 분리.                                                                                                                                                  |
| **메모리 및 지식 온톨로지**               | 스레드 또는 Bot별 단일 프롬프트 문맥.                                         | **5계층 메모리 모델**(`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`)과 거버넌스 기반 진화 제안(일상 사실은 조용히 기록, 충돌 수정·망각·프로젝트 승격은 확인 요청) + 자동 탐색 **지식 온톨로지 그래프**(`product_line`, `project`, `environment`, `conversation`, `decision`, `bot`, `concept` 및 `depends_on`, `deploys_to`, `consumes_api`, `shares_infra`, `decided_in`, `supersedes` 관계). |
| **프로바이더 간 연속성 및 계정 스케줄링** | 단일 프로바이더 내부에 종속된 세션.                                           | 사용자에게 보이는 `conversationId`와 프로바이더 세션을 분리하여 구조화된 **Context Bundle**과 Worktree 리스로 핸드오프 수행. 로컬 계정 자동 탐색, 실시간 할당량 패널, 자동 장애 조치(`AccountAutoSwitchService`) 제공.                                                                                                                                                                                            |
| **시크릿 및 거버넌스**                    | 프로바이더 자격 증명 및 턴 권한 모드.                                         | **암호화 로컬 Secret Vault**(`AES-256-GCM` + `scrypt`, `0600` 로컬 저장소): Bot/Skill별 ACL, 런타임 시크릿 주입, 출력 자동 마스킹, 고위험 작업 승인 게이트, 불변 감사 로그.                                                                                                                                                                                                                                       |
| **단일 진실 공급원, 다중 투영**           | 워크스페이스별 스레드 및 작업 목록.                                           | SQLite WAL + Append-only 이벤트 스트림이 Bot 허브, 글로벌 Inbox(Needs-Action 우선순위, 독립 읽음 확인, 멱등 일괄 작업), Attention 서랍, Cron 스케줄, Portfolio, Ontology, Vault, Approvals로 일관 투영.                                                                                                                                                                                                           |
| **원격 및 모바일 디커플링**               | 업스트림 릴레이 결합 구조.                                                    | 인바운드 포트가 필요 없는 **Relay & Mobile Protocol v1**(`apps/desktop-wails/internal/{auth,relay,gateway}`): 12시간 순환 HMAC 데스크톱 부트스트랩 토큰, 일회용 페어링 코드(`XXXX-XXXX-XXXX-XXXX`), SHA-256 범위 제한 Device Bearer 토큰(`bv_dev_*`).                                                                                                                                                             |

## 핵심 기능

- **Bot 중심 허브 및 동적 실행자 파견**: 고정된 다역할 조직도를 강제하지 않고, 수정 및 삭제가 가능한 단일 기본 Bot(`Botvis`)으로 시작하며 필요 시 전문 Bot을 자유롭게 생성합니다. 각 Bot은 지침, 스킬, 프로젝트 범위(`all` / `filter` / `explicit`) 및 최신 메모리와 스킬을 상속받는 전용 Cron 스케줄을 보유합니다.
- **5계층 메모리 및 지식 온톨로지 그래프**: `Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task` 계층으로 메모리를 분리합니다. 또한 Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI 등 배포 설정과 저장소를 분석해 프로젝트·환경·의사결정·대화를 연결하는 시각적 온톨로지 그래프를 구축합니다.
- **자동 프로젝트 탐색 및 포트폴리오 관리**: 루트 디렉터리를 최대 3단계 깊이까지 스캔해 프로젝트 유형, Git 원격/브랜치, 로고 후보를 탐지하고 VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca 워크스페이스를 가져옵니다. 사용자 태그와 아이콘은 재스캔 시 절대 덮어쓰이지 않습니다.
- **크로스 프로바이더 핸드오프 및 멀티 계정 쿼터 브로커링**: 목표, 수락 기준, 제약, 결정 사항, 기준 커밋, Diff/테스트 아티팩트, 마스킹된 시크릿 목록을 담은 `HandoffContext` 번들을 통해 동일한 사용자 대화를 유지하면서 Claude Code, Codex, Antigravity, OpenCode, Cursor 등으로 실행을 넘길 수 있습니다.
- **AES-256-GCM Secret Vault 및 승인 감사 추적**: API 키, 토큰, 비밀번호, SSH 키를 로컬 암호화 볼트에 저장하고 Bot 및 Skill 단위로 접근을 통제합니다. `modify_code`, `git_push`, `deploy`, `delete_resource`, `outbound_message`, `policy_change` 등 고위험 작업은 승인 정책과 불변 감사 로그를 거칩니다.
- **네이티브 Go + Wails v3 데스크톱**: Chromium 번들 없이 빠른 기동과 낮은 메모리 점유율을 제공합니다. 특권 로컬 IPC는 프로세스별 256비트 랜덤 Nonce(`X-Botvis-Bridge-Nonce`)로 보호됩니다.

## 시스템 아키텍처

```text
+-----------------------------------------------------------------------------+
|  네이티브 데스크톱 (Wails v3 + OS WebView) |  브라우저 / 원격 / 모바일 UI      |
|  apps/desktop-wails (Go)                  |  apps/web (React 19 + TanStack) |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  컨트롤 플레인 및 확장 런타임                                                |
|  - 순수 Go 컨트롤 플레인 (apps/desktop-wails/internal/*):                   |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Node Effect 서버 (apps/server + packages/botvis-server):                 |
|    orchestration-v2, Event Sink, CheckpointStore, MCP 툴킷, SQLite WAL      |
|  - 공통 Botvis 도메인 엔진 (packages/botvis-{contracts,discovery,           |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | 프로바이더 어댑터 + Worktree 리스
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  로컬 상태 (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts, Backups |
+-----------------------------------------------------------------------------+
```

## 저장소 구조

- `apps/desktop-wails`: Go + Wails v3 네이티브 데스크톱 앱(`dev.botvis.desktop`), 순수 Go 컨트롤 플레인, 헤드리스 `botvis-server` 및 Relay & Mobile Protocol v1 구현.
- `apps/web`: React 19 + TanStack Router + Tailwind CSS 4 웹 및 데스크톱 UI.
- `apps/server`: 이벤트 소싱 오케스트레이션, 멀티 프로바이더 드라이버, Git 체크포인트, MCP 툴킷을 실행하는 Node.js Effect 서버.
- `packages/botvis-contracts`: 프로젝트, Bot, 5계층 메모리, 온톨로지 그래프, 태스크, 핸드오프, 계정, 승인, Secret Vault 및 백업용 Effect Schema.
- `packages/botvis-discovery`: 3단계 프로젝트 스캐너, 헬스 프로브, 온톨로지 자동 탐색, `@Bot` / `@Project` 의도 라우터.
- `packages/botvis-execution`: SQLite 프로젝션 DB, 오케스트레이터, 컨텍스트 어셈블러, 핸드오프 서비스, 계정 브로커, Worktree 리스, 온톨로지 스토어, 거버넌스, 스케줄러, AES-256-GCM Secret Vault 및 백업/마이그레이션 엔진.
- `packages/botvis-server`: `BOTVIS_SERVER_FEATURE`(`botvis.core` 마이그레이션, HTTP/RPC 라우트, 온보딩, Bot 채팅 브리지).
- `packages/botvis-web`: `BOTVIS_WEB_FEATURE`(Bot 허브, Portfolio, Inbox, Schedules, Accounts, Approvals, Ontology Graph, Secret Vault 화면).
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime`: 공통 스키마, 프로바이더 어댑터, 백그라운드 작업, 브라우저 자동화, 클라이언트 런타임.
- `docs`: 요구사항 및 기술 설계서, Wails 데스크톱 아키텍처, Relay & Mobile 프로토콜 명세, 브랜딩 정책, 사용자 가이드 및 운영 문서.

## 시작하기

### 방법 1: 사전 빌드된 데스크톱 릴리스 설치

[GitHub Releases](https://github.com/yaakua/botvis/releases) 또는 [botvis.dev](https://botvis.dev)에서 OS별 네이티브 빌드를 다운로드하세요(macOS Apple Silicon/Intel, Windows x64, Linux x64 지원).

**Settings -> Providers**에서 코딩 에이전트를 연결합니다:

- **Codex**: 설정에서 ChatGPT로 로그인하거나 [Codex CLI](https://developers.openai.com/codex/cli)를 설치한 뒤 `codex login`을 실행하세요.
- **Claude Code**: [Claude Code](https://claude.com/product/claude-code)를 설치하고 `claude auth login`을 실행하세요.
- **Cursor**: **Settings -> Providers -> Cursor**에서 로그인하거나 `CURSOR_API_KEY`를 설정하세요.
- **OpenCode**: [OpenCode](https://opencode.ai)를 설치하고 `opencode auth login`을 실행하세요.
- **Grok Build**: [Grok Build CLI](https://x.ai/cli)를 설치하고 `grok login`을 실행하세요.
- **Antigravity, Pi, Kiro, Muse Code, fx, ACP Registry**: **Settings -> Providers**에서 설정하세요([프로바이더 설정 가이드](../user/install.md#providers) 참고).

### 방법 2: 소스에서 직접 실행 및 빌드

**사전 요구사항**: Node.js `24.13.1` 이상, `pnpm`(Corepack 기반 `pnpm@12.14.0`), Go `1.26+`(네이티브 Wails v3 데스크톱 빌드 시), Git, 그리고 최소 하나 이상의 코딩 에이전트 CLI.

```bash
# 1. 워크스페이스 의존성 설치
pnpm install

# 2. 웹 + Node 서버 개발 모드 실행
pnpm run dev

# 3. 네이티브 Go + Wails v3 데스크톱 앱 개발 모드 실행
pnpm run dev:desktop

# 4. Node 업스트림 없이 순수 Go 단독 모드로 Wails 앱 실행
node scripts/build-wails-desktop.mjs --dev --standalone
```

추가 빌드 및 테스트 명령어:

```bash
# 현재 OS용 네이티브 Wails 데스크톱 번들 빌드 (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Go 컨트롤 플레인 및 데스크톱 테스트 실행 (-race 포함)
pnpm run test:desktop:wails

# Botvis 브랜드 식별자 검사
node scripts/check-branding.ts
```

로컬 상태 데이터는 기본적으로 `~/.botvis`에 저장됩니다(`BOTVIS_HOME`으로 변경 가능하며, 하위 호환을 위해 `UPCOMPUTER_*` 및 `T3CODE_*` 환경 변수 별칭도 지원합니다). 자세한 내용은 [개발 런북](../operations/development.md)과 [Wails 데스크톱 아키텍처](../WAILS_DESKTOP_ARCHITECTURE.md)를 참조하세요.

## 업스트림 출처 표기 및 감사의 글

Botvis는 오픈소스 프로젝트 **[T3 Code](https://github.com/pingdotgg/t3code)**([T3 Tools Inc.](https://github.com/pingdotgg) 제작)와 **[Up.computer](https://github.com/krl-gr/upcomputer)**([Kirill Gurianov](https://github.com/krl-gr) 제작)의 소스 코드를 기반으로 개발되었습니다.

이벤트 소싱 기반 Effect 오케스트레이션 엔진, 멀티 프로바이더 어댑터 아키텍처, 숨김 Git Ref 체크포인트, 그리고 확장 가능한 플러그인 시스템을 오픈소스로 공개해 주신 **T3 Code** 제작진과 **Up.computer** 메인테이너 및 기여자분들께 깊이 감사드립니다.

업스트림과의 호환성을 유지하기 위해 내부 패키지 스코프(`@t3tools/*`), 호환 환경 변수 접두사(`T3CODE_*`), 기본 와이어/페어링 프로토콜은 그대로 유지되며, 사용자 대면 브랜딩, 네이티브 Go + Wails v3 런타임, 그리고 Botvis 멀티 프로젝트 컨트롤 플레인(`packages/botvis-*`, `apps/desktop-wails`)은 Botvis에서 독립적으로 개발·유지보수됩니다. 자세한 내용은 [docs/branding.md](../branding.md)를 참고하세요.

## 라이선스 및 상표 안내

Botvis는 업스트림 T3 Code 및 Up.computer와 동일하게 **MIT License**를 따릅니다. [LICENSE](../../LICENSE)(**T3 Tools Inc.** 및 **Kirill Gurianov**의 저작권 고지 보존 및 **yaakua / Botvis Contributors** 추가)와 [third-party-licenses/](../../third-party-licenses/)를 확인하세요.

MIT 라이선스는 소스 코드에 대한 권한만을 부여하며, T3 Code, Up.computer 또는 Botvis의 이름·로고·시각적 아이덴티티에 대한 상표권을 부여하지 않습니다. Botvis는 독립적인 오픈소스 프로젝트이며 T3 Tools Inc. 또는 Up.computer의 보증이나 제휴를 받지 않습니다.

## 기여 및 피드백

버그 리포트, 기능 제안, 아키텍처 토론을 환영합니다:

- 이슈 및 기능 제안: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- 기여 가이드: [CONTRIBUTING.md](../../CONTRIBUTING.md)
- 보안 정책: [SECURITY.md](../../SECURITY.md)
