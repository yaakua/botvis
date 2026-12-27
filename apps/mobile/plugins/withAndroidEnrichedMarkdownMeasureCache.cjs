const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

const MEASUREMENT_STORE_REL_PATH = path.join(
  "android",
  "src",
  "main",
  "java",
  "com",
  "swmansion",
  "enriched",
  "markdown",
  "MeasurementStore.kt",
);

const ORIGINAL_STREAMING_CACHE_GUARD =
  "    if (isStreaming && id != null && blockSlotIds.isEmpty()) {";
const PATCHED_CACHE_MARKER =
  "    // Botvis: reuse split-mode Yoga measurement cache for settled non-slot documents too.";
const PATCHED_CACHE_GUARD = `${PATCHED_CACHE_MARKER}\n    if (id != null && blockSlotIds.isEmpty()) {`;

/**
 * Enables the split-mode Yoga measurement cache in `react-native-enriched-markdown`
 * for settled (non-streaming) GitHub-flavored Markdown documents without React block slots.
 * Without this patch, every Android layout/scroll/reflow pass re-parses md4c and rebuilds
 * Spannables + StaticLayouts synchronously during Yoga measurement.
 */
function patchMeasurementStoreKotlin(source) {
  if (source.includes(PATCHED_CACHE_MARKER)) {
    return { content: source, changed: false };
  }
  if (!source.includes(ORIGINAL_STREAMING_CACHE_GUARD)) {
    return { content: source, changed: false };
  }
  const next = source.replace(ORIGINAL_STREAMING_CACHE_GUARD, PATCHED_CACHE_GUARD);
  return { content: next, changed: next !== source };
}

function resolveMeasurementStorePath(projectRoot) {
  const pkgJsonPath = require.resolve("react-native-enriched-markdown/package.json", {
    paths: [projectRoot],
  });
  return path.join(path.dirname(pkgJsonPath), MEASUREMENT_STORE_REL_PATH);
}

function withAndroidEnrichedMarkdownMeasureCache(config) {
  return withDangerousMod(config, [
    "android",
    (modConfig) => {
      const targetPath = resolveMeasurementStorePath(modConfig.modRequest.projectRoot);
      if (fs.existsSync(targetPath)) {
        const current = fs.readFileSync(targetPath, "utf8");
        const { content, changed } = patchMeasurementStoreKotlin(current);
        if (changed) {
          fs.writeFileSync(targetPath, content, "utf8");
        }
      }
      return modConfig;
    },
  ]);
}

withAndroidEnrichedMarkdownMeasureCache.patchMeasurementStoreKotlin = patchMeasurementStoreKotlin;
module.exports = withAndroidEnrichedMarkdownMeasureCache;
