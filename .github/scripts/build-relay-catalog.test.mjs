import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const script = NodePath.join(
  import.meta.dirname,
  "../../apps/mobile/scripts/build-relay-catalog.mjs",
);

function fixture(t) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-ota-test-"));
  t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const dir = NodePath.join(root, "export");
  const output = NodePath.join(root, "latest.json");
  function write(path, bytes) {
    const file = NodePath.join(dir, path);
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(file, bytes);
  }
  const ios = {
    bundle: "_expo/static/js/ios/main.hbc",
    assets: [{ path: "assets/icon", ext: "png" }],
  };
  const android = {
    bundle: "_expo/static/js/android/main.hbc",
    assets: [{ path: "assets/layout", ext: "xml" }],
  };
  const config = {
    version: "1.1.11",
    slug: "botvis",
    runtimeVersion: { policy: "fingerprint" },
    extra: { appVariant: "production" },
  };
  write(ios.bundle, "ios");
  write(android.bundle, "android");
  const icon = Buffer.from([0x89, 0x50, 0xff, 0x00]);
  write("assets/icon", icon);
  write("assets/layout", "<layout/>");
  const options = {
    dir,
    output,
    version: config.version,
    "ios-runtime": "a".repeat(40),
    "android-runtime": "b".repeat(40),
    "created-at": "2026-12-12T07:22:43Z",
  };
  function run(overrides = {}) {
    write(
      "metadata.json",
      JSON.stringify({ version: 0, bundler: "metro", fileMetadata: { ios, android } }),
    );
    write("expoConfig.json", JSON.stringify(config));
    const args = Object.entries({ ...options, ...overrides }).flatMap(([key, value]) =>
      [value].flat().flatMap((item) => ["--" + key, item]),
    );
    return NodeChildProcess.spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  }
  return { dir, output, config, ios, android, icon, run, write };
}

NodeTest.test(
  "builds reproducible, fingerprint-specific manifests from the exported bytes",
  (t) => {
    const { config, output, run, icon, write } = fixture(t);
    function build(overrides) {
      const result = run(overrides);
      NodeAssert.equal(result.status, 0, result.stderr);
      const catalog = JSON.parse(NodeFS.readFileSync(output, "utf8"));
      NodeAssert.equal(catalog.schemaVersion, 1);
      NodeAssert.deepEqual(
        catalog.releases.map(({ platform, releaseId }) => [platform, releaseId]),
        [
          ["ios", "1.1.11"],
          ["android", "1.1.11"],
        ],
      );
      return catalog.releases.map(({ manifest }) => manifest);
    }
    const [ios, android] = build();
    NodeAssert.equal(ios.runtimeVersion, "a".repeat(40));
    NodeAssert.equal(android.runtimeVersion, "b".repeat(40));
    NodeAssert.equal(ios.createdAt, "2026-12-12T07:22:43.000Z");
    NodeAssert.deepEqual(ios.extra, { expoClient: config });
    NodeAssert.deepEqual(ios.metadata, {});
    const prefix = "https://downloads.botvis.dev/ota/mobile/1.1.11/1.1.11/";
    NodeAssert.equal(ios.launchAsset.url, prefix + "_expo/static/js/ios/main.hbc");
    NodeAssert.equal(ios.launchAsset.contentType, "application/javascript");
    NodeAssert.equal(ios.launchAsset.fileExtension, ".bundle");
    NodeAssert.equal(android.assets[0].fileExtension, ".xml");
    NodeAssert.deepEqual(ios.assets, [
      {
        url: prefix + "assets/icon",
        fileExtension: ".png",
        contentType: "image/png",
        hash: NodeCrypto.createHash("sha256").update(icon).digest("base64url"),
        key: NodeCrypto.createHash("md5").update(icon).digest("hex"),
      },
    ]);
    NodeAssert.match(
      ios.id,
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
    NodeAssert.notEqual(ios.id, android.id);
    NodeAssert.equal(build({ "created-at": "2026-12-13T08:21:42.500Z" })[0].id, ios.id);
    NodeAssert.notEqual(build({ "ios-runtime": "c".repeat(40) })[0].id, ios.id);
    const multiple = run({ "ios-runtime": ["a".repeat(40), "c".repeat(40)] });
    NodeAssert.equal(multiple.status, 0, multiple.stderr);
    const manifests = JSON.parse(NodeFS.readFileSync(output, "utf8")).releases.map(
      ({ manifest }) => manifest,
    );
    NodeAssert.deepEqual(manifests[0], ios);
    NodeAssert.deepEqual(manifests[1], build({ "ios-runtime": "c".repeat(40) })[0]);
    NodeAssert.deepEqual(manifests[2], android);
    write("assets/icon", "updated bytes");
    const [updated, unchanged] = build();
    NodeAssert.notEqual(updated.id, ios.id);
    NodeAssert.deepEqual(unchanged, android);
  },
);

NodeTest.test(
  "keeps the previous catalog intact for unsafe paths, invalid metadata or incomplete exports",
  (t) => {
    const { dir, output, config, ios, android, run, write } = fixture(t);
    NodeFS.writeFileSync(output, "previous");
    function reject(pattern, options) {
      const result = run(options);
      NodeAssert.equal(result.status, 1);
      NodeAssert.match(result.stderr, pattern);
      NodeAssert.equal(NodeFS.readFileSync(output, "utf8"), "previous");
    }
    reject(/ios-runtime/, { "ios-runtime": "1.1.11" });
    reject(/ios-runtime/, { "ios-runtime": ["a".repeat(40), "a".repeat(40)] });
    reject(/ios-runtime/, { "ios-runtime": ["bad", "a".repeat(40)] });
    reject(/android-runtime/, { "android-runtime": "z".repeat(40) });
    reject(/created-at/, { "created-at": "2026-02-30T12:05:00Z" });
    reject(/version/, { version: "1.1.10" });
    reject(/version/, { version: "../1.1.11" });
    reject(/version/, { version: "26.0105.1" });
    config.extra.appVariant = "development";
    reject(/production/);
    config.extra.appVariant = "production";
    const bundle = ios.bundle;
    ios.bundle = android.bundle;
    reject(/ios/);
    ios.bundle = bundle;
    const asset = android.assets[0];
    asset.path = "assets/../../latest.json";
    reject(/path/);
    asset.path = "assets/missing";
    reject(/ENOENT/);
    NodeFS.symlinkSync(output, NodePath.join(dir, asset.path));
    reject(/path/);
    asset.path = "assets/layout";
    write(android.bundle, "");
    reject(/empty/);
  },
);

NodeTest.test(
  "only reuses native fingerprints for reviewed compatible production builds",
  async () => {
    const { verifiedRuntimes } =
      await import("../../apps/mobile/scripts/verified-relay-runtimes.mjs");
    for (const version of [
      "1.1.12",
      "2.0.0",
      "2.0.4",
      "26.1227.1",
      "26.1227.2",
      "27.105.1",
      "27.930.1",
      "27.1001.1",
      "28.229.1",
    ]) {
      const approved = verifiedRuntimes(version, [
        "apps/mobile/src/App.tsx",
        "apps/web/package.json",
      ]);
      NodeAssert.deepEqual(approved["ios-runtime"], [
        "fc4b76790a210a098b87589161b14ad532d2b993",
        "97791e9832f38f8f481656b4e3de7c9d11c06050",
      ]);
      NodeAssert.deepEqual(approved["android-runtime"], [
        "a3d847cf93a3d4b857764d624fa1929914fe6c0c",
        "7dc2936e5aa1e2e61c1c29855a15680097513f86",
        "7625cb0117a410e2b811d48cfb7e5e5969f48d2c",
        "d0275e0b6f8771946359bcc6e15f01f2881b78e9",
        "81a2f098e3966961ae5dbc0adb0a2f857d73c9d1",
      ]);
    }
    for (const file of [
      "apps/mobile/app.config.ts",
      "apps/mobile/plugins/withNative.cjs",
      "apps/mobile/deps/module.tgz",
      "apps/mobile/modules/native/index.swift",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "patches/react-native.patch",
    ]) {
      NodeAssert.throws(() => verifiedRuntimes("26.1227.1", [file]), /review/i);
    }
    for (const version of [
      "3.0.0",
      "2.0.4-nightly.123",
      "1.1.12-nightly.123",
      "1.1.6",
      "26.0105.1",
      "26.1227.0",
      "26.229.1",
      "26.1301.1",
      "26.1227.1-nightly.1",
    ]) {
      NodeAssert.throws(() => verifiedRuntimes(version, []), /version/i);
    }
  },
);
