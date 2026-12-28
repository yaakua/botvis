const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

const ENRICHED_ANDROID_ROOT = path.join(
  "android",
  "src",
  "main",
  "java",
  "com",
  "swmansion",
  "enriched",
  "markdown",
);

const MEASUREMENT_STORE_REL_PATH = path.join(ENRICHED_ANDROID_ROOT, "MeasurementStore.kt");
const TABLE_CONTAINER_VIEW_REL_PATH = path.join(
  ENRICHED_ANDROID_ROOT,
  "segments",
  "TableContainerView.kt",
);
const ENRICHED_MARKDOWN_REL_PATH = path.join(ENRICHED_ANDROID_ROOT, "EnrichedMarkdown.kt");

const ORIGINAL_STREAMING_CACHE_GUARD =
  "    if (isStreaming && id != null && blockSlotIds.isEmpty()) {";
const PATCHED_CACHE_MARKER =
  "    // Botvis: reuse split-mode Yoga measurement cache for settled non-slot documents too.";
const PATCHED_CACHE_GUARD = `${PATCHED_CACHE_MARKER}\n    if (id != null && blockSlotIds.isEmpty()) {`;

const ORIGINAL_TABLE_APPLY_BLOCK = `  fun applyTableNode(tableNode: MarkdownASTNode) {
    rows =
      tableNode.children.flatMap { section ->
        val isSectionHead = section.type == NodeType.TableHead
        section.children.filter { it.type == NodeType.TableRow }.map { row ->
          row.children.map { cell ->
            val isHeader = isSectionHead || cell.type == NodeType.TableHeaderCell
            val align = textAlignmentFromString(cell.getAttribute("align"))
            TableCellData(
              attributedText = renderCellNode(cell, isHeader, align),
              plainText = extractPlainText(cell),
              markdownText = MarkdownASTSerializer.serializeTableCell(cell),
              isHeader = isHeader,
              alignment = align,
            )
          }
        }
      }`;

const PATCHED_TABLE_APPLY_MARKER =
  "    // Botvis: reuse one header/body Renderer per table instead of recompiling SpanStyleCache per cell.";
const PATCHED_TABLE_APPLY_BLOCK = `  fun applyTableNode(tableNode: MarkdownASTNode) {
${PATCHED_TABLE_APPLY_MARKER}
    var headerRenderer: Renderer? = null
    var bodyRenderer: Renderer? = null
    rows =
      tableNode.children.flatMap { section ->
        val isSectionHead = section.type == NodeType.TableHead
        section.children.filter { it.type == NodeType.TableRow }.map { row ->
          row.children.map { cell ->
            val isHeader = isSectionHead || cell.type == NodeType.TableHeaderCell
            val align = textAlignmentFromString(cell.getAttribute("align"))
            val renderer =
              if (isHeader) {
                headerRenderer ?: Renderer().also { headerRenderer = it }
              } else {
                bodyRenderer ?: Renderer().also { bodyRenderer = it }
              }
            TableCellData(
              attributedText = renderCellNode(cell, isHeader, align, renderer),
              plainText = extractPlainText(cell),
              markdownText = MarkdownASTSerializer.serializeTableCell(cell),
              isHeader = isHeader,
              alignment = align,
            )
          }
        }
      }`;

const ORIGINAL_TABLE_RENDER_CELL_BLOCK = `  private fun renderCellNode(
    node: MarkdownASTNode,
    isHeader: Boolean,
    alignment: Layout.Alignment,
  ): Spannable {
    val paragraph = MarkdownASTNode(NodeType.Paragraph, children = node.children)
    val cellParagraphStyle = styleConfig.tableCellParagraphStyle(tableStyle, isHeader)
    return styleConfig
      .withParagraphOverride(cellParagraphStyle) {
        Renderer().apply { configure(styleConfig, context) }.renderContent(listOf(paragraph), onLinkPress, onLinkLongPress)
      }`;

const PATCHED_TABLE_RENDER_CELL_BLOCK = `  private fun renderCellNode(
    node: MarkdownASTNode,
    isHeader: Boolean,
    alignment: Layout.Alignment,
    renderer: Renderer = Renderer(),
  ): Spannable {
    val paragraph = MarkdownASTNode(NodeType.Paragraph, children = node.children)
    val cellParagraphStyle = styleConfig.tableCellParagraphStyle(tableStyle, isHeader)
    return styleConfig
      .withParagraphOverride(cellParagraphStyle) {
        renderer.apply { configure(styleConfig, context) }.renderContent(listOf(paragraph), onLinkPress, onLinkLongPress)
      }`;

const ORIGINAL_TABLE_MEASURE_BLOCK = `    fun measureTableNodeHeight(
      node: MarkdownASTNode,
      config: StyleConfig,
      context: Context,
    ): Float {
      val tableStyle = config.tableStyle
      val headerTypeface = config.tableHeaderTypeface ?: Typeface.DEFAULT_BOLD
      val texts =
        node.children.flatMap { section ->
          section.children.filter { it.type == NodeType.TableRow }.map { row ->
            row.children.map { cell ->
              val isHeader = section.type == NodeType.TableHead || cell.type == NodeType.TableHeaderCell
              val paragraph = MarkdownASTNode(NodeType.Paragraph, children = cell.children)
              val cellParagraphStyle = config.tableCellParagraphStyle(tableStyle, isHeader)
              val styledText =
                config.withParagraphOverride(cellParagraphStyle) {
                  Renderer()
                    .apply { configure(config, context) }
                    .renderContent(listOf(paragraph), null, null)
                }`;

const PATCHED_TABLE_MEASURE_MARKER =
  "      // Botvis: reuse one header/body Renderer per measured table instead of creating one per cell.";
const PATCHED_TABLE_MEASURE_BLOCK = `    fun measureTableNodeHeight(
      node: MarkdownASTNode,
      config: StyleConfig,
      context: Context,
    ): Float {
      val tableStyle = config.tableStyle
      val headerTypeface = config.tableHeaderTypeface ?: Typeface.DEFAULT_BOLD
${PATCHED_TABLE_MEASURE_MARKER}
      var headerRenderer: Renderer? = null
      var bodyRenderer: Renderer? = null
      val texts =
        node.children.flatMap { section ->
          section.children.filter { it.type == NodeType.TableRow }.map { row ->
            row.children.map { cell ->
              val isHeader = section.type == NodeType.TableHead || cell.type == NodeType.TableHeaderCell
              val paragraph = MarkdownASTNode(NodeType.Paragraph, children = cell.children)
              val cellParagraphStyle = config.tableCellParagraphStyle(tableStyle, isHeader)
              val renderer =
                if (isHeader) {
                  headerRenderer ?: Renderer().also { headerRenderer = it }
                } else {
                  bodyRenderer ?: Renderer().also { bodyRenderer = it }
                }
              val styledText =
                config.withParagraphOverride(cellParagraphStyle) {
                  renderer
                    .apply { configure(config, context) }
                    .renderContent(listOf(paragraph), null, null)
                }`;

const ORIGINAL_ENRICHED_MARKDOWN_REMEASURE_GUARD = `      if (forceHeight || topologyChanged || heightBefore != heightAfter) {`;
const PATCHED_ENRICHED_MARKDOWN_REMEASURE_MARKER =
  "      // Botvis: skip redundant post-mount Yoga re-measure when rendered height already matches Yoga's measured height.";
const PATCHED_ENRICHED_MARKDOWN_REMEASURE_GUARD = `${PATCHED_ENRICHED_MARKDOWN_REMEASURE_MARKER}
      val needsRemeasure =
        forceHeight ||
          kotlin.math.abs(heightAfter - height.toFloat()) > 1f ||
          (topologyChanged && heightBefore > 0f && heightBefore != heightAfter)
      if (needsRemeasure) {`;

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

/**
 * Reuses one header Renderer and one body Renderer per GFM table in both Yoga measurement
 * and UI-thread rendering, avoiding O(rows * cols * linkVariants) SpanStyleCache/Regex
 * allocations on large tables with many links.
 */
function patchTableContainerViewKotlin(source) {
  let next = source;
  let changed = false;

  if (
    !next.includes(PATCHED_TABLE_APPLY_MARKER) &&
    next.includes(ORIGINAL_TABLE_APPLY_BLOCK) &&
    next.includes(ORIGINAL_TABLE_RENDER_CELL_BLOCK)
  ) {
    next = next
      .replace(ORIGINAL_TABLE_APPLY_BLOCK, PATCHED_TABLE_APPLY_BLOCK)
      .replace(ORIGINAL_TABLE_RENDER_CELL_BLOCK, PATCHED_TABLE_RENDER_CELL_BLOCK);
    changed = true;
  }

  if (!next.includes(PATCHED_TABLE_MEASURE_MARKER) && next.includes(ORIGINAL_TABLE_MEASURE_BLOCK)) {
    next = next.replace(ORIGINAL_TABLE_MEASURE_BLOCK, PATCHED_TABLE_MEASURE_BLOCK);
    changed = true;
  }

  return { content: next, changed };
}

/**
 * Avoids unconditionally invalidating MeasurementStore and triggering a redundant full
 * Yoga re-measure on initial mount when applyRenderedSegments produces the same height
 * Yoga already measured.
 */
function patchEnrichedMarkdownKotlin(source) {
  if (source.includes(PATCHED_ENRICHED_MARKDOWN_REMEASURE_MARKER)) {
    return { content: source, changed: false };
  }
  if (!source.includes(ORIGINAL_ENRICHED_MARKDOWN_REMEASURE_GUARD)) {
    return { content: source, changed: false };
  }
  const next = source.replace(
    ORIGINAL_ENRICHED_MARKDOWN_REMEASURE_GUARD,
    PATCHED_ENRICHED_MARKDOWN_REMEASURE_GUARD,
  );
  return { content: next, changed: next !== source };
}

function resolveEnrichedMarkdownFile(projectRoot, relPath) {
  const pkgJsonPath = require.resolve("react-native-enriched-markdown/package.json", {
    paths: [projectRoot],
  });
  return path.join(path.dirname(pkgJsonPath), relPath);
}

function applyPatchToFile(targetPath, patchFn) {
  if (!fs.existsSync(targetPath)) return false;
  const current = fs.readFileSync(targetPath, "utf8");
  const { content, changed } = patchFn(current);
  if (changed) {
    fs.writeFileSync(targetPath, content, "utf8");
  }
  return changed;
}

function withAndroidEnrichedMarkdownMeasureCache(config) {
  return withDangerousMod(config, [
    "android",
    (modConfig) => {
      const root = modConfig.modRequest.projectRoot;
      applyPatchToFile(
        resolveEnrichedMarkdownFile(root, MEASUREMENT_STORE_REL_PATH),
        patchMeasurementStoreKotlin,
      );
      applyPatchToFile(
        resolveEnrichedMarkdownFile(root, TABLE_CONTAINER_VIEW_REL_PATH),
        patchTableContainerViewKotlin,
      );
      applyPatchToFile(
        resolveEnrichedMarkdownFile(root, ENRICHED_MARKDOWN_REL_PATH),
        patchEnrichedMarkdownKotlin,
      );
      return modConfig;
    },
  ]);
}

withAndroidEnrichedMarkdownMeasureCache.patchMeasurementStoreKotlin = patchMeasurementStoreKotlin;
withAndroidEnrichedMarkdownMeasureCache.patchTableContainerViewKotlin =
  patchTableContainerViewKotlin;
withAndroidEnrichedMarkdownMeasureCache.patchEnrichedMarkdownKotlin = patchEnrichedMarkdownKotlin;
module.exports = withAndroidEnrichedMarkdownMeasureCache;
