---
name: botvis-release
description: Detect whether Botvis changes need a lightweight OTA update or a full native shell release (Desktop + Mobile), and trigger GitHub Actions (`release-botvis.yml`) or local relay OTA publishing. Use when the user asks to release a new version, publish an OTA update, check if a release needs a shell rebuild, or trigger GitHub release workflows.
---

# Botvis Release (OTA & Shell)

Manages Botvis's two-layer release pipeline across Desktop (Wails) and Mobile (iOS/Android):

- **OTA (`ota`)**: Fast JS / Web UI / Server bundle updates synced to Cloudflare R2 (`downloads.botvis.dev/ota/...`) and Botvis Relay nodes. No DMG/EXE/APK rebuild or App Store resubmission.
- **Shell (`shell`)**: Full native binary build + GitHub Release + R2 + Update API (`botvis.dev`), plus baseline OTA sync to R2.

## Workflow

### 1. Inspect working tree & detect release mode

1. Check `git status -sb` and recent tags (`git tag --sort=-creatordate | head -n 5`).
   - If uncommitted changes exist, confirm with the user whether to commit/push them first (never commit or push without confirming when another session may be editing).
2. Run the auto-detector:
   ```bash
   node scripts/detect-release-mode.mjs
   ```
3. Report the result clearly to the user:
   - Previous release tag & proposed next version (e.g. `1.1.3` for shell, `1.1.3-ota.1` or `1.1.3` for OTA).
   - Detected `desktopMode` (`none` | `ota` | `shell`) and `mobileMode` (`none` | `ota` | `shell`) with the triggering files.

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

### 3. Verify

- Provide the GitHub Actions run URL (`gh run list --workflow release-botvis.yml --limit 3`) so the user can monitor progress.
- For OTA releases, remind the user that Desktop checks `downloads.botvis.dev/ota/desktop/<channel>/manifest.json` on launch and Mobile pulls `/v1/mobile/updates/manifest` from the user's active relay node.
