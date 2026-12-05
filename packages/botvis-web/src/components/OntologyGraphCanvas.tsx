import { useMemo, useRef, useState } from "react";
import { Maximize2Icon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import type {
  OntologyEntityKind,
  OntologyGraphSnapshot,
  OntologyRelationType,
} from "@botvis/contracts";

import { Button } from "~/components/ui/button";

import { BOTVIS_V02_LABELS, useBotvisText } from "../i18n.ts";
import {
  computeNeighborHighlight,
  computeOntologyGraphLayout,
  type OntologyFilterPreset,
} from "./ontologyGraph.logic.ts";

export interface OntologyGraphCanvasProps {
  readonly snapshot: OntologyGraphSnapshot;
  readonly preset: OntologyFilterPreset;
  readonly searchQuery: string;
  readonly selectedEntityId: string | null;
  readonly onSelectEntity: (entityId: string | null) => void;
}

const KIND_ACCENT: Readonly<
  Record<
    OntologyEntityKind,
    { readonly stroke: string; readonly badge: string; readonly glyph: string }
  >
> = {
  product_line: { stroke: "#8b5cf6", badge: "PL", glyph: "◇" },
  bot: { stroke: "#0ea5e9", badge: "BOT", glyph: "●" },
  project: { stroke: "#10b981", badge: "PRJ", glyph: "■" },
  environment: { stroke: "#f59e0b", badge: "ENV", glyph: "▲" },
  conversation: { stroke: "#6366f1", badge: "SES", glyph: "◎" },
  decision: { stroke: "#e11d48", badge: "DEC", glyph: "★" },
  concept: { stroke: "#64748b", badge: "TAG", glyph: "◈" },
};

function truncateLabel(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function OntologyGraphCanvas({
  snapshot,
  preset,
  searchQuery,
  selectedEntityId,
  onSelectEntity,
}: OntologyGraphCanvasProps) {
  const t = useBotvisText();
  const [hoveredEntityId, setHoveredEntityId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const layout = useMemo(
    () => computeOntologyGraphLayout(snapshot, { preset, searchQuery }),
    [snapshot, preset, searchQuery],
  );

  const activeFocusId = hoveredEntityId ?? selectedEntityId;
  const highlight = useMemo(
    () =>
      computeNeighborHighlight(
        layout.edges.map((edge) => edge.relation),
        activeFocusId,
      ),
    [layout.edges, activeFocusId],
  );

  const kindLabel = (kind: OntologyEntityKind) => {
    const pair = BOTVIS_V02_LABELS.ontologyEntityKinds[kind];
    return pair ? t(pair[0], pair[1]) : kind;
  };

  const relationLabel = (type: OntologyRelationType, customLabel?: string) => {
    if (customLabel?.trim()) return customLabel.trim();
    const pair = BOTVIS_V02_LABELS.ontologyRelationTypes[type];
    return pair ? t(pair[0], pair[1]) : type;
  };

  const handleZoomBy = (delta: number) => {
    setZoom((prev) => Math.max(0.45, Math.min(2.2, Number((prev + delta).toFixed(2)))));
  };

  const handleFit = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleWheel = (event: React.WheelEvent<SVGSVGElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    handleZoomBy(event.deltaY < 0 ? 0.12 : -0.12);
  };

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest("[data-ontology-node='true']")) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current) return;
    const dx = event.clientX - dragRef.current.startX;
    const dy = event.clientY - dragRef.current.startY;
    setPan({ x: dragRef.current.originX + dx, y: dragRef.current.originY + dy });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  if (layout.nodes.length === 0) {
    return (
      <div className="flex min-h-[420px] flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
        <p className="font-medium text-foreground">
          {t("No ontology entities match the current filter.", "当前筛选条件下暂无本体实体节点。")}
        </p>
        <p>
          {t(
            "Run Auto-Discover Project Relations or create an entity to build your knowledge graph.",
            "可点击「自动发现项目关系」或新建实体来构建跨项目知识图谱。",
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-[480px] flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      {/* Top-right Zoom & Fit controls */}
      <div className="absolute top-3 right-3 z-10 flex items-center gap-1 rounded-lg border border-border bg-background/90 p-1 shadow-xs backdrop-blur-xs">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t("Zoom out", "缩小")}
          onClick={() => handleZoomBy(-0.15)}
        >
          <ZoomOutIcon className="size-3.5" />
        </Button>
        <span className="min-w-10 text-center font-mono text-[11px] tabular-nums text-muted-foreground">
          {Math.round(zoom * 100)}%
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t("Zoom in", "放大")}
          onClick={() => handleZoomBy(0.15)}
        >
          <ZoomInIcon className="size-3.5" />
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label={t("Fit graph", "自适应居中")}
          onClick={handleFit}
        >
          <Maximize2Icon className="size-3" />
          <span>{t("Fit", "适应")}</span>
        </Button>
      </div>

      {/* Bottom-left Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/90 px-2.5 py-1.5 text-[11px] text-muted-foreground backdrop-blur-xs">
        {layout.lanes.map((lane) => {
          const accent = KIND_ACCENT[lane.kind];
          return (
            <span key={lane.kind} className="inline-flex items-center gap-1">
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: accent.stroke }}
                aria-hidden="true"
              />
              <span>{kindLabel(lane.kind)}</span>
              <span className="font-mono text-[10px] opacity-75">({lane.count})</span>
            </span>
          );
        })}
      </div>

      <svg
        role="img"
        aria-label={t("Ontology knowledge graph", "知识本体关系图谱")}
        className="h-full min-h-[480px] w-full cursor-grab select-none active:cursor-grabbing"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onClick={(event) => {
          const target = event.target as Element | null;
          if (!target?.closest("[data-ontology-node='true']")) {
            onSelectEntity(null);
          }
        }}
      >
        <defs>
          <marker
            id="botvis-onto-arrow"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--muted-foreground)" opacity="0.6" />
          </marker>
          <marker
            id="botvis-onto-arrow-active"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--foreground)" />
          </marker>
        </defs>

        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* Subtle lane headers */}
          {layout.lanes.map((lane) => {
            const accent = KIND_ACCENT[lane.kind];
            return (
              <g key={lane.kind}>
                <rect
                  x={lane.x - 10}
                  y={16}
                  width={lane.width + 20}
                  height={layout.height - 32}
                  rx={12}
                  fill="var(--muted)"
                  opacity={0.18}
                />
                <text
                  x={lane.x + 2}
                  y={38}
                  fill="var(--muted-foreground)"
                  fontSize={11}
                  fontWeight={600}
                >
                  {`${accent.glyph} ${kindLabel(lane.kind)} (${lane.count})`}
                </text>
              </g>
            );
          })}

          {/* Edges */}
          {layout.edges.map((edge) => {
            const isHighlighted =
              activeFocusId !== null && highlight.relationIds.has(edge.relation.id);
            const isDimmed = activeFocusId !== null && !isHighlighted;
            const relText = truncateLabel(
              relationLabel(edge.relation.relationType, edge.relation.label),
              18,
            );
            return (
              <g key={edge.relation.id} opacity={isDimmed ? 0.18 : 1}>
                <path
                  d={edge.path}
                  fill="none"
                  stroke={isHighlighted ? "var(--foreground)" : "var(--border)"}
                  strokeWidth={isHighlighted ? 2 : 1.35}
                  strokeDasharray={edge.relation.origin === "inferred" ? "4 3" : undefined}
                  markerEnd={
                    isHighlighted ? "url(#botvis-onto-arrow-active)" : "url(#botvis-onto-arrow)"
                  }
                />
                <g transform={`translate(${edge.labelX}, ${edge.labelY})`}>
                  <rect
                    x={-Math.max(32, relText.length * 3.8 + 8)}
                    y={-9}
                    width={Math.max(64, relText.length * 7.6 + 16)}
                    height={16}
                    rx={5}
                    fill="var(--background)"
                    stroke={isHighlighted ? "var(--foreground)" : "var(--border)"}
                    strokeWidth={0.75}
                    opacity={0.94}
                  />
                  <text
                    x={0}
                    y={2.5}
                    textAnchor="middle"
                    fill={isHighlighted ? "var(--foreground)" : "var(--muted-foreground)"}
                    fontSize={9.5}
                    fontWeight={isHighlighted ? 600 : 500}
                  >
                    {relText}
                  </text>
                </g>
              </g>
            );
          })}

          {/* Nodes */}
          {layout.nodes.map((node) => {
            const accent = KIND_ACCENT[node.entity.kind];
            const isSelected = selectedEntityId === node.entity.id;
            const isHovered = hoveredEntityId === node.entity.id;
            const isNeighbor = activeFocusId !== null && highlight.nodeIds.has(node.entity.id);
            const isDimmed = activeFocusId !== null && !isNeighbor;
            const memoryBadgeText =
              node.memoryCount > 0
                ? t(`${node.memoryCount} mem`, `${node.memoryCount} 记忆`)
                : null;

            return (
              <g
                key={node.entity.id}
                data-ontology-node="true"
                transform={`translate(${node.x}, ${node.y})`}
                opacity={isDimmed ? 0.28 : 1}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredEntityId(node.entity.id)}
                onMouseLeave={() =>
                  setHoveredEntityId((prev) => (prev === node.entity.id ? null : prev))
                }
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectEntity(node.entity.id);
                }}
              >
                <rect
                  x={0}
                  y={0}
                  width={node.width}
                  height={node.height}
                  rx={10}
                  fill="var(--background)"
                  stroke={
                    isSelected || isHovered || node.matchedSearch ? accent.stroke : "var(--border)"
                  }
                  strokeWidth={isSelected ? 2.2 : isHovered || node.matchedSearch ? 1.8 : 1.1}
                />
                {/* Left semantic accent bar */}
                <rect x={0} y={6} width={4} height={node.height - 12} rx={2} fill={accent.stroke} />
                {/* Entity kind code */}
                <text
                  x={12}
                  y={18}
                  fill={accent.stroke}
                  fontSize={9.5}
                  fontWeight={700}
                  letterSpacing="0.04em"
                >
                  {accent.badge}
                </text>
                {/* Memory count pill */}
                {memoryBadgeText ? (
                  <g transform={`translate(${node.width - 54}, 6)`}>
                    <rect
                      x={0}
                      y={0}
                      width={46}
                      height={16}
                      rx={8}
                      fill="var(--muted)"
                      stroke="var(--border)"
                      strokeWidth={0.75}
                    />
                    <text
                      x={23}
                      y={11}
                      textAnchor="middle"
                      fill="var(--foreground)"
                      fontSize={9}
                      fontWeight={600}
                    >
                      {memoryBadgeText}
                    </text>
                  </g>
                ) : null}
                {/* Entity name */}
                <text x={12} y={37} fill="var(--foreground)" fontSize={12} fontWeight={600}>
                  {truncateLabel(node.entity.name, 20)}
                </text>
                {/* Entity summary / origin */}
                <text x={12} y={53} fill="var(--muted-foreground)" fontSize={10}>
                  {truncateLabel(
                    node.entity.summary.trim() ||
                      t(
                        BOTVIS_V02_LABELS.ontologyOrigins[node.entity.origin][0],
                        BOTVIS_V02_LABELS.ontologyOrigins[node.entity.origin][1],
                      ),
                    24,
                  )}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
