---
name: botvis-release
description: Detect whether Botvis changes need a lightweight OTA update or a full native shell release (Desktop + Mobile), trigger and monitor GitHub Actions (`release-botvis.yml`), or run local relay OTA publishing. Use when releasing a new Botvis version, publishing an OTA update, checking if a release needs a shell rebuild, or monitoring/retrying Botvis release workflows.
---

# Botvis Release (OTA & Shell)

Manages Botvis's two-layer release pipeline across Desktop (Wails) and Mobile (iOS/Android):

- **OTA (`ota`)**: Fast JS / Web UI / Server bundle updates synced to Cloudflare R2 (`downloads.botvis.dev/ota/...`) and Botvis Relay nodes. **Do NOT rebuild native installers, do NOT modify `app.config.ts`, and do NOT submit to App Store** (e.g. changes only under `apps/mobile/src/*`).
- **Shell (`shell`)**: Full native binary build + GitHub Release + R2 + Update API (`botvis.dev`), plus baseline OTA sync to R2. Only when `mobileMode === "shell"` (changes touching `ios/`, `android/`, `modules/`, `plugins/`, `app.config.ts`, `package.json`, etc.) do we build Android APK and run iOS archive/upload/App Store submission.

## Workflow

### 1. Inspect working tree & detect release mode

1. Check `git status -sb` and recent tags (`git tag --sort=-creatordate | head -n 5`).
   - If uncommitted changes exist, confirm with the user before committing/pushing (never commit or push without confirming when another session may be editing).
2. Run the auto-detector:
   ```bash
   node scripts/detect-release-mode.mjs
   ```
3. Report the result clearly to the user:
   - Previous release tag & proposed next version: Botvis uses **CalVer `YY.MDD.R`** in Asia/Shanghai (UTC+8) without leading zeros (e.g. `26.1227.1`, same-day hotfix `26.1227.2`, Jan 5 `26.105.1`, never `26.0105.1`) for both shell and stable `latest` OTA releases. Internal build numbers (iOS `buildNumber`, Android `versionCode`, Expo `runtimeVersion` fingerprint) remain on their existing independent mechanisms. `apps/mobile/scripts/verified-relay-runtimes.mjs` rejects leading zeros and prerelease suffixes like `-ota.1`.
   - Detected `desktopMode` (`none` | `ota` | `shell`) and `mobileMode` (`none` | `ota` | `shell`) with triggering files.

### 2. Trigger the chosen release path (after user confirmation)

#### Option A: Trigger GitHub Actions (Recommended for production & R2 sync)

Ensure `gh` is using the `yaakua` account (`gh auth switch --user yaakua` if needed), then run:

- **Auto mode** (lets CI run only what changed):
  ```bash
  gh workflow run release-botvis.yml --repo yaakua/botvis \
    -f version="<VERSION>" -f channel="latest" -f release_mode="auto"
  ```
- **OTA-only mode** (fast 1-2 min R2 OTA sync for Desktop Web + Mobile Expo, skips heavy shell builds):
  ```bash
  gh workflow run release-botvis.yml --repo yaakua/botvis \
    -f version="<VERSION>" -f channel="latest" -f release_mode="ota"
  ```
- **Full shell + OTA baseline mode** (builds macOS/Windows/Linux/Android installers AND publishes OTA baseline to R2):
  ```bash
  gh workflow run release-botvis.yml --repo yaakua/botvis \
    -f version="<VERSION>" -f channel="latest" -f release_mode="shell"
  ```
  (Alternatively, pushing a `v<VERSION>` tag to `origin` triggers `release-botvis.yml` in `auto` mode.)

#### Option B: Local Relay OTA publish (for local testing without CI)

```bash
cd apps/mobile && node scripts/publish-relay-ota.mjs
cd apps/relay-server && RELAY_OTA_DIR="$(pwd)/.ota-releases" go run ./cmd/botvis-relay
```

#### iOS Native Shell Submission (`mobileMode === "shell"` only)

Follow the global `ios-appstore-release` skill for Xcode archive, upload, and App Store Connect submission, setting Botvis's build environment variables:

```bash
export APP_VARIANT=production
export BOTVIS_APPLE_TEAM_ID=YGTQGCDN2W
export T3CODE_RELAY_URL=https://botvis.youidian.com
```

### 3. Monitor CI, Auto-Retry Transient Failures & Verify

- Continuously track the triggered `release-botvis.yml` GitHub Actions run (`gh run list --workflow release-botvis.yml --repo yaakua/botvis --limit 3`) until all jobs finish.
- If any job fails, inspect its logs: for transient network/runner issues, automatically run `gh run rerun <run-id> --failed --repo yaakua/botvis` and keep monitoring until green; for deterministic code/config failures, stop and report the root cause.
- For OTA releases, remind the user that Desktop checks `downloads.botvis.dev/ota/desktop/<channel>/manifest.json` on launch and Mobile pulls `/v1/mobile/updates/manifest` from the user's active relay node.
