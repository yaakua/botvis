import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const { patchMeasurementStoreKotlin, patchTableContainerViewKotlin, patchEnrichedMarkdownKotlin } =
  require("./withAndroidEnrichedMarkdownMeasureCache.cjs") as {
    patchMeasurementStoreKotlin: (source: string) => { content: string; changed: boolean };
    patchTableContainerViewKotlin: (source: string) => { content: string; changed: boolean };
    patchEnrichedMarkdownKotlin: (source: string) => { content: string; changed: boolean };
  };

describe("withAndroidEnrichedMarkdownMeasureCache", () => {
  it("enables split-mode measurement cache for non-streaming non-slot markdown and stays idempotent", () => {
    const sample = [
      "    // Streaming shortcut: reuse cached size when the filtered content and",
      "    // width are unchanged.",
      "    if (isStreaming && id != null && blockSlotIds.isEmpty()) {",
      "      val cached = data[id]",
      "      if (cached != null && cached.cachedWidth == width && cached.markdownHash == propsHash) {",
      "        return cached.cachedSize",
      "      }",
      "    }",
    ].join("\n");

    const first = patchMeasurementStoreKotlin(sample);
    expect(first.changed).toBe(true);
    expect(first.content).toContain("if (id != null && blockSlotIds.isEmpty()) {");
    expect(first.content).not.toContain("if (isStreaming && id != null && blockSlotIds.isEmpty())");

    const second = patchMeasurementStoreKotlin(first.content);
    expect(second.changed).toBe(false);
    expect(second.content).toBe(first.content);
  });

  it("reuses header/body Renderer instances across table cells and stays idempotent", () => {
    const sample = `  fun applyTableNode(tableNode: MarkdownASTNode) {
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
      }
  }

  private fun renderCellNode(
    node: MarkdownASTNode,
    isHeader: Boolean,
    alignment: Layout.Alignment,
  ): Spannable {
    val paragraph = MarkdownASTNode(NodeType.Paragraph, children = node.children)
    val cellParagraphStyle = styleConfig.tableCellParagraphStyle(tableStyle, isHeader)
    return styleConfig
      .withParagraphOverride(cellParagraphStyle) {
        Renderer().apply { configure(styleConfig, context) }.renderContent(listOf(paragraph), onLinkPress, onLinkLongPress)
      }
  }

    fun measureTableNodeHeight(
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
                }
            }
          }
        }
    }`;

    const first = patchTableContainerViewKotlin(sample);
    expect(first.changed).toBe(true);
    expect(first.content).toContain("var headerRenderer: Renderer? = null");
    expect(first.content).toContain("renderer.apply { configure(styleConfig, context) }");
    expect(first.content).toContain(
      "renderer\n                    .apply { configure(config, context) }",
    );

    const second = patchTableContainerViewKotlin(first.content);
    expect(second.changed).toBe(false);
    expect(second.content).toBe(first.content);
  });

  it("skips redundant post-mount Yoga re-measure when height already matches and stays idempotent", () => {
    const sample = [
      "    if (width > 0) {",
      "      val heightBefore = computeSegmentsTotalHeight()",
      "      layoutSegments()",
      "      val heightAfter = computeSegmentsTotalHeight()",
      "",
      "      if (forceHeight || topologyChanged || heightBefore != heightAfter) {",
      "        MeasurementStore.invalidate(id)",
      "      }",
      "    }",
    ].join("\n");

    const first = patchEnrichedMarkdownKotlin(sample);
    expect(first.changed).toBe(true);
    expect(first.content).toContain("kotlin.math.abs(heightAfter - height.toFloat()) > 1f");

    const second = patchEnrichedMarkdownKotlin(first.content);
    expect(second.changed).toBe(false);
    expect(second.content).toBe(first.content);
  });

  it("leaves unrelated source untouched", () => {
    const unrelated = "class MeasurementStore { fun measure() {} }";
    expect(patchMeasurementStoreKotlin(unrelated)).toEqual({ content: unrelated, changed: false });
    expect(patchTableContainerViewKotlin(unrelated)).toEqual({
      content: unrelated,
      changed: false,
    });
    expect(patchEnrichedMarkdownKotlin(unrelated)).toEqual({ content: unrelated, changed: false });
  });
});
