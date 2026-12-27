const { withAndroidManifest, withAppBuildGradle } = require("expo/config-plugins");

const FIREBASE_INIT_PROVIDER = "com.google.firebase.provider.FirebaseInitProvider";
const TOOLS_NAMESPACE = "http://schemas.android.com/tools";

function withChinaReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    const source = mod.modResults.contents;
    const release = /(\n        release \{[^}]*?signingConfig )signingConfigs\.debug/;
    if (/\n        release \{[^}]*?signingConfig null/.test(source)) return mod;
    if (!release.test(source)) {
      throw new Error("Verify Android release signing after Expo template change");
    }
    mod.modResults.contents = source.replace(release, "$1null");
    return mod;
  });
}

function withChinaReleaseManifest(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    manifest.$ ??= {};
    manifest.$["xmlns:tools"] ??= TOOLS_NAMESPACE;

    const application = manifest.application?.[0];
    if (!application) {
      throw new Error("AndroidManifest.xml is missing the application element.");
    }
    application.$ ??= {};
    application.$["android:allowBackup"] = "false";

    application.provider ??= [];
    const existing = application.provider.find(
      (provider) => provider?.$?.["android:name"] === FIREBASE_INIT_PROVIDER,
    );
    if (existing) {
      existing.$["tools:node"] = "remove";
    } else {
      application.provider.push({
        $: {
          "android:name": FIREBASE_INIT_PROVIDER,
          "tools:node": "remove",
        },
      });
    }
    return mod;
  });
}

// Sign the final CN APK separately with the filing certificate and strip unconsented Firebase auto-init.
module.exports = (config) => withChinaReleaseManifest(withChinaReleaseSigning(config));
