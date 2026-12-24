import { useEffect, useRef, useState } from "react";
import type { AssetHubMediaType } from "@botvis/contracts";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileArchiveIcon,
  FileTextIcon,
  Maximize2Icon,
  MusicIcon,
  PlayIcon,
  RepeatIcon,
  RotateCcwIcon,
  RotateCwIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import {
  AuthenticatedAudio,
  AuthenticatedImage,
  AuthenticatedVideo,
} from "../components/AuthenticatedMedia.tsx";
import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";

export interface PreviewableMediaItem {
  readonly id: string;
  readonly title: string;
  readonly media_type: AssetHubMediaType;
  readonly mime_type?: string | null | undefined;
  readonly original_filename?: string | null | undefined;
  readonly media_url: string;
  readonly thumbnail_url?: string | null | undefined;
  readonly file_size_bytes?: number | null | undefined;
  readonly width?: number | null | undefined;
  readonly height?: number | null | undefined;
  readonly duration_sec?: number | null | undefined;
  readonly description?: string | null | undefined;
  readonly local_file_path?: string | null | undefined;
  readonly role_label?: string | null | undefined;
}

export type MediaPreviewKind = "image" | "video" | "audio" | "pdf" | "text" | "other";

const VIDEO_EXTS = new Set(["mp4", "mov", "webm", "m4v", "mkv", "avi", "ogv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "opus", "flac"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "avif"]);
const TEXT_EXTS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "csv",
  "tsv",
  "srt",
  "vtt",
  "lrc",
  "xml",
  "yaml",
  "yml",
  "log",
  "html",
  "css",
  "js",
  "ts",
  "py",
]);

function extractExtension(
  item: Pick<PreviewableMediaItem, "original_filename" | "media_url" | "title">,
): string {
  const candidates = [item.original_filename, item.media_url.split("?")[0], item.title];
  for (const raw of candidates) {
    if (!raw) continue;
    const base = raw.split(/[/\\]/).pop() ?? "";
    const idx = base.lastIndexOf(".");
    if (idx > 0 && idx < base.length - 1) {
      return base.slice(idx + 1).toLowerCase();
    }
  }
  return "";
}

export function detectPreviewKind(item: PreviewableMediaItem): MediaPreviewKind {
  const mime = (item.mime_type ?? "").toLowerCase();
  const ext = extractExtension(item);
  if (mime.startsWith("video/") || item.media_type === "video" || VIDEO_EXTS.has(ext)) {
    return "video";
  }
  if (mime.startsWith("audio/") || item.media_type === "audio" || AUDIO_EXTS.has(ext)) {
    return "audio";
  }
  if (mime.startsWith("image/") || item.media_type === "image" || IMAGE_EXTS.has(ext)) {
    return "image";
  }
  if (mime === "application/pdf" || ext === "pdf") {
    return "pdf";
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    TEXT_EXTS.has(ext)
  ) {
    return "text";
  }
  return "other";
}

export function getMediaFormatBadge(item: PreviewableMediaItem): string {
  const ext = extractExtension(item);
  if (ext) return ext.toUpperCase();
  const kind = detectPreviewKind(item);
  return kind.toUpperCase();
}

export function formatMediaBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatMediaDuration(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return "";
  const rounded = Math.round(sec);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export function AssetHubPreviewStage(props: {
  readonly item: PreviewableMediaItem;
  readonly variant?: "inline" | "lightbox";
  readonly autoPlayVideo?: boolean;
  readonly onExpandLightbox?: () => void;
}) {
  const { item, variant = "inline", autoPlayVideo = false, onExpandLightbox } = props;
  const t = useBotvisText();
  const isLightbox = variant === "lightbox";
  const kind = detectPreviewKind(item);
  const formatBadge = getMediaFormatBadge(item);

  return (
    <AssetHubPreviewStageInner
      key={`${item.id}:${item.media_url}:${variant}`}
      item={item}
      kind={kind}
      formatBadge={formatBadge}
      isLightbox={isLightbox}
      autoPlayVideo={autoPlayVideo}
      onExpandLightbox={onExpandLightbox}
      t={t}
    />
  );
}

function AssetHubPreviewStageInner(props: {
  readonly item: PreviewableMediaItem;
  readonly kind: MediaPreviewKind;
  readonly formatBadge: string;
  readonly isLightbox: boolean;
  readonly autoPlayVideo: boolean;
  readonly onExpandLightbox?: (() => void) | undefined;
  readonly t: (en: string, zh: string) => string;
}) {
  const { item, kind, formatBadge, isLightbox, autoPlayVideo, onExpandLightbox, t } = props;
  const api = useBotvisApi();

  // Image state
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });

  // Video / Audio state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [audioLoop, setAudioLoop] = useState(false);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  // Text preview state
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textLoading, setTextLoading] = useState(kind === "text");
  const [textCopied, setTextCopied] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives imperative HTMLMediaElement playback when opening via Play button
  useEffect(() => {
    if (autoPlayVideo && kind === "video" && videoRef.current) {
      void videoRef.current.play().catch(() => {});
    }
  }, [autoPlayVideo, kind]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs imperative playbackRate property on HTMLMediaElement
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [playbackRate]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads plain-text/Markdown file body from local media endpoint
  useEffect(() => {
    if (kind !== "text") return;
    const controller = new AbortController();
    void api
      .fetchMediaText(item.media_url, controller.signal)
      .then((txt) => {
        if (!controller.signal.aborted) {
          setTextContent(
            txt.length > 150_000
              ? `${txt.slice(0, 150_000)}\n\n${t("...(truncated; download original file to view full content)", "...（内容较长已截断，请下载原文件查看完整内容）")}`
              : txt,
          );
          setTextLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setTextContent(null);
          setTextLoading(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [api, kind, item.media_url, t]);

  if (kind === "video") {
    return (
      <div className="flex flex-col overflow-hidden rounded-xl border border-border/80 bg-zinc-950 text-zinc-100">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-zinc-900/90 px-3 py-2 text-[11px]">
          <div className="flex items-center gap-2 font-mono text-zinc-300">
            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white">
              {formatBadge}
            </span>
            <span>
              {t("Video Player", "在线视频播放")}
              {item.duration_sec ? ` · ${formatMediaDuration(item.duration_sec)}` : ""}
              {item.file_size_bytes ? ` · ${formatMediaBytes(item.file_size_bytes)}` : ""}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {SPEED_OPTIONS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => setPlaybackRate(sp)}
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition ${
                  playbackRate === sp
                    ? "bg-primary text-primary-foreground"
                    : "bg-white/10 text-zinc-300 hover:bg-white/20"
                }`}
              >
                {sp}x
              </button>
            ))}
            {onExpandLightbox ? (
              <button
                type="button"
                onClick={() => {
                  videoRef.current?.pause();
                  onExpandLightbox();
                }}
                className="ml-1 inline-flex items-center gap-1 rounded bg-white/15 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-white/25"
              >
                <Maximize2Icon className="size-3" />
                <span>{t("Lightbox", "大屏弹窗")}</span>
              </button>
            ) : null}
          </div>
        </div>

        <div className="relative flex items-center justify-center bg-black">
          {mediaError ? (
            <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
              <div className="text-xs font-medium text-zinc-100">{mediaError}</div>
              <p className="max-w-sm text-[11px] text-zinc-400">
                {t(
                  "This video codec may not be supported by the current WebView. Download to play locally.",
                  "当前浏览器可能不支持该视频编码格式，建议下载到本地播放器查看。",
                )}
              </p>
              <a
                href={item.media_url}
                download={item.original_filename ?? item.title}
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
              >
                <DownloadIcon className="size-3.5" />
                <span>{t("Download Video", "下载视频")}</span>
              </a>
            </div>
          ) : (
            <div className="relative flex w-full items-center justify-center">
              <AuthenticatedVideo
                videoRef={videoRef}
                src={item.media_url}
                firstFrameHint={!autoPlayVideo}
                poster={
                  item.thumbnail_url && item.thumbnail_url !== item.media_url
                    ? item.thumbnail_url
                    : undefined
                }
                controls
                playsInline
                preload="metadata"
                onPlay={() => setVideoPlaying(true)}
                onPause={() => setVideoPlaying(false)}
                onEnded={() => setVideoPlaying(false)}
                onFinalError={() =>
                  setMediaError(t("Failed to load video stream", "视频加载失败或编码不受支持"))
                }
                className={`block w-full bg-black object-contain outline-none ${
                  isLightbox ? "max-h-[76vh]" : "max-h-[380px]"
                }`}
              />
              {!videoPlaying ? (
                <button
                  type="button"
                  onClick={() => void videoRef.current?.play().catch(() => {})}
                  aria-label={t("Play video", "播放视频")}
                  className="pointer-events-auto absolute inset-0 m-auto flex size-14 items-center justify-center rounded-full bg-black/65 text-white shadow-lg ring-1 ring-white/30 backdrop-blur-xs transition hover:scale-105 hover:bg-black/80"
                >
                  <PlayIcon className="ml-0.5 size-6 fill-current" />
                </button>
              ) : null}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (kind === "audio") {
    return (
      <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-border/80 bg-zinc-950 px-6 py-8 text-zinc-100">
        <div className="flex size-16 items-center justify-center rounded-full border border-emerald-400/30 bg-emerald-500/15 text-emerald-300">
          <MusicIcon className="size-7" />
        </div>
        <div className="max-w-md text-center">
          <div className="truncate text-sm font-semibold text-white">{item.title}</div>
          <div className="mt-1 font-mono text-[11px] text-zinc-400">
            {formatBadge}
            {item.duration_sec ? ` · ${formatMediaDuration(item.duration_sec)}` : ""}
            {item.file_size_bytes ? ` · ${formatMediaBytes(item.file_size_bytes)}` : ""}
          </div>
        </div>
        <AuthenticatedAudio
          audioRef={audioRef}
          src={item.media_url}
          controls
          loop={audioLoop}
          preload="metadata"
          className="w-full max-w-lg"
        />
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <button
            type="button"
            onClick={() => setAudioLoop((v) => !v)}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] transition ${
              audioLoop
                ? "bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/40"
                : "bg-white/10 text-zinc-300 hover:bg-white/20"
            }`}
          >
            <RepeatIcon className="size-3" />
            <span>{audioLoop ? t("Looping", "单曲循环中") : t("Loop", "循环")}</span>
          </button>
          {[0.75, 1, 1.25, 1.5, 2].map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => setPlaybackRate(sp)}
              className={`rounded px-2 py-1 font-mono text-[11px] transition ${
                playbackRate === sp
                  ? "bg-primary text-primary-foreground"
                  : "bg-white/10 text-zinc-300 hover:bg-white/20"
              }`}
            >
              {sp}x
            </button>
          ))}
          {onExpandLightbox ? (
            <button
              type="button"
              onClick={onExpandLightbox}
              className="inline-flex items-center gap-1 rounded bg-white/15 px-2 py-1 text-[11px] text-white hover:bg-white/25"
            >
              <Maximize2Icon className="size-3" />
              <span>{t("Lightbox", "独立弹窗")}</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (kind === "image") {
    return (
      <div className="flex flex-col overflow-hidden rounded-xl border border-border/80 bg-zinc-950 text-zinc-100">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-zinc-900/90 px-3 py-2 text-[11px]">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))))}
              className="rounded bg-white/10 p-1 text-zinc-200 hover:bg-white/20"
              aria-label={t("Zoom out", "缩小")}
            >
              <ZoomOutIcon className="size-3.5" />
            </button>
            <span className="min-w-[44px] text-center font-mono text-[11px] text-zinc-300">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(5, Number((z + 0.25).toFixed(2))))}
              className="rounded bg-white/10 p-1 text-zinc-200 hover:bg-white/20"
              aria-label={t("Zoom in", "放大")}
            >
              <ZoomInIcon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setRotation((r) => (r + 90) % 360)}
              className="rounded bg-white/10 p-1 text-zinc-200 hover:bg-white/20"
              aria-label={t("Rotate 90°", "顺时针旋转 90°")}
            >
              <RotateCwIcon className="size-3.5" />
            </button>
            {zoom !== 1 || rotation !== 0 ? (
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setRotation(0);
                  setPan({ x: 0, y: 0 });
                }}
                className="inline-flex items-center gap-1 rounded bg-white/10 px-2 py-1 text-[10px] text-zinc-200 hover:bg-white/20"
              >
                <RotateCcwIcon className="size-3" />
                <span>{t("Reset", "重置")}</span>
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2 font-mono text-zinc-400">
            <span>
              {item.width && item.height ? `${item.width} × ${item.height}` : formatBadge}
              {item.file_size_bytes ? ` · ${formatMediaBytes(item.file_size_bytes)}` : ""}
            </span>
            {onExpandLightbox ? (
              <button
                type="button"
                onClick={onExpandLightbox}
                className="inline-flex items-center gap-1 rounded bg-white/15 px-2 py-0.5 font-sans text-[10px] font-medium text-white hover:bg-white/25"
              >
                <Maximize2Icon className="size-3" />
                <span>{t("Fullscreen", "弹窗查看大图")}</span>
              </button>
            ) : null}
          </div>
        </div>

        <div
          className={`flex items-center justify-center overflow-hidden bg-zinc-950/90 p-3 select-none ${
            zoom > 1
              ? "cursor-grab active:cursor-grabbing"
              : onExpandLightbox
                ? "cursor-zoom-in"
                : ""
          }`}
          onWheel={(e) => {
            if (!isLightbox) return;
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.15 : -0.15;
            setZoom((z) => {
              const next = Math.max(0.25, Math.min(5, Number((z + delta).toFixed(2))));
              if (next <= 1) setPan({ x: 0, y: 0 });
              return next;
            });
          }}
          onPointerDown={(e) => {
            if (zoom <= 1) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            dragOriginRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
          }}
          onPointerMove={(e) => {
            if (!dragging) return;
            setPan({
              x: dragOriginRef.current.panX + (e.clientX - dragOriginRef.current.x),
              y: dragOriginRef.current.panY + (e.clientY - dragOriginRef.current.y),
            });
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onClick={() => {
            if (!isLightbox && zoom === 1 && onExpandLightbox) onExpandLightbox();
          }}
        >
          <AuthenticatedImage
            src={item.media_url}
            alt={item.title}
            draggable={false}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`,
              transition: dragging ? "none" : "transform 0.15s ease",
            }}
            className={`max-w-full rounded object-contain ${
              isLightbox ? "max-h-[76vh]" : "max-h-[360px]"
            }`}
            fallback={
              <div className="flex flex-col items-center gap-2 py-12 text-xs text-zinc-400">
                <span>{t("Failed to load image preview", "图片预览加载失败")}</span>
              </div>
            }
          />
        </div>
      </div>
    );
  }

  if (kind === "pdf") {
    const pdfSrc = `${item.media_url}#toolbar=1&view=FitH`;
    return (
      <div className="flex flex-col overflow-hidden rounded-xl border border-border/80 bg-zinc-950 text-zinc-100">
        <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-zinc-900/90 px-3 py-2 text-[11px]">
          <div className="flex items-center gap-2">
            <FileTextIcon className="size-3.5 text-rose-400" />
            <span className="font-medium text-white">{t("PDF Preview", "PDF 在线预览")}</span>
            {item.file_size_bytes ? (
              <span className="font-mono text-zinc-400">
                {formatMediaBytes(item.file_size_bytes)}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            {onExpandLightbox ? (
              <button
                type="button"
                onClick={onExpandLightbox}
                className="inline-flex items-center gap-1 rounded bg-white/15 px-2 py-0.5 text-[10px] text-white hover:bg-white/25"
              >
                <Maximize2Icon className="size-3" />
                <span>{t("Fullscreen", "弹窗大屏看")}</span>
              </button>
            ) : null}
            <a
              href={item.media_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded bg-white/10 px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-white/20"
            >
              <ExternalLinkIcon className="size-3" />
              <span>{t("New Tab", "新窗口")}</span>
            </a>
          </div>
        </div>
        <iframe
          src={pdfSrc}
          title={item.title}
          sandbox="allow-same-origin allow-downloads"
          className={`w-full border-0 bg-zinc-900 ${isLightbox ? "h-[76vh]" : "h-[380px]"}`}
        />
      </div>
    );
  }

  if (kind === "text") {
    return (
      <div className="flex flex-col overflow-hidden rounded-xl border border-border/80 bg-zinc-950 text-zinc-100">
        <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-zinc-900/90 px-3 py-2 text-[11px]">
          <div className="flex items-center gap-2">
            <FileTextIcon className="size-3.5 text-sky-400" />
            <span className="font-medium text-white">{item.original_filename ?? item.title}</span>
            <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
              {formatBadge}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {textContent ? (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(textContent).then(() => {
                    setTextCopied(true);
                    setTimeout(() => setTextCopied(false), 1500);
                  });
                }}
                className="inline-flex items-center gap-1 rounded bg-white/10 px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-white/20"
              >
                {textCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
                <span>{textCopied ? t("Copied", "已复制") : t("Copy Text", "复制内容")}</span>
              </button>
            ) : null}
            {onExpandLightbox ? (
              <button
                type="button"
                onClick={onExpandLightbox}
                className="inline-flex items-center gap-1 rounded bg-white/15 px-2 py-0.5 text-[10px] text-white hover:bg-white/25"
              >
                <Maximize2Icon className="size-3" />
                <span>{t("Fullscreen", "弹窗查看")}</span>
              </button>
            ) : null}
          </div>
        </div>
        <div
          className={`overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-zinc-200 ${
            isLightbox ? "max-h-[76vh]" : "max-h-[340px]"
          }`}
        >
          {textLoading
            ? t("Loading document...", "正在加载文档内容...")
            : (textContent ??
              t("Unable to load text preview.", "无法在线预览文本内容，请下载查看。"))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border/80 bg-zinc-950 px-6 py-10 text-center text-zinc-100">
      <FileArchiveIcon className="size-10 text-zinc-400" />
      <div className="text-sm font-medium text-white">{item.title}</div>
      <div className="font-mono text-xs text-zinc-400">
        {formatBadge}
        {item.file_size_bytes ? ` · ${formatMediaBytes(item.file_size_bytes)}` : ""}
      </div>
      <a
        href={item.media_url}
        download={item.original_filename ?? item.title}
        className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
      >
        <DownloadIcon className="size-3.5" />
        <span>{t("Download File", "下载原文件")}</span>
      </a>
    </div>
  );
}

export function AssetHubPreviewLightbox(props: {
  readonly items: readonly PreviewableMediaItem[];
  readonly initialIndex: number;
  readonly autoPlayVideo?: boolean;
  readonly onClose: () => void;
}) {
  const { items, initialIndex, autoPlayVideo = false, onClose } = props;
  const t = useBotvisText();
  const [index, setIndex] = useState(() =>
    Math.max(0, Math.min(initialIndex, Math.max(0, items.length - 1))),
  );
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  const clampedIndex = Math.max(0, Math.min(index, Math.max(0, items.length - 1)));
  const item = items[clampedIndex];
  const hasPrev = clampedIndex > 0;
  const hasNext = clampedIndex < items.length - 1;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers global keyboard shortcuts (Esc/ArrowLeft/ArrowRight) while lightbox is open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
      ) {
        return;
      }
      if (e.key === "Escape") {
        if (document.fullscreenElement) return;
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft" && hasPrev) {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === "ArrowRight" && hasNext) {
        e.preventDefault();
        setIndex((i) => Math.min(items.length - 1, i + 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasPrev, hasNext, items.length, onClose]);

  if (!item) return null;

  const formatBadge = getMediaFormatBadge(item);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/82 p-3 backdrop-blur-xs sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-zinc-950 text-zinc-100 shadow-2xl"
      >
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-zinc-900/95 px-4 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="shrink-0 rounded-md border border-white/15 bg-white/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
              {formatBadge}
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-white">{item.title}</div>
              <div className="font-mono text-[11px] text-zinc-400">
                {item.role_label ? `${item.role_label} · ` : ""}
                {item.file_size_bytes ? formatMediaBytes(item.file_size_bytes) : ""}
                {item.width && item.height ? ` · ${item.width}×${item.height}` : ""}
                {item.duration_sec ? ` · ${formatMediaDuration(item.duration_sec)}` : ""}
                {items.length > 1
                  ? ` · ${t(`${clampedIndex + 1} / ${items.length}`, `第 ${clampedIndex + 1} / ${items.length} 个`)}`
                  : ""}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {items.length > 1 ? (
              <div className="mr-1 flex items-center gap-1">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={() => setIndex((i) => Math.max(0, i - 1))}
                  className="inline-flex items-center gap-0.5 rounded-md bg-white/10 px-2 py-1 text-xs text-zinc-200 hover:bg-white/20 disabled:opacity-35"
                >
                  <ChevronLeftIcon className="size-3.5" />
                  <span>{t("Prev", "上一个")}</span>
                </button>
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={() => setIndex((i) => Math.min(items.length - 1, i + 1))}
                  className="inline-flex items-center gap-0.5 rounded-md bg-white/10 px-2 py-1 text-xs text-zinc-200 hover:bg-white/20 disabled:opacity-35"
                >
                  <span>{t("Next", "下一个")}</span>
                  <ChevronRightIcon className="size-3.5" />
                </button>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => {
                const abs = new URL(item.media_url, window.location.origin).href;
                void navigator.clipboard.writeText(abs).then(() => {
                  setCopiedUrl(true);
                  setTimeout(() => setCopiedUrl(false), 1500);
                });
              }}
              className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2.5 py-1 text-xs text-zinc-200 hover:bg-white/20"
            >
              {copiedUrl ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
              <span>{copiedUrl ? t("Copied", "已复制") : t("Copy Link", "复制链接")}</span>
            </button>

            <a
              href={item.media_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2.5 py-1 text-xs text-zinc-200 hover:bg-white/20"
            >
              <ExternalLinkIcon className="size-3.5" />
              <span>{t("Open", "新窗口")}</span>
            </a>

            <a
              href={item.media_url}
              download={item.original_filename ?? item.title}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <DownloadIcon className="size-3.5" />
              <span>{t("Download", "下载")}</span>
            </a>

            <button
              type="button"
              onClick={onClose}
              aria-label={t("Close preview", "关闭预览")}
              className="ml-1 rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <XIcon className="size-4" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          <AssetHubPreviewStage item={item} variant="lightbox" autoPlayVideo={autoPlayVideo} />
        </div>

        {item.description || item.local_file_path ? (
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-zinc-900/90 px-4 py-2.5 text-xs">
            <span className="truncate text-zinc-300">{item.description ?? ""}</span>
            {item.local_file_path ? (
              <div className="flex items-center gap-2">
                <code className="max-w-[420px] truncate font-mono text-[11px] text-zinc-400">
                  {item.local_file_path}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(item.local_file_path ?? "").then(() => {
                      setCopiedPath(true);
                      setTimeout(() => setCopiedPath(false), 1500);
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded bg-white/10 px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-white/20"
                >
                  {copiedPath ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
                  <span>{copiedPath ? t("Copied", "已复制") : t("Copy Path", "复制路径")}</span>
                </button>
              </div>
            ) : null}
          </footer>
        ) : null}
      </div>
    </div>
  );
}
