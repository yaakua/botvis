#!/usr/bin/env node
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { verifiedRuntimes } from "./verified-relay-runtimes.mjs";

const contentTypes = {
  hbc: "application/javascript",
  js: "application/javascript",
  bundle: "application/javascript",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  json: "application/json",
  xml: "application/xml",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
};

function updateId(version, platform, runtimeVersion, launchAsset, assets) {
  const hash = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([version, platform, runtimeVersion, launchAsset, assets]))
    .digest();
  // Expo validates the UUID version and variant even for deterministic update IDs.
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const id = hash.toString("hex", 0, 16);
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join(
    "-",
  );
}

function parseCreatedAt(value) {
  const date = new Date(value);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) ||
    Number.isNaN(date.getTime()) ||
    !date.toISOString().startsWith(value.slice(0, 19))
  ) {
    throw new Error("--created-at must be an ISO UTC timestamp ending in Z");
  }
  return date.toISOString();
}

function buildCatalog(options) {
  const { version, dir } = options;
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9.-]+)?$/.test(version)) {
    throw new Error("Invalid --version");
  }
  const createdAt = parseCreatedAt(options["created-at"]);
  const root = NodeFS.realpathSync(dir);
  function read(path) {
    const file = NodePath.join(root, path);
    if (NodeFS.realpathSync(file) !== file || !NodeFS.statSync(file).isFile()) {
      throw new Error("Invalid export file path: " + path);
    }
    const bytes = NodeFS.readFileSync(file);
    if (!bytes.length) throw new Error("Unexpected empty export file: " + path);
    return bytes;
  }

  const config = JSON.parse(read("expoConfig.json").toString("utf8"));
  if (config.version !== version) throw new Error("Expo config version does not match --version");
  if (
    config.slug !== "botvis" ||
    config.extra?.appVariant !== "production" ||
    config.runtimeVersion?.policy !== "fingerprint"
  ) {
    throw new Error("Expected a production Botvis export using fingerprint runtimes");
  }
  const metadata = JSON.parse(read("metadata.json").toString("utf8"));
  if (metadata.version !== 0 || metadata.bundler !== "metro")
    throw new Error("Unsupported Expo export metadata");

  function asset(path, ext) {
    if (typeof ext !== "string" || !/^[a-z0-9]+$/i.test(ext)) {
      throw new Error("Invalid asset extension for " + path);
    }
    const bytes = read(path);
    const type = ext.toLowerCase();
    return {
      hash: NodeCrypto.createHash("sha256").update(bytes).digest("base64url"),
      key: NodeCrypto.createHash("md5").update(bytes).digest("hex"),
      fileExtension: "." + type,
      contentType: Object.hasOwn(contentTypes, type)
        ? contentTypes[type]
        : "application/octet-stream",
      url: `https://downloads.botvis.dev/ota/mobile/${version}/${version}/${path}`,
    };
  }

  const releases = ["ios", "android"].flatMap((platform) => {
    const runtimes = options[platform + "-runtime"];
    if (
      new Set(runtimes).size !== runtimes.length ||
      runtimes.some((runtime) => !/^[a-f0-9]{40}$/.test(runtime))
    ) {
      throw new Error(`--${platform}-runtime requires unique 40-digit lowercase hex fingerprints`);
    }
    const entry = metadata.fileMetadata?.[platform];
    const bundle = entry?.bundle;
    if (
      typeof bundle !== "string" ||
      !bundle.startsWith(`_expo/static/js/${platform}/`) ||
      !/^_expo\/static\/js\/(ios|android)\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.hbc$/.test(bundle)
    ) {
      throw new Error("Invalid bundle path for " + platform);
    }
    if (!Array.isArray(entry.assets) || !entry.assets.length)
      throw new Error("Missing assets for " + platform);
    // The CDN serves Hermes bytecode, but the native launch asset uses Expo’s .bundle extension.
    const launchAsset = asset(bundle, "bundle");
    const assets = entry.assets.map(({ path, ext }) => {
      if (typeof path !== "string" || !/^assets\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(path)) {
        throw new Error("Invalid asset path for " + platform);
      }
      return asset(path, ext);
    });
    return runtimes.map((runtimeVersion) => ({
      platform,
      releaseId: version,
      manifest: {
        id: updateId(version, platform, runtimeVersion, launchAsset, assets),
        createdAt,
        runtimeVersion,
        launchAsset,
        assets,
        metadata: {},
        extra: { expoClient: config },
      },
    }));
  });
  return { schemaVersion: 1, releases };
}

try {
  const keys = ["dir", "version", "ios-runtime", "android-runtime", "created-at", "output"];
  const { values } = NodeUtil.parseArgs({
    options: {
      ...Object.fromEntries(
        keys.map((key) => [key, { type: "string", multiple: key.endsWith("-runtime") }]),
      ),
      "use-verified-runtimes": { type: "boolean" },
    },
  });
  if (values["use-verified-runtimes"]) {
    if (values["ios-runtime"] || values["android-runtime"]) {
      throw new Error("Cannot override verified native fingerprints");
    }
    Object.assign(values, verifiedRuntimes(values.version));
  }
  for (const key of keys) {
    if (!values[key]) throw new Error("Missing required argument --" + key);
  }
  const catalog = buildCatalog(values);
  const temporary = values.output + "." + NodeCrypto.randomUUID() + ".tmp";
  NodeFS.mkdirSync(NodePath.dirname(values.output), { recursive: true });
  try {
    NodeFS.writeFileSync(temporary, JSON.stringify(catalog) + "\n", { flag: "wx" });
    NodeFS.renameSync(temporary, values.output);
  } finally {
    NodeFS.rmSync(temporary, { force: true });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
