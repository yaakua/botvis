# Botvis Desktop Release Pipeline

This guide covers the open-source automated release flow for `apps/desktop-wails` (Botvis Desktop) targeting **macOS** (`darwin-arm64`, `darwin-x64`) and **Windows** (`win32-x64`), plus its integration with the auto-updater at `https://api.botvis.dev`.

## How It Works

1. A maintainer pushes a Git tag (`v*` or `nightly-*`) or runs **Release Botvis Desktop** manually via `workflow_dispatch` (with optional `dry_run` mode to build, sign, and notarize without creating a GitHub Release).
2. `build-web` builds the shared React SPA (`apps/web/dist`) once on `ubuntu-24.04` and passes it as a short-lived artifact to each native desktop job.
3. `.github/workflows/release-botvis.yml` builds and packages native Wails v3 desktop releases for:
   - `darwin-arm64` (Apple Silicon): signed & notarized `Botvis-<version>-darwin-arm64.dmg` + stapled `Botvis-<version>-darwin-arm64.zip`
   - `darwin-x64` (Intel): signed & notarized `Botvis-<version>-darwin-x64.dmg` + stapled `Botvis-<version>-darwin-x64.zip`
   - `win32-x64`: `Botvis-<version>-win32-x64-setup.exe` NSIS installer (signed via SignPath Foundation or PFX when configured; otherwise packaged cleanly unsigned)
4. Each desktop binary embeds the release version and default backend URL (`https://api.botvis.dev`) via Go `-ldflags` (`main.appVersion`, `main.defaultBackendURL`), and macOS bundles stamp `Info.plist` with the release version.
5. When `dry_run` is false, the `release` job generates `SHA256SUMS.txt`, creates the GitHub Release (marked as prerelease for `nightly`), and runs `scripts/publish-release-manifest.mjs` to publish release metadata and SHA-256 digests to `POST /api/v1/releases/publish` (prioritizing `.dmg` for macOS and `.exe`/`.msi`/`.zip` for Windows).
6. Running Botvis Desktop installs check `GET /api/v1/updates/latest`, download the platform package, verify its SHA-256 checksum, and open the installer.

## Tagging Conventions

- **Stable (`latest` channel):** `vX.Y.Z` (for example `v0.2.0`).
  ```bash
  git tag v0.2.0
  git push origin v0.2.0
  ```
- **Nightly (`nightly` channel):** `nightly-YYYYMMDD` (derives `<packageVersion>-nightly.YYYYMMDD`) or `nightly-X.Y.Z-nightly.N`.
  ```bash
  git tag nightly-20261205
  git push origin nightly-20261205
  ```
- **Manual dispatch:** In GitHub Actions, run **Release Botvis Desktop** with explicit `version`, `channel` (`latest` or `nightly`), optional `mandatory` flag, and optional `dry_run` flag.

## GitHub Secrets & Variables

Configure these in GitHub Settings -> Secrets and variables -> Actions:

### Release API

- `BOTVIS_RELEASE_API_TOKEN` (required for automatic manifest publishing): Bearer token matching `RELEASE_API_TOKEN` on the Botvis backend (`api.botvis.dev`).
- `BOTVIS_RELEASE_API_URL` (optional): Override the release API base URL. Defaults to `https://api.botvis.dev`.

### macOS Signing & Apple Notarization

- `MACOS_CERT_P12_BASE64`: Base64-encoded PKCS#12 (`.p12`) bundle containing the `Developer ID Application` certificate and private key.
- `MACOS_CERT_PASSWORD`: Password protecting `MACOS_CERT_P12_BASE64`.
- `MACOS_SIGN_IDENTITY` (optional if unique in `.p12`): Exact codesign identity string (for example `Developer ID Application: Guangzhou Youyidian Intelligence Technology Co.,Ltd (YGTQGCDN2W)`).
- Apple Notarization credentials (configure either App ID + App-Specific Password OR App Store Connect API Key):
  - `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, or
  - `APPLE_API_KEY_P8_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`.

### Windows Signing (SignPath Foundation or PFX)

- **Recommended (Free for OSS): SignPath Foundation**
  - Secrets: `SIGNPATH_API_TOKEN`, `SIGNPATH_ORGANIZATION_ID`
  - Optional repository variables: `SIGNPATH_PROJECT_SLUG` (default `botvis`), `SIGNPATH_SIGNING_POLICY_SLUG` (default `release-signing`), `SIGNPATH_ARTIFACT_CONFIG_SLUG` (defaults to project default)
  - Policy: See [SECURITY.md](../../SECURITY.md#code-signing-policy).
- **Alternative: Direct PFX Signing**
  - Secrets: `WINDOWS_CERT_P12_BASE64`, `WINDOWS_CERT_PASSWORD` (used automatically when SignPath secrets are unset).
- If neither SignPath nor PFX secrets are configured, the workflow logs a notice and publishes an unsigned Windows `.exe` installer.

## Local Build and Manual / Dry-Run Publishing

Build a local signed macOS bundle and DMG:

```bash
node scripts/build-wails-desktop.mjs \
  --platform mac \
  --arch arm64 \
  --with-web \
  --dmg \
  --sign-identity "Developer ID Application: Guangzhou Youyidian Intelligence Technology Co.,Ltd (YGTQGCDN2W)" \
  --version 0.2.0 \
  --backend-url https://api.botvis.dev
```

Preview the exact release manifest payload without posting (`--dry-run` does not require a token):

```bash
node scripts/publish-release-manifest.mjs \
  --version 0.2.0 \
  --channel latest \
  --release-url https://github.com/yaakua/botvis/releases/tag/v0.2.0 \
  --notes "- Added native auto-update support" \
  --artifacts-dir ./release-artifacts \
  --base-download-url https://github.com/yaakua/botvis/releases/download/v0.2.0 \
  --dry-run
```
