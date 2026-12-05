# Botvis branding

Botvis (`botvis.dev`) is built on top of upstream T3 Code (`pingdotgg/t3code`) and Up.computer (`krl-gr/upcomputer`). Only what users see, plus the desktop identifiers that belong to Botvis, says Botvis. Everything internal stays upstream's, so merges from `upstream` stay cheap and wire protocols stay compatible.

**Stays upstream:** the `@t3tools/*` package scope, `T3CODE_*` internal variable names, existing type/file/function names (including `UPCOMPUTER_*` exported symbol names, re-exported alongside `BOTVIS_*` aliases), the `t3` server package and runtime file names, and the pairing and Connect protocol (`/.well-known/t3/environment`, `urn:t3:...`, JWT `typ` values, the `t3-code` MCP server key, Codex `clientInfo`, and relay resource names).

## After every upstream merge

```sh
node scripts/apply-branding.ts   # rewrites T3 copy that came back in
node scripts/check-branding.ts   # fails on any identity or copy regression
```

Resolve merge conflicts in rebranded lines by taking upstream's side where appropriate, keep `packages/shared/src/upcomputerIdentity.ts` on Botvis's identity constants, and run `node scripts/check-branding.ts` plus `pnpm exec vp test run scripts/check-branding.test.ts scripts/upcomputer-identity.test.ts`.

## Botvis identity

The single source of truth is `packages/shared/src/upcomputerIdentity.ts` (exporting both `UPCOMPUTER_*` symbols for zero-diff upstream wiring and `BOTVIS_*` aliases for Botvis packages). `scripts/upcomputer-identity.test.ts` pins these literals against the identity module and `apps/desktop-wails` build configuration.

| Identity                | Value                                                                          | Set in                                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product name            | `Botvis` (packaged `Botvis (Alpha)`, nightly `Botvis (Nightly)`)               | `packages/shared/src/upcomputerIdentity.ts`, `apps/desktop-wails/build/darwin/Info.plist`, `apps/web/src/branding.ts`, `apps/web/index.html`                                                       |
| App id, AppUserModelID  | `dev.botvis.desktop` (dev `.dev`)                                              | `upcomputerIdentity.ts`, `apps/desktop-wails/build/darwin/Info.plist`, `scripts/build-wails-desktop.mjs`                                                                                           |
| URL schemes             | `botvis`, `botvis-dev`                                                         | `upcomputerIdentity.ts`, `apps/desktop-wails/build/darwin/Info.plist`, `apps/server/src/httpCors.ts`, `packages/shared/src/{codexAuthHandoff,providerAuthReturnUrl}.ts`                            |
| Home directory          | `~/.botvis`, worktrees `.botvis`                                               | `upcomputerIdentity.ts`, `apps/desktop-wails/internal/config/config.go`, `apps/server/src/os-jank.ts`, `packages/shared/src/devHome.ts`, `scripts/dev-runner.ts`                                   |
| Desktop data folder     | `Botvis`, dev `Botvis (Dev)`                                                   | `upcomputerIdentity.ts`, `apps/desktop-wails/internal/config/config.go`                                                                                                                            |
| Local test build        | `dev.botvis.desktop.localtest`, `Botvis Local Test`, `~/.botvis-local-test`    | `upcomputerIdentity.ts`                                                                                                                                                                            |
| Demo build (`-demo.N`)  | `dev.botvis.desktop.demo`, `Botvis Demo` (menu bar `Botvis`), `~/.botvis-demo` | `upcomputerIdentity.ts`                                                                                                                                                                            |
| Executable / Linux name | `botvis`                                                                       | `upcomputerIdentity.ts`, `apps/desktop-wails/build/linux/botvis.desktop`, `scripts/build-wails-desktop.mjs`                                                                                        |
| Update feed & repo      | GitHub releases of `yaakua/botvis`                                             | `upcomputerIdentity.ts`, `apps/web/src/components/GitHubStarPrompt.tsx`, `apps/web/src/lib/bootError.ts`, `apps/web/src/components/desktopUpdate.logic.ts`, `scripts/publish-release-manifest.mjs` |
| Website & hosted app    | `https://botvis.dev`, `https://app.botvis.dev`, `support@botvis.dev`           | `upcomputerIdentity.ts`, `apps/web/src/branding.ts`, `packages/shared/src/{connectAuth,promptLinks,threadLinks}.ts`                                                                                |

## Environment variables

Entry points call `applyUpcomputerEnvAliases` (aliased as `applyBotvisEnvAliases`) from `packages/shared/src/upcomputerEnv.ts`. Precedence from highest to lowest:

1. `BOTVIS_<NAME>` (canonical for Botvis)
2. `UPCOMPUTER_<NAME>` (backward-compatible upstream alias)
3. `T3CODE_<NAME>` (internal core variable)

| Botvis variable                    | Upstream fallback                      | Internal variable                  |
| ---------------------------------- | -------------------------------------- | ---------------------------------- |
| `BOTVIS_HOME`                      | `UPCOMPUTER_HOME`                      | `T3CODE_HOME`                      |
| `BOTVIS_PORT`                      | `UPCOMPUTER_PORT`                      | `T3CODE_PORT`                      |
| `BOTVIS_TELEMETRY_ENABLED`         | `UPCOMPUTER_TELEMETRY_ENABLED`         | `T3CODE_TELEMETRY_ENABLED`         |
| `BOTVIS_DISABLE_AUTO_UPDATE`       | `UPCOMPUTER_DISABLE_AUTO_UPDATE`       | `T3CODE_DISABLE_AUTO_UPDATE`       |
| `BOTVIS_DESKTOP_UPDATE_REPOSITORY` | `UPCOMPUTER_DESKTOP_UPDATE_REPOSITORY` | `T3CODE_DESKTOP_UPDATE_REPOSITORY` |
| `BOTVIS_DEV_AUTH_TOKEN`            | `UPCOMPUTER_DEV_AUTH_TOKEN`            | `T3CODE_DEV_AUTH_TOKEN`            |

## License and trademark notices

- Preserve the root `LICENSE` (MIT, `Copyright (c) 2026 T3 Tools Inc.`, `Copyright (c) 2026 Kirill Gurianov`, and `Copyright (c) 2026 yaakua (Botvis Contributors)`) and `third-party-licenses/`.
- Do not present Botvis builds as official Up.computer or T3 Code releases; all user-facing names, app IDs, URL schemes, and repository links belong to **Botvis** (`botvis.dev` / `yaakua/botvis`).
