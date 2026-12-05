# Botvis Desktop Release Pipeline

This guide covers the open-source automated release flow for `apps/desktop-wails` (Botvis Desktop) and its integration with the Stage 1 auto-updater at `https://api.botvis.dev`.

## How It Works

1. A maintainer pushes a Git tag (or runs the **Release Botvis Desktop** workflow manually).
2. `.github/workflows/release-botvis.yml` builds the web UI (`apps/web/dist`) and native Wails desktop packages for:
   - `darwin-arm64` (`Botvis-<version>-darwin-arm64.zip`)
   - `darwin-x64` (`Botvis-<version>-darwin-x64.zip`)
   - `win32-x64` (`Botvis-<version>-win32-x64.zip`)
   - `linux-x64` (`Botvis-<version>-linux-x64.tar.gz`)
3. Each desktop binary embeds the release version and default backend URL (`https://api.botvis.dev`) via Go `-ldflags` (`main.appVersion`, `main.defaultBackendURL`), and macOS bundles write the real version into `Info.plist`.
4. The `release` job generates `SHA256SUMS.txt`, creates the GitHub Release (marked as prerelease for `nightly`), and runs `scripts/publish-release-manifest.mjs` to register the release metadata and SHA-256 digests with `POST /api/v1/releases/publish`.
5. Running Botvis Desktop installs check `GET /api/v1/updates/latest`, download the platform archive, verify its SHA-256 checksum, and open the installer.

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
- **Manual dispatch:** In GitHub Actions, run **Release Botvis Desktop** with explicit `version`, `channel` (`latest` or `nightly`), and optional `mandatory` flag.

## GitHub Secrets

Configure these repository secrets in GitHub Settings -> Secrets and variables -> Actions:

- `BOTVIS_RELEASE_API_TOKEN` (required for automatic manifest publishing): Bearer token matching `RELEASE_API_TOKEN` on the Botvis backend (`api.botvis.dev`). On forks or repositories without this secret set, the GitHub Release still succeeds and the manifest publish step skips with a warning.
- `BOTVIS_RELEASE_API_URL` (optional): Override the release API base URL. Defaults to `https://api.botvis.dev`.

## Local Build and Manual / Dry-Run Publishing

Build a local desktop bundle with explicit version and backend URL:

```bash
node scripts/build-wails-desktop.mjs \
  --platform mac \
  --arch arm64 \
  --with-web \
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

To publish manually to the API, omit `--dry-run` and pass `BOTVIS_RELEASE_API_TOKEN` (or `--token`):

```bash
BOTVIS_RELEASE_API_TOKEN=... node scripts/publish-release-manifest.mjs \
  --version 0.2.0 \
  --channel latest \
  --release-url https://github.com/yaakua/botvis/releases/tag/v0.2.0 \
  --notes-file ./release-notes.md \
  --artifacts-dir ./release-artifacts \
  --base-download-url https://github.com/yaakua/botvis/releases/download/v0.2.0
```
