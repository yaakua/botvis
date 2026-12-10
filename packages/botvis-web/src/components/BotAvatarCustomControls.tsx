import { useMemo, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClipboardPasteIcon,
  Code2Icon,
  CopyIcon,
  RotateCcwIcon,
  SparklesIcon,
  UploadIcon,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { readTextFromClipboard, useCopyToClipboard } from "~/hooks/useCopyToClipboard";

import { getCustomBotAvatarMimeType } from "../botAvatar.ts";
import {
  CUSTOM_AVATAR_ACCEPT,
  buildBotAvatarPrompts,
  processCustomBotAvatarFile,
  processCustomBotAvatarSvgText,
  type CustomAvatarPromptMode,
  type ProcessedCustomBotAvatar,
} from "../customBotAvatar.ts";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";

export interface BotAvatarCustomControlsProps {
  readonly customAvatarUrl: string | null;
  readonly customAvatarAnimated?: boolean | undefined;
  readonly botName?: string | undefined;
  readonly description?: string | undefined;
  readonly compact?: boolean | undefined;
  readonly uploadError?: string | null | undefined;
  readonly onUploadErrorChange?: ((message: string | null) => void) | undefined;
  readonly onApplyCustomAvatar: (result: ProcessedCustomBotAvatar) => void;
  readonly onResetToBuiltIn: () => void;
}

function formatAvatarMimeBadge(mimeType: string | null, animated: boolean | undefined): string {
  if (mimeType === "image/gif") return "GIF";
  if (mimeType === "image/svg+xml") return animated ? "SVG · Animated" : "SVG";
  if (mimeType === "image/webp") return animated ? "WebP · Animated" : "WebP";
  if (mimeType === "image/png") return animated ? "APNG" : "PNG";
  if (mimeType === "image/jpeg") return "JPG";
  return "Custom";
}

export function BotAvatarCustomControls({
  customAvatarUrl,
  customAvatarAnimated,
  botName,
  description,
  compact = false,
  uploadError,
  onUploadErrorChange,
  onApplyCustomAvatar,
  onResetToBuiltIn,
}: BotAvatarCustomControlsProps) {
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [processing, setProcessing] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [svgPasteOpen, setSvgPasteOpen] = useState(false);
  const [svgDraft, setSvgDraft] = useState("");
  const [promptMode, setPromptMode] = useState<CustomAvatarPromptMode>("animated_svg");
  const [localError, setLocalError] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1800,
    onError: () => {
      const msg = t(
        "Could not access clipboard. Select and copy the prompt manually.",
        "无法访问剪贴板，请手动选中上方提示词复制。",
      );
      setLocalError(msg);
      onUploadErrorChange?.(msg);
    },
  });

  const effectiveError = uploadError ?? localError;

  const prompts = useMemo(
    () =>
      buildBotAvatarPrompts({
        botName,
        description,
        locale,
      }),
    [botName, description, locale],
  );

  const activePrompt = prompts.find((item) => item.mode === promptMode) ?? prompts[0]!;
  const mimeType = getCustomBotAvatarMimeType(customAvatarUrl);
  const formatBadge = customAvatarUrl
    ? formatAvatarMimeBadge(mimeType, customAvatarAnimated)
    : null;

  const setError = (message: string | null) => {
    setLocalError(message);
    onUploadErrorChange?.(message);
  };

  const handleFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    setProcessing(true);
    setError(null);
    try {
      const processed = await processCustomBotAvatarFile(file, locale);
      onApplyCustomAvatar(processed);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to process custom icon.", "处理自定义图标失败。"),
      );
    } finally {
      setProcessing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleCopyPrompt = () => {
    setError(null);
    copyToClipboard(activePrompt.prompt, undefined);
  };

  const applySvgText = (rawText: string) => {
    setError(null);
    try {
      const processed = processCustomBotAvatarSvgText(rawText, locale);
      onApplyCustomAvatar(processed);
      setSvgDraft("");
      setSvgPasteOpen(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to parse SVG code.", "解析 SVG 代码失败。"),
      );
    }
  };

  const handlePasteSvgFromClipboard = async () => {
    setError(null);
    try {
      const text = await readTextFromClipboard();
      if (!text.trim()) {
        setError(t("Clipboard is empty.", "剪贴板为空，请先复制 AI 生成的 SVG 代码。"));
        return;
      }
      setSvgDraft(text);
      applySvgText(text);
    } catch {
      setError(
        t(
          "Could not read clipboard automatically. Paste your SVG code into the box below.",
          "无法自动读取剪贴板，请直接按快捷键粘贴到下方输入框。",
        ),
      );
    }
  };

  return (
    <div className={compact ? "space-y-2.5" : "w-full space-y-2.5 border-t border-border/60 pt-3"}>
      <input
        ref={fileInputRef}
        type="file"
        accept={CUSTOM_AVATAR_ACCEPT}
        className="hidden"
        data-testid="botvis-avatar-file-input"
        onChange={(event) => {
          void handleFileSelected(event.target.files?.[0]);
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant={customAvatarUrl ? "secondary" : "outline"}
            disabled={processing}
            data-testid="botvis-avatar-upload-button"
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon className="size-3" />
            <span>
              {processing
                ? t("Processing...", "处理中...")
                : customAvatarUrl
                  ? t("Replace Icon", "替换图标")
                  : t("Upload Custom Icon", "上传自定义图标")}
            </span>
          </Button>

          <Button
            type="button"
            size="xs"
            variant={svgPasteOpen ? "secondary" : "outline"}
            disabled={processing}
            data-testid="botvis-avatar-paste-svg-toggle"
            onClick={() => {
              setError(null);
              setSvgPasteOpen((prev) => {
                const next = !prev;
                if (next) setPromptOpen(false);
                return next;
              });
            }}
          >
            <Code2Icon className="size-3" />
            <span>{t("Paste SVG", "粘贴 SVG")}</span>
          </Button>

          {customAvatarUrl ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="botvis-avatar-reset-button"
                onClick={() => {
                  setError(null);
                  onResetToBuiltIn();
                }}
              >
                <RotateCcwIcon className="size-3" />
                <span>{t("Use Built-in", "恢复内置")}</span>
              </Button>
              {formatBadge ? (
                <span className="inline-flex items-center rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {formatBadge}
                </span>
              ) : null}
            </>
          ) : null}
        </div>

        <Button
          type="button"
          size="xs"
          variant={promptOpen ? "secondary" : "ghost"}
          data-testid="botvis-avatar-prompt-toggle"
          onClick={() => {
            setPromptOpen((prev) => {
              const next = !prev;
              if (next) setSvgPasteOpen(false);
              return next;
            });
          }}
        >
          <SparklesIcon className="size-3" />
          <span>{t("AI Icon Prompt", "AI 生成规范提示词")}</span>
          {svgPasteOpen ? (
            <div
              data-testid="botvis-avatar-svg-paste-panel"
              className="space-y-2 rounded-lg border border-border/80 bg-muted/35 p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-foreground">
                  {t("Paste AI-generated SVG code", "直接粘贴 AI 生成的 SVG 代码")}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="botvis-avatar-read-clipboard-svg"
                  onClick={() => void handlePasteSvgFromClipboard()}
                >
                  <ClipboardPasteIcon className="size-3" />
                  <span>{t("Paste from Clipboard", "从剪贴板导入")}</span>
                </Button>
              </div>
              <Textarea
                rows={4}
                value={svgDraft}
                onChange={(event) => {
                  setSvgDraft(event.target.value);
                  if (effectiveError) setError(null);
                }}
                placeholder={t(
                  "Paste <svg>...</svg> code here (Markdown code blocks from AI replies are extracted automatically)...",
                  "粘贴 <svg>...</svg> 代码（支持直接粘贴整段含 Markdown 代码块的 AI 回复，会自动提取）...",
                )}
                className="font-mono text-[11px] leading-relaxed"
                data-testid="botvis-avatar-svg-textarea"
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setSvgPasteOpen(false);
                    setError(null);
                  }}
                >
                  {t("Cancel", "取消")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={!svgDraft.trim()}
                  data-testid="botvis-avatar-apply-svg"
                  onClick={() => applySvgText(svgDraft)}
                >
                  <CheckIcon className="size-3" />
                  <span>{t("Apply SVG", "应用 SVG")}</span>
                </Button>
              </div>
            </div>
          ) : null}

          {promptOpen ? (
            <ChevronUpIcon className="size-3" />
          ) : (
            <ChevronDownIcon className="size-3" />
          )}
        </Button>
      </div>

      {effectiveError ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11px] text-destructive-foreground"
        >
          {effectiveError}
        </div>
      ) : null}

      {svgPasteOpen ? (
        <div
          data-testid="botvis-avatar-svg-paste-panel"
          className="space-y-2 rounded-lg border border-border/80 bg-muted/35 p-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-foreground">
              {t("Paste AI-generated SVG code", "直接粘贴 AI 生成的 SVG 代码")}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="botvis-avatar-read-clipboard-svg"
              onClick={() => void handlePasteSvgFromClipboard()}
            >
              <ClipboardPasteIcon className="size-3" />
              <span>{t("Paste from Clipboard", "从剪贴板导入")}</span>
            </Button>
          </div>
          <Textarea
            rows={4}
            value={svgDraft}
            onChange={(event) => {
              setSvgDraft(event.target.value);
              if (effectiveError) setError(null);
            }}
            placeholder={t(
              "Paste <svg>...</svg> code here (Markdown code blocks from AI replies are extracted automatically)...",
              "粘贴 <svg>...</svg> 代码（支持直接粘贴整段含 Markdown 代码块的 AI 回复，会自动提取）...",
            )}
            className="font-mono text-[11px] leading-relaxed"
            data-testid="botvis-avatar-svg-textarea"
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setSvgPasteOpen(false);
                setError(null);
              }}
            >
              {t("Cancel", "取消")}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={!svgDraft.trim()}
              data-testid="botvis-avatar-apply-svg"
              onClick={() => applySvgText(svgDraft)}
            >
              <CheckIcon className="size-3" />
              <span>{t("Apply SVG", "应用 SVG")}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {promptOpen ? (
        <div
          data-testid="botvis-avatar-prompt-panel"
          className="space-y-2.5 rounded-lg border border-border/80 bg-muted/35 p-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {prompts.map((item) => {
                const active = item.mode === activePrompt.mode;
                return (
                  <button
                    key={item.mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPromptMode(item.mode)}
                    className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "bg-foreground text-background shadow-xs"
                        : "bg-background/80 text-muted-foreground hover:bg-background hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="botvis-avatar-copy-prompt"
              onClick={handleCopyPrompt}
            >
              {isCopied ? (
                <>
                  <CheckIcon className="size-3 text-emerald-500" />
                  <span>{t("Copied", "已复制")}</span>
                </>
              ) : (
                <>
                  <CopyIcon className="size-3" />
                  <span>{t("Copy Prompt", "复制提示词")}</span>
                </>
              )}
            </Button>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {activePrompt.summary}
          </p>

          <div className="flex flex-wrap gap-1">
            {activePrompt.specs.map((spec) => (
              <span
                key={spec}
                className="rounded-md border border-border/70 bg-background/80 px-1.5 py-0.5 text-[10px] text-muted-foreground"
              >
                {spec}
              </span>
            ))}
          </div>

          <pre className="max-h-48 overflow-y-auto rounded-md border border-border/70 bg-background p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-foreground/90 select-all">
            {activePrompt.prompt}
          </pre>

          <p className="text-[11px] text-muted-foreground">
            {t(
              "Supports PNG, WebP, JPG, GIF, APNG, and self-contained animated SVG. You can also drag and drop an image directly onto the preview above.",
              "支持 PNG / WebP / JPG / GIF / APNG 及纯内联动态 SVG；也可以直接将图片拖到上方头像预览区替换。",
            )}
          </p>
        </div>
      ) : null}
    </div>
  );
}
