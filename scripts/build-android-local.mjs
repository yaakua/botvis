#!/usr/bin/env node
// Local direct Android arm64 release APK builder with persistent Gradle daemon, build cache, and ccache.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const MOBILE_DIR = NodePath.join(REPO_ROOT, "apps/mobile");
const ANDROID_DIR = NodePath.join(MOBILE_DIR, "android");
const DEFAULT_RELAY_URL = "https://botvis.youidian.com";

function printUsage() {
  console.log(`Usage: node scripts/build-android-local.mjs [options]

Builds a signed Android release APK locally using the persistent Gradle daemon,
Gradle build cache, and ccache (when installed), avoiding GitHub's slow Linux runner.

Options:
  --version <ver>                Mobile version string (default: T3CODE_MOBILE_VERSION or apps/server/package.json)
  --version-code <int>           Android versionCode integer (overrides T3CODE_ANDROID_VERSION_CODE)
  --arch <abi>                   Target ABI(s) (default: arm64-v8a; arm64-v8a,armeabi-v7a with --bundle)
  --bundle                       Build a signed Android App Bundle (.aab) via :app:bundleRelease
  --distribution <channel>       Distribution channel (e.g. play -> sets BOTVIS_ANDROID_DISTRIBUTION=play, unsets CN)
  --out <dir>                    Output directory for the packaged artifact (default: release-out)
  --prebuild                     Run expo prebuild --platform android before assembling
  --clean-prebuild               Run expo prebuild --clean --platform android before assembling
  --no-daemon                    Disable Gradle daemon for this run
  --relay-url <url>              Relay URL baked into app config (default: ${DEFAULT_RELAY_URL})
  --keystore-file <path>         Release keystore path (overrides ANDROID_KEYSTORE_PATH)
  --keystore-env-file <path>     0600 env file with ANDROID_KEYSTORE_* or YOUIDIAN_ANDROID_* vars
  --skip-verify                  Skip apksigner / jarsigner verification after build
  --upload-github-release <tag>  Upload the built artifact to an existing GitHub Release tag (--clobber)
  -h, --help                     Show this help message

Signing environment variables:
  ANDROID_KEYSTORE_PATH          Path to .jks/.keystore file
  ANDROID_KEYSTORE_PASSWORD      Keystore password
  ANDROID_KEY_ALIAS              Key alias
  ANDROID_KEY_PASSWORD           Key password (defaults to ANDROID_KEYSTORE_PASSWORD)

If no release keystore is provided, the script falls back to apps/mobile/android/app/debug.keystore
so builds match the signing certificate currently used by GitHub Actions releases without ANDROID_KEYSTORE_* secrets.`);
}

function parseArgs(argv) {
  let explicitArch = false;
  const opts = {
    version: process.env.T3CODE_MOBILE_VERSION || "",
    versionCode: process.env.T3CODE_ANDROID_VERSION_CODE || "",
    arch: "arm64-v8a",
    bundle: false,
    distribution: process.env.BOTVIS_ANDROID_DISTRIBUTION || "",
    outDir: NodePath.join(REPO_ROOT, "release-out"),
    prebuild: false,
    cleanPrebuild: false,
    noDaemon: false,
    relayUrl: process.env.T3CODE_RELAY_URL || DEFAULT_RELAY_URL,
    keystoreFile: process.env.ANDROID_KEYSTORE_PATH || "",
    keystoreEnvFile: "",
    skipVerify: false,
    uploadGithubRelease: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version" && argv[i + 1]) opts.version = argv[++i];
    else if (arg === "--version-code" && argv[i + 1]) opts.versionCode = argv[++i];
    else if (arg === "--arch" && argv[i + 1]) {
      opts.arch = argv[++i];
      explicitArch = true;
    } else if (arg === "--bundle") opts.bundle = true;
    else if (arg === "--distribution" && argv[i + 1])
      opts.distribution = argv[++i].trim().toLowerCase();
    else if (arg === "--out" && argv[i + 1]) opts.outDir = NodePath.resolve(argv[++i]);
    else if (arg === "--prebuild") opts.prebuild = true;
    else if (arg === "--clean-prebuild") {
      opts.prebuild = true;
      opts.cleanPrebuild = true;
    } else if (arg === "--no-daemon") opts.noDaemon = true;
    else if (arg === "--relay-url" && argv[i + 1]) opts.relayUrl = argv[++i];
    else if (arg === "--keystore-file" && argv[i + 1]) opts.keystoreFile = argv[++i];
    else if (arg === "--keystore-env-file" && argv[i + 1]) opts.keystoreEnvFile = argv[++i];
    else if (arg === "--skip-verify") opts.skipVerify = true;
    else if (arg === "--upload-github-release" && argv[i + 1]) {
      opts.uploadGithubRelease = argv[++i];
    } else if (arg === "-h" || arg === "--help") opts.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (opts.bundle && !explicitArch) {
    opts.arch = "arm64-v8a,armeabi-v7a";
  }
  return opts;
}

function deriveCalVerVersionCode(version) {
  const match = version.match(/^(\d{2})\.(\d{2})(\d{2})\.(\d+)/);
  if (!match) return "";
  const [, yy, mm, dd, patch] = match;
  const code = Number.parseInt(`${yy}${mm}${dd}${patch.padStart(2, "0")}`, 10);
  if (!Number.isSafeInteger(code) || code <= 0 || code > 2_147_483_647) return "";
  return String(code);
}

function resolveDefaultVersion() {
  const serverPkgPath = NodePath.join(REPO_ROOT, "apps/server/package.json");
  const pkg = JSON.parse(NodeFS.readFileSync(serverPkgPath, "utf8"));
  return String(pkg.version || "0.0.0").trim();
}

function resolveAndroidSdkRoot() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    NodePath.join(NodeOS.homedir(), "Library/Android/sdk"),
    "/opt/homebrew/share/android-commandlinetools",
    "/usr/local/lib/android/sdk",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  throw new Error(
    "Android SDK not found. Set ANDROID_HOME or install it at ~/Library/Android/sdk.",
  );
}

function findApksigner(sdkRoot) {
  const buildToolsDir = NodePath.join(sdkRoot, "build-tools");
  if (!NodeFS.existsSync(buildToolsDir)) return null;
  const versions = NodeFS.readdirSync(buildToolsDir)
    .filter((name) => /^\d/.test(name))
    .toSorted((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const latest = versions.at(-1);
  if (!latest) return null;
  const bin = NodePath.join(buildToolsDir, latest, "apksigner");
  return NodeFS.existsSync(bin) ? bin : null;
}

function hasCommand(cmd) {
  return (
    NodeChildProcess.spawnSync("sh", ["-c", `command -v ${cmd}`], {
      stdio: "ignore",
    }).status === 0
  );
}

function redactArgs(args) {
  return args.map((arg) =>
    /^-Pandroid\.injected\.signing\.(?:store|key)\.password=/i.test(arg)
      ? `${arg.slice(0, arg.indexOf("=") + 1)}<redacted>`
      : arg,
  );
}

function run(cmd, args, options = {}) {
  const result = NodeChildProcess.spawnSync(cmd, args, {
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${cmd} ${redactArgs(args).join(" ")} failed with exit code ${result.status}`);
  }
}

function formatDuration(ms) {
  const totalSec = Math.round(ms / 100) / 10;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec - mins * 60).toFixed(1);
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  hash.update(NodeFS.readFileSync(filePath));
  return hash.digest("hex");
}

function loadEnvFile(filePath) {
  const vars = {};
  const raw = NodeFS.readFileSync(NodePath.resolve(filePath), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else if (value.endsWith("'") && !value.includes("'".repeat(2)) && !value.startsWith("'")) {
      value = value.slice(0, -1);
    }
    vars[match[1]] = value;
  }
  return vars;
}

function resolveSigningConfig(opts) {
  const fileVars = opts.keystoreEnvFile ? loadEnvFile(opts.keystoreEnvFile) : {};
  const env = { ...fileVars, ...process.env };
  const storePassword = env.ANDROID_KEYSTORE_PASSWORD || env.YOUIDIAN_ANDROID_STORE_PASSWORD || "";
  const keyAlias = env.ANDROID_KEY_ALIAS || env.YOUIDIAN_ANDROID_KEY_ALIAS || "";
  const keyPassword =
    env.ANDROID_KEY_PASSWORD || env.YOUIDIAN_ANDROID_KEY_PASSWORD || storePassword;
  const defaultYouidianKeystore = NodePath.join(
    NodeOS.homedir(),
    ".android-signing/youidian-upload.jks",
  );
  const keystorePath = opts.keystoreFile
    ? NodePath.resolve(opts.keystoreFile)
    : env.ANDROID_KEYSTORE_PATH
      ? NodePath.resolve(env.ANDROID_KEYSTORE_PATH)
      : storePassword && keyAlias && NodeFS.existsSync(defaultYouidianKeystore)
        ? defaultYouidianKeystore
        : "";

  if (keystorePath) {
    if (!NodeFS.existsSync(keystorePath)) {
      throw new Error(`Keystore file not found: ${keystorePath}`);
    }
    if (!storePassword || !keyAlias) {
      throw new Error("Store password and key alias are required when using a release keystore.");
    }
    return {
      mode: "release",
      storeFile: keystorePath,
      storePassword,
      keyAlias,
      keyPassword,
    };
  }

  const debugKeystore = NodePath.join(ANDROID_DIR, "app/debug.keystore");
  if (!NodeFS.existsSync(debugKeystore)) {
    return null;
  }
  console.warn(
    "[android-local] Warning: ANDROID_KEYSTORE_PATH is unset; signing with apps/mobile/android/app/debug.keystore to stay upgrade-compatible with existing GitHub Actions debug-signed APKs.",
  );
  return {
    mode: "debug-compat",
    storeFile: debugKeystore,
    storePassword: "android",
    keyAlias: "androiddebugkey",
    keyPassword: "android",
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  const version = (opts.version || resolveDefaultVersion()).replace(/^v/i, "");
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid Android version: "${version}"`);
  }

  const versionCode = (
    opts.versionCode || (opts.bundle ? deriveCalVerVersionCode(version) : "")
  ).trim();
  if (versionCode) {
    const parsedCode = Number.parseInt(versionCode, 10);
    if (!Number.isSafeInteger(parsedCode) || parsedCode <= 0 || parsedCode > 2_147_483_647) {
      throw new Error(`Invalid Android versionCode: "${versionCode}"`);
    }
  }

  if (opts.distribution === "play" && process.env.BOTVIS_ANDROID_CN === "1") {
    throw new Error("Cannot combine --distribution play with BOTVIS_ANDROID_CN=1.");
  }

  const totalStart = Date.now();
  const sdkRoot = resolveAndroidSdkRoot();
  const hasCcache = hasCommand("ccache");
  const ccacheDir = NodePath.join(NodeOS.homedir(), ".cache/botvis-android-ccache");
  if (hasCcache) {
    NodeFS.mkdirSync(ccacheDir, { recursive: true });
  }

  const env = {
    ...process.env,
    APP_VARIANT: "production",
    T3CODE_MOBILE_VERSION: version,
    ...(versionCode ? { T3CODE_ANDROID_VERSION_CODE: versionCode } : {}),
    T3CODE_RELAY_URL: opts.relayUrl,
    ANDROID_HOME: sdkRoot,
    ANDROID_SDK_ROOT: sdkRoot,
    ORG_GRADLE_PROJECT_reactNativeArchitectures: opts.arch,
    EXPO_NO_GIT_STATUS: "1",
    EXPO_NO_TYPESCRIPT_SETUP: "1",
    NODE_OPTIONS: process.env.NODE_OPTIONS || "--max-old-space-size=4096",
    ...(hasCcache
      ? {
          CMAKE_C_COMPILER_LAUNCHER: "ccache",
          CMAKE_CXX_COMPILER_LAUNCHER: "ccache",
          CCACHE_DIR: ccacheDir,
          CCACHE_MAXSIZE: process.env.CCACHE_MAXSIZE || "1G",
        }
      : {}),
  };

  if (opts.distribution) {
    env.BOTVIS_ANDROID_DISTRIBUTION = opts.distribution;
    env.EXPO_PUBLIC_BOTVIS_ANDROID_DISTRIBUTION = opts.distribution;
    if (opts.distribution === "play") {
      delete env.BOTVIS_ANDROID_CN;
      delete env.EXPO_PUBLIC_BOTVIS_ANDROID_CN;
    }
  }

  console.log(
    `[android-local] Version:      ${version}${versionCode ? ` (code ${versionCode})` : ""}`,
  );
  console.log(
    `[android-local] Artifact:     ${opts.bundle ? "AAB (bundleRelease)" : "APK (assembleRelease)"}`,
  );
  console.log(`[android-local] Distribution: ${opts.distribution || "direct"}`);
  console.log(`[android-local] Arch:         ${opts.arch}`);
  console.log(`[android-local] SDK:          ${sdkRoot}`);
  console.log(
    `[android-local] ccache:       ${hasCcache ? `enabled (${ccacheDir})` : "not found"}`,
  );
  console.log(`[android-local] Daemon:       ${opts.noDaemon ? "disabled" : "enabled (warm)"}`);

  const needsPrebuild = opts.prebuild || !NodeFS.existsSync(NodePath.join(ANDROID_DIR, "gradlew"));
  if (needsPrebuild) {
    const prebuildStart = Date.now();
    const prebuildArgs = ["exec", "expo", "prebuild", "--platform", "android"];
    if (opts.cleanPrebuild) prebuildArgs.splice(3, 0, "--clean");
    console.log(`\n==> [android-local] Running vp ${prebuildArgs.join(" ")}...`);
    run("vp", prebuildArgs, { cwd: MOBILE_DIR, env });
    console.log(
      `[android-local] Prebuild finished in ${formatDuration(Date.now() - prebuildStart)}`,
    );
  } else {
    console.log(
      "\n==> [android-local] Reusing existing apps/mobile/android (pass --prebuild to regenerate).",
    );
  }

  const signing = resolveSigningConfig(opts);
  const gradleTask = opts.bundle ? ":app:bundleRelease" : ":app:assembleRelease";
  const gradleArgs = [
    gradleTask,
    "--build-cache",
    "--parallel",
    "-x",
    "lintVitalAnalyzeRelease",
    "-x",
    "lintVitalRelease",
  ];
  if (opts.noDaemon) {
    gradleArgs.push("--no-daemon");
  }
  if (signing) {
    gradleArgs.push(
      `-Pandroid.injected.signing.store.file=${signing.storeFile}`,
      `-Pandroid.injected.signing.store.password=${signing.storePassword}`,
      `-Pandroid.injected.signing.key.alias=${signing.keyAlias}`,
      `-Pandroid.injected.signing.key.password=${signing.keyPassword}`,
    );
  }

  const gradleStart = Date.now();
  console.log(`\n==> [android-local] Running ./gradlew ${gradleTask} (${opts.arch})...`);
  run("./gradlew", gradleArgs, { cwd: ANDROID_DIR, env });
  console.log(`[android-local] Gradle finished in ${formatDuration(Date.now() - gradleStart)}`);

  if (hasCcache) {
    NodeChildProcess.spawnSync("ccache", ["--show-stats"], { stdio: "inherit", env });
  }

  NodeFS.mkdirSync(opts.outDir, { recursive: true });
  let artifactDest;

  if (opts.bundle) {
    const aabOutDir = NodePath.join(ANDROID_DIR, "app/build/outputs/bundle/release");
    const aabFiles = NodeFS.readdirSync(aabOutDir)
      .filter((name) => name.endsWith(".aab"))
      .toSorted();
    const aabSrcName = aabFiles.find((name) => name === "app-release.aab") || aabFiles[0];
    if (!aabSrcName) {
      throw new Error(`No release AAB found under ${aabOutDir}`);
    }
    const aabSrc = NodePath.join(aabOutDir, aabSrcName);
    const distSlug = opts.distribution ? `-${opts.distribution}` : "";
    artifactDest = NodePath.join(opts.outDir, `Botvis-${version}${distSlug}.aab`);
    NodeFS.copyFileSync(aabSrc, artifactDest);
  } else {
    const apkOutDir = NodePath.join(ANDROID_DIR, "app/build/outputs/apk/release");
    const apkFiles = NodeFS.readdirSync(apkOutDir)
      .filter((name) => name.endsWith(".apk"))
      .toSorted();
    const apkSrcName =
      apkFiles.find((name) => name === "app-release.apk") ||
      apkFiles.find((name) => !name.includes("unsigned")) ||
      apkFiles[0];
    if (!apkSrcName) {
      throw new Error(`No release APK found under ${apkOutDir}`);
    }
    const apkSrc = NodePath.join(apkOutDir, apkSrcName);
    const archSlug = opts.arch === "arm64-v8a" ? "android-arm64" : "android-universal";
    artifactDest = NodePath.join(opts.outDir, `Botvis-${version}-${archSlug}.apk`);
    NodeFS.copyFileSync(apkSrc, artifactDest);
  }

  const stat = NodeFS.statSync(artifactDest);
  const sha256 = sha256File(artifactDest);
  console.log(`\n==> [android-local] Packaged ${opts.bundle ? "AAB" : "APK"}:`);
  console.log(`  Path:    ${artifactDest}`);
  console.log(`  Size:    ${(stat.size / (1024 * 1024)).toFixed(1)} MiB (${stat.size} bytes)`);
  console.log(`  SHA-256: ${sha256}`);
  console.log(`  Signing: ${signing ? signing.mode : "unsigned"}`);

  if (!opts.skipVerify) {
    if (opts.bundle) {
      if (hasCommand("jarsigner")) {
        console.log("\n==> [android-local] Verifying AAB signature with jarsigner...");
        run("jarsigner", ["-verify", artifactDest]);
      }
      if (hasCommand("keytool")) {
        console.log("\n==> [android-local] Signing certificate summary:");
        run("keytool", ["-printcert", "-jarfile", artifactDest]);
      }
    } else {
      const apksigner = findApksigner(sdkRoot);
      if (apksigner) {
        console.log("\n==> [android-local] Verifying APK signature...");
        run(apksigner, ["verify", "--print-certs", artifactDest]);
      } else {
        console.warn(
          "[android-local] apksigner not found under Android SDK build-tools; skipping verification.",
        );
      }
    }
  }

  if (opts.uploadGithubRelease) {
    console.log(
      `\n==> [android-local] Uploading artifact to GitHub Release ${opts.uploadGithubRelease}...`,
    );
    run(
      "gh",
      [
        "release",
        "upload",
        opts.uploadGithubRelease,
        artifactDest,
        "--repo",
        "yaakua/botvis",
        "--clobber",
      ],
      {
        cwd: REPO_ROOT,
      },
    );
  }

  console.log(`\n[android-local] Done in ${formatDuration(Date.now() - totalStart)}.`);
}

const isEntrypoint =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
