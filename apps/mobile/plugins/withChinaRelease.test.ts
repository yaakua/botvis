import { describe, expect, it } from "vite-plus/test";
import * as NodeModule from "node:module";

const require = NodeModule.createRequire(import.meta.url);
const withChinaRelease = require("./withChinaRelease.cjs") as (config: unknown) => {
  mods?: {
    android?: {
      appBuildGradle?: (cfg: { modResults: { contents: string } }) => {
        modResults: { contents: string };
      };
      manifest?: (cfg: {
        modResults: {
          manifest: {
            $?: Record<string, string>;
            application?: Array<{
              $?: Record<string, string>;
              provider?: Array<{ $?: Record<string, string> }>;
            }>;
          };
        };
      }) => {
        modResults: {
          manifest: {
            $?: Record<string, string>;
            application?: Array<{
              $?: Record<string, string>;
              provider?: Array<{ $?: Record<string, string> }>;
            }>;
          };
        };
      };
    };
  };
};

describe("withChinaRelease", () => {
  it("replaces release debug signing with null and strips FirebaseInitProvider with allowBackup=false", async () => {
    const wrapped = withChinaRelease({ name: "Botvis", slug: "botvis" });

    const gradleMod = wrapped.mods?.android?.appBuildGradle;
    expect(gradleMod).toBeTypeOf("function");
    const gradleResult = await gradleMod!({
      modResults: {
        contents: `android {\n    buildTypes {\n        release {\n            signingConfig signingConfigs.debug\n        }\n    }\n}`,
      },
    });
    expect(gradleResult.modResults.contents).toContain("signingConfig null");
    expect(gradleResult.modResults.contents).not.toContain("signingConfig signingConfigs.debug");

    const manifestMod = wrapped.mods?.android?.manifest;
    expect(manifestMod).toBeTypeOf("function");
    const manifestResult = await manifestMod!({
      modResults: {
        manifest: {
          $: {},
          application: [{ $: { "android:allowBackup": "true" }, provider: [] }],
        },
      },
    });
    expect(manifestResult.modResults.manifest.$?.["xmlns:tools"]).toBe(
      "http://schemas.android.com/tools",
    );
    const app = manifestResult.modResults.manifest.application?.[0];
    expect(app?.$?.["android:allowBackup"]).toBe("false");
    expect(app?.provider).toContainEqual({
      $: {
        "android:name": "com.google.firebase.provider.FirebaseInitProvider",
        "tools:node": "remove",
      },
    });
  });
});
