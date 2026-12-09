const { AndroidConfig, withAndroidManifest, withExpoPlist } = require("expo/config-plugins");

/**
 * Enables runtime OTA URL overrides (`Updates.setUpdateURLAndRequestHeadersOverride`)
 * so the mobile app can fetch Expo Updates manifests from the user's active Botvis
 * Relay node (e.g. CN, HK, Global, or local dev relay).
 */
module.exports = function withDynamicUpdatesUrl(config) {
  config = withAndroidManifest(config, (nextConfig) => {
    const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(nextConfig.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      mainApplication,
      "expo.modules.updates.DISABLE_ANTI_BRICKING_MEASURES",
      "true",
    );
    return nextConfig;
  });

  config = withExpoPlist(config, (nextConfig) => {
    nextConfig.modResults.EXUpdatesDisableAntiBrickingMeasures = true;
    return nextConfig;
  });

  return config;
};
