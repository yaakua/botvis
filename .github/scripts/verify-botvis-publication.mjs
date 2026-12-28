import * as NodeAssert from "node:assert/strict";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeURL from "node:url";

export async function verifyPublication(env, request = fetch) {
  const { VERSION: version, CHANNEL: channel, DESKTOP: desktop, MOBILE: mobile } = env;
  const base = env.R2_PUBLIC_BASE_URL.replace(/\/+$/, "");
  const mobileRoot = `${base}/ota/mobile/${version}`;
  async function read(url, method = "GET") {
    const response = await request(url, { method, signal: AbortSignal.timeout(12000) });
    NodeAssert.equal(
      response.status,
      200,
      `${method} ${new URL(url).pathname} returned ${response.status}`,
    );
    return response;
  }
  async function manifest(path) {
    return (await read(`${base}/${path}?release=${version}`)).json();
  }
  async function checkFile(url, prefix, size) {
    NodeAssert.ok(
      url?.startsWith(prefix) && new URL(url).href.startsWith(prefix),
      "Unexpected download URL",
    );
    const response = await read(url, "HEAD");
    const length = response.headers.get("content-length");
    if (length !== null) {
      NodeAssert.ok(Number(length) > 0, "Empty download");
      if (size !== undefined) NodeAssert.equal(Number(length), size, "Download size mismatch");
    }
  }
  if (env.OTA_UPLOADED === "true" && desktop !== "none") {
    const path = `ota/desktop/${channel}`;
    const data = await manifest(`${path}/manifest.json`);
    NodeAssert.equal(data.version, version);
    NodeAssert.equal(data.channel, channel);
    await Promise.all(
      ["web", "server"].map((name) => {
        const expected = `${base}/${path}/${name}-dist-${version}.tar.gz`;
        NodeAssert.equal(name === "web" ? data.url : data.serverUrl, expected);
        return checkFile(expected, base + "/");
      }),
    );
  }
  if (env.OTA_UPLOADED === "true" && mobile !== "none") {
    const current = await read(`${mobileRoot}/current?release=${version}`);
    NodeAssert.equal((await current.text()).trim(), version);
    if (mobile === "ota" && channel === "latest") {
      const { releases } = await manifest("ota/mobile/latest.json");
      NodeAssert.deepEqual(
        new Set(releases.map((entry) => entry.platform)),
        new Set(["android", "ios"]),
      );
      const bundles = new Set();
      for (const entry of releases) {
        NodeAssert.equal(entry.releaseId, version);
        bundles.add(entry.manifest.launchAsset.url);
      }
      await Promise.all([...bundles].map((url) => checkFile(url, `${mobileRoot}/${version}/`)));
    }
  }
  const nativePrefix = `${base}/v${version}/`;
  if (env.SHELL_UPLOADED === "true" && desktop === "shell") {
    const data = await manifest(`${channel}.json`);
    NodeAssert.equal(data.version, version);
    NodeAssert.equal(data.channel, channel);
    await Promise.all(
      ["darwin-arm64", "darwin-x64", "win32-x64"].map((key) => {
        const file = data.artifacts[key];
        return checkFile(file.r2Url, nativePrefix, file.sizeBytes);
      }),
    );
  }
  if (env.SHELL_UPLOADED === "true" && env.APK === "true" && channel === "latest") {
    const { android } = await manifest("mobile/latest.json");
    NodeAssert.equal(android.version, version);
    await checkFile(android.downloadUrl, nativePrefix, android.sizeBytes);
  }
  if (env.API_PUBLISHED === "true") {
    const api = (env.BOTVIS_RELEASE_API_URL || "https://botvis.dev").replace(/\/+$/, "");
    const url = `${api}/api/v1/updates/latest?channel=${channel}&platform=darwin&arch=arm64&currentVersion=0.0.0`;
    const data = await (await read(url)).json();
    NodeAssert.equal(data.latestVersion, version);
    NodeAssert.ok(data.artifact?.url, "Missing desktop update");
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  for (const wait of [0, 5000, 15000, 45000]) {
    if (wait) await NodeTimersPromises.setTimeout(wait);
    try {
      await verifyPublication(process.env);
      console.log(`Verified Botvis ${process.env.VERSION} on ${process.env.CHANNEL}`);
      break;
    } catch (error) {
      if (wait === 45000) throw error;
      console.warn(error.message);
    }
  }
}
