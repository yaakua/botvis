import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Identity from "@t3tools/shared/upcomputerIdentity";
import { applyUpcomputerEnvAliases } from "@t3tools/shared/upcomputerEnv";

import {
  createBuildConfig,
  resolveDesktopProductName,
  resolveMacMenuBarInfoPlistStrings,
} from "./build-desktop-artifact.ts";

// Botvis desktop identity constants pinned against accidental upstream merge
// regressions. The literals are explicit on purpose: do not derive them from
// the identity module.
const BOTVIS = {
  appId: "dev.botvis.desktop",
  localTestAppId: "dev.botvis.desktop.localtest",
  productName: "Botvis (Alpha)",
  nightlyProductName: "Botvis (Nightly)",
  localTestProductName: "Botvis Local Test",
  schemes: ["botvis", "botvis-dev"],
  homeDirectory: ".botvis",
  localTestHomeDirectory: ".botvis-local-test",
  executableName: "botvis",
  userDataDirectory: "Botvis",
  developmentUserDataDirectory: "Botvis (Dev)",
  updateRepository: "yaakua/botvis",
} as const;

// macOS also registers http and https so the app can be the default web
// browser (product flag `defaultBrowser`). Local builds keep this entry; only
// the app's own schemes stay off them.
const MAC_WEB_BROWSER_PROTOCOL = {
  name: "Web site URL",
  schemes: ["http", "https"],
  role: "Viewer",
} as const;

const releaseEnvironment = Layer.mergeAll(
  NodeServices.layer,
  ConfigProvider.layer(
    ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: BOTVIS.updateRepository } }),
  ),
);

it("keeps the Botvis identity constants", () => {
  assert.equal(Identity.UPCOMPUTER_APP_ID, BOTVIS.appId);
  assert.equal(Identity.UPCOMPUTER_LOCAL_TEST_APP_ID, BOTVIS.localTestAppId);
  assert.equal(Identity.UPCOMPUTER_DESKTOP_PRODUCT_NAME, BOTVIS.productName);
  assert.equal(Identity.UPCOMPUTER_NIGHTLY_DESKTOP_PRODUCT_NAME, BOTVIS.nightlyProductName);
  assert.equal(Identity.UPCOMPUTER_LOCAL_TEST_APP_NAME, BOTVIS.localTestProductName);
  assert.deepStrictEqual(
    [Identity.UPCOMPUTER_PROTOCOL_SCHEME, Identity.UPCOMPUTER_DEVELOPMENT_PROTOCOL_SCHEME],
    BOTVIS.schemes,
  );
  assert.equal(Identity.UPCOMPUTER_HOME_DIRECTORY_NAME, BOTVIS.homeDirectory);
  assert.equal(Identity.UPCOMPUTER_LOCAL_TEST_HOME_DIRECTORY_NAME, BOTVIS.localTestHomeDirectory);
  assert.equal(Identity.UPCOMPUTER_EXECUTABLE_NAME, BOTVIS.executableName);
  assert.equal(Identity.UPCOMPUTER_USER_DATA_DIR_NAME, BOTVIS.userDataDirectory);
  assert.equal(
    Identity.UPCOMPUTER_DEVELOPMENT_USER_DATA_DIR_NAME,
    BOTVIS.developmentUserDataDirectory,
  );
  assert.equal(Identity.UPCOMPUTER_UPDATE_REPOSITORY, BOTVIS.updateRepository);
  assert.equal(Identity.UPCOMPUTER_PRODUCT_NAME, "Botvis");
  assert.equal(Identity.UPCOMPUTER_SITE_URL, "https://botvis.dev");
});

it("applies BOTVIS_* env aliases with precedence over UPCOMPUTER_* and T3CODE_*", () => {
  const env: Record<string, string | undefined> = {
    T3CODE_HOME: "/tmp/t3",
    UPCOMPUTER_HOME: "/tmp/up",
    BOTVIS_HOME: "/tmp/botvis",
    UPCOMPUTER_PORT: "4000",
    BOTVIS_TELEMETRY_ENABLED: "false",
  };
  applyUpcomputerEnvAliases(env);
  assert.equal(env.T3CODE_HOME, "/tmp/botvis");
  assert.equal(env.T3CODE_PORT, "4000");
  assert.equal(env.T3CODE_TELEMETRY_ENABLED, "false");
});

it("names packaged builds for Botvis", () => {
  assert.equal(resolveDesktopProductName("0.0.46"), BOTVIS.productName);
  assert.equal(resolveDesktopProductName("0.0.46-nightly.20261005.1"), BOTVIS.nightlyProductName);
  assert.equal(resolveDesktopProductName("0.0.46-localtest.1"), BOTVIS.localTestProductName);
  assert.equal(resolveDesktopProductName("0.0.46-demo.1"), "Botvis Demo");
});

it.effect("packages releases with the Botvis app id, schemes and update feed", () =>
  Effect.gen(function* () {
    for (const [platform, target] of [
      ["mac", "dmg"],
      ["linux", "AppImage"],
      ["win", "nsis"],
    ] as const) {
      const config = yield* createBuildConfig(
        platform,
        target,
        "0.0.46",
        false,
        false,
        undefined,
        undefined,
      );
      assert.equal(config.appId, BOTVIS.appId);
      assert.equal(config.productName, BOTVIS.productName);
      assert.deepStrictEqual(config.publish, [
        { provider: "github", owner: "yaakua", repo: "botvis", releaseType: "release" },
      ]);
    }

    const mac = yield* createBuildConfig(
      "mac",
      "dmg",
      "0.0.46",
      false,
      false,
      undefined,
      undefined,
    );
    assert.deepStrictEqual((mac.mac as Record<string, unknown>).protocols, [
      { name: "Botvis", schemes: BOTVIS.schemes },
      MAC_WEB_BROWSER_PROTOCOL,
    ]);
    const linux = yield* createBuildConfig(
      "linux",
      "AppImage",
      "0.0.46",
      false,
      false,
      undefined,
      undefined,
    );
    const linuxConfig = linux.linux as Record<string, unknown>;
    assert.equal(linuxConfig.executableName, BOTVIS.executableName);
    assert.deepStrictEqual(linuxConfig.protocols, [{ name: "Botvis", schemes: BOTVIS.schemes }]);

    const nightly = yield* createBuildConfig(
      "mac",
      "dmg",
      "0.0.46-nightly.20261005.1",
      false,
      false,
      undefined,
      undefined,
    );
    assert.equal(nightly.appId, BOTVIS.appId);
    assert.deepStrictEqual(nightly.publish, [
      {
        provider: "github",
        owner: "yaakua",
        repo: "botvis",
        releaseType: "prerelease",
        channel: "nightly",
      },
    ]);
  }).pipe(Effect.provide(releaseEnvironment)),
);

it.effect("keeps local test and demo builds off the Alpha bundle id, schemes and update feed", () =>
  Effect.gen(function* () {
    for (const [version, appId, productName, menuBarStrings] of [
      ["0.0.46-localtest.1", BOTVIS.localTestAppId, BOTVIS.localTestProductName, undefined],
      // Only the localized name changes: Electron finds its helpers by the raw CFBundleName.
      ["0.0.46-demo.1", "dev.botvis.desktop.demo", "Botvis Demo", '"CFBundleName" = "Botvis";\n'],
    ] as const) {
      const config = yield* createBuildConfig(
        "mac",
        "dmg",
        version,
        false,
        false,
        undefined,
        undefined,
      );
      assert.equal(config.appId, appId);
      assert.equal(config.productName, productName);
      // Null, not absent: electron-builder would infer a GitHub feed from a token otherwise.
      assert.isNull(config.publish);
      assert.deepStrictEqual((config.mac as Record<string, unknown>).protocols, [
        MAC_WEB_BROWSER_PROTOCOL,
      ]);
      assert.equal(resolveMacMenuBarInfoPlistStrings(version), menuBarStrings);
      assert.equal(
        (config.extraResources as ReadonlyArray<{ to: string }>).some(
          (resource) => resource.to === "en.lproj",
        ),
        menuBarStrings !== undefined,
      );
    }
    assert.isUndefined(resolveMacMenuBarInfoPlistStrings("0.0.46"));
    assert.isUndefined(resolveMacMenuBarInfoPlistStrings("0.0.46-nightly.20261005.1"));
  }).pipe(Effect.provide(releaseEnvironment)),
);
