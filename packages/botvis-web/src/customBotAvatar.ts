import type { BotvisLocale } from "./i18n.ts";

export const CUSTOM_AVATAR_ACCEPT =
  "image/png,image/webp,image/gif,image/jpeg,image/svg+xml,.png,.apng,.webp,.gif,.jpg,.jpeg,.svg";

export const MAX_STATIC_RASTER_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB input before resize
export const MAX_ANIMATED_RASTER_UPLOAD_BYTES = 1_500_000; // 1.5 MB preserved animated bytes
export const MAX_SVG_UPLOAD_BYTES = 256 * 1024; // 256 KiB SVG
export const STATIC_AVATAR_OUTPUT_SIZE = 256;

export type CustomAvatarPromptMode = "animated_svg" | "static_image" | "animated_raster";

export interface BotAvatarPromptSpec {
  readonly mode: CustomAvatarPromptMode;
  readonly label: string;
  readonly badge: string;
  readonly summary: string;
  readonly specs: ReadonlyArray<string>;
  readonly prompt: string;
}

export interface ProcessedCustomBotAvatar {
  readonly dataUrl: string;
  readonly mimeType: string;
  readonly animated: boolean;
  readonly byteSize: number;
}

export function hashAvatarKey(avatar: string | null | undefined): string {
  if (!avatar) return "";
  if (avatar.length <= 96) return avatar;
  let h1 = 2166136261;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < avatar.length; i += 1) {
    const ch = avatar.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 16777619);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 2246822519);
  }
  return `custom:${avatar.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  if (start < 0 || start + length > bytes.length) return "";
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i]!);
  }
  return out;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  if (offset + 4 > bytes.length) return 0;
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  if (offset + 4 > bytes.length) return 0;
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

/** Checks if a PNG binary buffer contains an APNG `acTL` chunk before `IDAT`. */
export function isAnimatedPngBuffer(bytes: Uint8Array): boolean {
  if (bytes.length < 33) return false;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return false;
  }
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = readAscii(bytes, offset + 4, 4);
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") return false;
    const nextOffset = offset + 12 + length;
    if (nextOffset <= offset || nextOffset > bytes.length) return false;
    offset = nextOffset;
  }
  return false;
}

/** Checks if a WebP binary buffer has the VP8X animation flag or an `ANIM` chunk. */
export function isAnimatedWebpBuffer(bytes: Uint8Array): boolean {
  if (bytes.length < 21) return false;
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WEBP") {
    return false;
  }
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunkType = readAscii(bytes, offset, 4);
    const chunkSize = readUint32LE(bytes, offset + 4);
    if (chunkType === "ANIM") return true;
    if (chunkType === "VP8X" && offset + 9 <= bytes.length) {
      const flags = bytes[offset + 8]!;
      if ((flags & 0x02) !== 0) return true;
    }
    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = offset + 8 + paddedSize;
    if (nextOffset <= offset || nextOffset > bytes.length) return false;
    offset = nextOffset;
  }
  return false;
}

/** Checks if a GIF binary buffer starts with a valid GIF87a/GIF89a header. */
export function isGifBuffer(bytes: Uint8Array): boolean {
  const header = readAscii(bytes, 0, 6);
  return header === "GIF87a" || header === "GIF89a";
}

export function isAnimatedSvgMarkup(markup: string): boolean {
  return /@keyframes\b|<animate(?:Transform|Motion|Color)?\b|<set\b/i.test(markup);
}

const UNSAFE_SVG_PATTERNS: ReadonlyArray<RegExp> = [
  /<script\b/i,
  /<foreignObject\b/i,
  /<iframe\b/i,
  /<object\b/i,
  /<embed\b/i,
  /\bon[a-z]+\s*=/i,
  /(?:javascript|vbscript)\s*:/i,
  /(?:xlink:href|href|src)\s*=\s*["']\s*(?:https?:|\/\/)/i,
  /url\(\s*["']?\s*(?:https?:|\/\/)/i,
  /@import\b/i,
];

export function validateSvgMarkup(
  markup: string,
  locale: BotvisLocale = "en",
):
  | { readonly ok: true; readonly animated: boolean }
  | { readonly ok: false; readonly error: string } {
  const trimmed = markup.trim();
  if (!/<svg\b[\s\S]*<\/svg>\s*$/i.test(trimmed)) {
    return {
      ok: false,
      error:
        locale === "zh"
          ? "SVG 文件格式无效，请确认包含完整的 <svg> 标签。"
          : "Invalid SVG file. Make sure it contains a complete <svg> root element.",
    };
  }
  for (const pattern of UNSAFE_SVG_PATTERNS) {
    if (pattern.test(trimmed)) {
      return {
        ok: false,
        error:
          locale === "zh"
            ? "SVG 包含不安全内容（如脚本、事件属性或外链资源），请使用纯内联矢量和 CSS/SMIL 动画。"
            : "SVG contains disallowed content (scripts, event handlers, or external URLs). Use self-contained vector shapes and CSS/SMIL animation only.",
      };
    }
  }
  return { ok: true, animated: isAnimatedSvgMarkup(trimmed) };
}

/**
 * Extracts a standalone `<svg>...</svg>` block from raw text (including Markdown code fences
 * or AI chat responses that include commentary around the SVG), validates it, and encodes it
 * as a base64 data URL.
 */
export function processCustomBotAvatarSvgText(
  rawText: string,
  locale: BotvisLocale = "en",
): ProcessedCustomBotAvatar {
  const match = /<svg\b[\s\S]*?<\/svg>/i.exec(rawText);
  const svgMarkup = match ? match[0].trim() : rawText.trim();
  const encoded = new TextEncoder().encode(svgMarkup);
  if (encoded.byteLength > MAX_SVG_UPLOAD_BYTES) {
    throw new Error(
      locale === "zh"
        ? "SVG 代码体积超过 256 KB 上限，请精简路径后重试。"
        : "SVG code exceeds the 256 KB limit. Simplify paths and try again.",
    );
  }
  const validation = validateSvgMarkup(svgMarkup, locale);
  if (!validation.ok) {
    throw new Error(validation.error);
  }
  return {
    dataUrl: `data:image/svg+xml;base64,${bytesToBase64(encoded)}`,
    mimeType: "image/svg+xml",
    animated: validation.animated,
    byteSize: encoded.byteLength,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function inferAvatarMimeType(file: Pick<File, "type" | "name">): string | null {
  const rawType = file.type.toLowerCase().trim();
  if (
    rawType === "image/png" ||
    rawType === "image/apng" ||
    rawType === "image/webp" ||
    rawType === "image/gif" ||
    rawType === "image/jpeg" ||
    rawType === "image/jpg" ||
    rawType === "image/svg+xml"
  ) {
    if (rawType === "image/jpg") return "image/jpeg";
    if (rawType === "image/apng") return "image/png";
    return rawType;
  }
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith(".png") || lowerName.endsWith(".apng")) return "image/png";
  if (lowerName.endsWith(".webp")) return "image/webp";
  if (lowerName.endsWith(".gif")) return "image/gif";
  if (lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")) return "image/jpeg";
  if (lowerName.endsWith(".svg")) return "image/svg+xml";
  return null;
}

function loadBitmapFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to decode image"));
    };
    img.src = url;
  });
}

async function compressStaticRasterToDataUrl(
  bytes: Uint8Array,
  mimeType: string,
  locale: BotvisLocale,
): Promise<{ readonly dataUrl: string; readonly mimeType: string; readonly byteSize: number }> {
  const blob = new Blob([bytes as BlobPart], { type: mimeType });
  const img = await loadBitmapFromBlob(blob).catch(() => {
    throw new Error(
      locale === "zh"
        ? "无法解析该图片文件，请尝试 PNG、WebP、GIF 或 SVG。"
        : "Could not decode this image file. Try PNG, WebP, GIF, or SVG.",
    );
  });

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (width <= 0 || height <= 0) {
    throw new Error(
      locale === "zh" ? "图片尺寸无效，请重新选择图片。" : "Image has invalid dimensions.",
    );
  }

  const canvas = document.createElement("canvas");
  canvas.width = STATIC_AVATAR_OUTPUT_SIZE;
  canvas.height = STATIC_AVATAR_OUTPUT_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    const fallbackDataUrl = `data:${mimeType};base64,${bytesToBase64(bytes)}`;
    return { dataUrl: fallbackDataUrl, mimeType, byteSize: bytes.byteLength };
  }

  ctx.clearRect(0, 0, STATIC_AVATAR_OUTPUT_SIZE, STATIC_AVATAR_OUTPUT_SIZE);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // Contain inside square canvas so transparent mascots keep their natural silhouette without cropping.
  const scale = Math.min(STATIC_AVATAR_OUTPUT_SIZE / width, STATIC_AVATAR_OUTPUT_SIZE / height);
  const drawWidth = Math.round(width * scale);
  const drawHeight = Math.round(height * scale);
  const dx = Math.round((STATIC_AVATAR_OUTPUT_SIZE - drawWidth) / 2);
  const dy = Math.round((STATIC_AVATAR_OUTPUT_SIZE - drawHeight) / 2);
  ctx.drawImage(img, dx, dy, drawWidth, drawHeight);

  const webpDataUrl = canvas.toDataURL("image/webp", 0.9);
  if (webpDataUrl.startsWith("data:image/webp;base64,")) {
    const base64Len = webpDataUrl.length - "data:image/webp;base64,".length;
    return {
      dataUrl: webpDataUrl,
      mimeType: "image/webp",
      byteSize: Math.floor((base64Len * 3) / 4),
    };
  }

  const pngDataUrl = canvas.toDataURL("image/png");
  const base64Len = pngDataUrl.length - "data:image/png;base64,".length;
  return {
    dataUrl: pngDataUrl,
    mimeType: "image/png",
    byteSize: Math.floor((base64Len * 3) / 4),
  };
}

export async function processCustomBotAvatarFile(
  file: File,
  locale: BotvisLocale = "en",
): Promise<ProcessedCustomBotAvatar> {
  const mimeType = inferAvatarMimeType(file);
  if (!mimeType) {
    throw new Error(
      locale === "zh"
        ? "不支持的文件格式。请上传 PNG、WebP、JPG、GIF、APNG 或 SVG。"
        : "Unsupported file format. Please upload PNG, WebP, JPG, GIF, APNG, or SVG.",
    );
  }

  if (mimeType === "image/svg+xml") {
    if (file.size > MAX_SVG_UPLOAD_BYTES) {
      throw new Error(
        locale === "zh"
          ? "SVG 文件过大（上限 256 KB），请精简路径后重试。"
          : "SVG file is too large (limit 256 KB). Simplify paths and try again.",
      );
    }
    const text = await file.text();
    const validation = validateSvgMarkup(text, locale);
    if (!validation.ok) {
      throw new Error(validation.error);
    }
    const encoded = new TextEncoder().encode(text.trim());
    return {
      dataUrl: `data:image/svg+xml;base64,${bytesToBase64(encoded)}`,
      mimeType: "image/svg+xml",
      animated: validation.animated,
      byteSize: encoded.byteLength,
    };
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  const isAnimated =
    (mimeType === "image/gif" && isGifBuffer(bytes)) ||
    (mimeType === "image/webp" && isAnimatedWebpBuffer(bytes)) ||
    (mimeType === "image/png" && isAnimatedPngBuffer(bytes));

  if (isAnimated) {
    if (bytes.byteLength > MAX_ANIMATED_RASTER_UPLOAD_BYTES) {
      const sizeMb = (bytes.byteLength / (1024 * 1024)).toFixed(2);
      throw new Error(
        locale === "zh"
          ? `动态图体积为 ${sizeMb} MB，超出 1.5 MB 上限。建议导出为 256×256、12-15 fps、2-3 秒循环的 GIF 或动态 WebP。`
          : `Animated image is ${sizeMb} MB, exceeding the 1.5 MB limit. Export as a 256x256, 12-15 fps, 2-3s looping GIF or animated WebP.`,
      );
    }
    return {
      dataUrl: `data:${mimeType};base64,${bytesToBase64(bytes)}`,
      mimeType,
      animated: true,
      byteSize: bytes.byteLength,
    };
  }

  if (bytes.byteLength > MAX_STATIC_RASTER_UPLOAD_BYTES) {
    throw new Error(
      locale === "zh"
        ? "静态图片文件超过 5 MB 上限，请压缩后再上传。"
        : "Static image exceeds the 5 MB limit. Compress it and try again.",
    );
  }

  const compressed = await compressStaticRasterToDataUrl(bytes, mimeType, locale);
  return {
    dataUrl: compressed.dataUrl,
    mimeType: compressed.mimeType,
    animated: false,
    byteSize: compressed.byteSize,
  };
}

export function buildBotAvatarPrompts(options: {
  readonly botName?: string | undefined;
  readonly description?: string | undefined;
  readonly locale: BotvisLocale;
}): ReadonlyArray<BotAvatarPromptSpec> {
  const { locale } = options;
  const trimmedName = options.botName?.trim() ?? "";
  const trimmedDesc = options.description?.trim() ?? "";

  const subjectZh =
    trimmedName || trimmedDesc
      ? [trimmedName, trimmedDesc].filter(Boolean).join("，")
      : "[在这里描述你的 Bot 形象，例如：戴着橙色耳机、眼神灵动的迷你机械橘猫]";
  const subjectEn =
    trimmedName || trimmedDesc
      ? [trimmedName, trimmedDesc].filter(Boolean).join(", ")
      : "[Describe your Bot character here, e.g., a friendly mini robotic tabby cat wearing orange headphones]";

  if (locale === "zh") {
    return [
      {
        mode: "animated_svg",
        label: "动态 SVG（推荐）",
        badge: "AI 直接写代码",
        summary:
          "直接发给 Claude / ChatGPT / Gemini 生成独立 .svg 代码，点「粘贴 SVG」直接粘入或保存上传即可，超清无损且自带流畅动效。",
        specs: ["1:1 正方形", "viewBox 128×128", "透明背景", "纯 CSS/SMIL 动效", "≤ 256 KB"],
        prompt: `请为我的 Bot 生成一个独立的动态 SVG 图标文件（直接输出完整 .svg 代码，方便我保存为 bot-icon.svg 上传）：

【角色主题】
${subjectZh}

【视觉与尺寸规范】
1. 画布：1:1 正方形，xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"，背景完全透明（不要画底板或边框）。
2. 构图与安全边距：主体居中绘制在 x: 16..112、y: 16..112 区域内（四周保留约 12% 留白），避免在侧边栏被裁切，也给右下角状态徽章留出呼吸空间。
3. 风格与可读性：简洁圆润的现代 App 吉祥物风格，轮廓清晰、五官和主体对比度明确，同时适配浅色与深色主题界面（外轮廓避免纯白或纯黑融进背景），确保缩小到 24px 时依然一眼可辨。
4. 质感细节：使用少量柔和线性/径向渐变与高光，保持清爽高级感，不要出现任何文字或水印。

【动态效果规范】
1. 在 <svg> 内部使用纯 <style> CSS @keyframes 或 SMIL <animate> / <animateTransform> 实现无缝循环的微动效。
2. 推荐动效组合：身体轻柔悬浮呼吸（3.5s-4.5s，上下幅度 2-4px）、自然的眨眼节奏（每 4-6s 眨一次眼）、一处小细节微动（如天线发光、耳朵轻摆或高光扫过）。
3. 动作克制丝滑，不要剧烈晃动或高频闪烁。

【安全与体积限制】
- 禁止使用 <script>、onload/onclick 等事件属性、<foreignObject> 或任何外部链接/字体。
- 单文件完全自包含，代码体积控制在 30 KB 以内。`,
      },
      {
        mode: "static_image",
        label: "静态图标（AI 生图）",
        badge: "自动叠加呼吸动效",
        summary:
          "发给 Gemini / ChatGPT / Midjourney / 即梦生成透明底图标，上传后系统会自动优化为 256×256 并附加悬浮与交互动效。",
        specs: ["1:1 正方形", "透明/纯色背景", "四周留白 12%", "PNG / WebP / JPG", "≤ 5 MB"],
        prompt: `设计一个用于桌面 AI 助手应用的 Bot 专属吉祥物图标：

【角色主题】
${subjectZh}

【构图与规格要求】
- 画幅比例：1:1 正方形（推荐 1024×1024），居中单主体全身或大头 Q 版角色。
- 背景要求：纯透明背景（PNG）；如模型不支持透明底，请使用干净单一的纯色背景，便于一键抠图。
- 安全边距：角色占画布约 75%-80%，四周保留 10%-12% 干净留白，不要贴边，不要加外框、圆形底座或徽章底板。
- 风格审美：现代精致的 3D 磨砂黏土 / 柔和矢量贴纸风格，圆润友好、轮廓简洁醒目、眼神有灵气，类似高端生产力工具的吉祥物图标。
- 明暗适配：主体配色饱满有层次，外缘带柔和对比度，在浅色模式和深色模式下都清晰突出。
- 严格禁止：不要包含任何文字、字母、水印、复杂背景场景或多余小碎物，确保缩小到 28×28 像素时轮廓依然清晰可辨。`,
      },
      {
        mode: "animated_raster",
        label: "动态图（GIF / WebP）",
        badge: "图生视频 / 表情包",
        summary:
          "先用 AI 生成静态角色，再用可灵 / 即梦 / Veo 等图生视频转透明底循环 GIF、动态 WebP 或 APNG 直接上传。",
        specs: ["256×256 正方形", "12-15 fps", "2-3s 无缝循环", "GIF / WebP / APNG", "≤ 1.5 MB"],
        prompt: `请基于我的 Bot 角色图，生成一段适合作为桌面应用 Bot 头像的无缝循环微动效视频（之后导出为透明底 GIF / 动态 WebP / APNG）：

【角色主题】
${subjectZh}

【镜头与动作规范】
1. 固定机位：正面居中平视，镜头完全静止（严禁推拉、摇移或旋转），角色始终保持在画面中心，四周保留 12% 安全留白。
2. 动效内容：2-3 秒无缝循环待机动作。包含轻柔的悬浮/呼吸起伏、自然眨眼 1 次、轻微灵动的眼神扫视或耳朵/天线小幅摆动。
3. 克制流畅：运动幅度小而灵动，不跑出安全区域，避免夸张变形、闪烁或背景杂物。
4. 背景要求：保持极简纯净单色背景（如纯绿/纯白）或透明通道，方便去背导出。

【导出上传参数建议】
- 分辨率：256×256（1:1 正方形）
- 帧率：12-15 fps，时长 2-3 秒，开启无限循环
- 格式：透明底 GIF、动态 WebP 或 APNG，文件体积 ≤ 1.5 MB`,
      },
    ];
  }

  return [
    {
      mode: "animated_svg",
      label: "Animated SVG (Recommended)",
      badge: "Generate with any LLM",
      summary:
        "Paste into Claude, ChatGPT, or Gemini to generate self-contained .svg code, then paste it via Paste SVG or upload the file.",
      specs: ["1:1 Square", "viewBox 128x128", "Transparent BG", "CSS/SMIL Motion", "Max 256 KB"],
      prompt: `Generate a single self-contained animated SVG icon file for my Bot (output the complete .svg code so I can save it as bot-icon.svg and upload it):

[Character Concept]
${subjectEn}

[Visual & Layout Spec]
1. Canvas: 1:1 square, xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128", fully transparent background (no background card or border frame).
2. Safe margin: Center the character inside x: 16..112, y: 16..112 (~12% padding on all sides) so it stays crisp in small sidebars and leaves room for status overlays.
3. Style & legibility: Clean, modern app mascot aesthetic with bold silhouette, expressive eyes, subtle gradients, and balanced contrast so it reads clearly on both light and dark themes even down to 24px. No text or watermarks.

[Animation Spec]
1. Use inline <style> CSS @keyframes or SMIL <animate> / <animateTransform> for a smooth infinite loop.
2. Suggested motion: gentle breathing float (3.5s-4.5s, 2-4px vertical bob), natural periodic blink (every 4-6s), and one subtle accent motion (glowing antenna, ear wiggle, or soft sheen).
3. Keep motion calm and refined, with no harsh flashing or wild movement.

[Security & Size Rules]
- No <script>, no inline event handlers (onload/onclick), no <foreignObject>, and no external URLs or fonts.
- Fully self-contained, under 30 KB.`,
    },
    {
      mode: "static_image",
      label: "Static Icon (AI Image)",
      badge: "Auto breathing motion",
      summary:
        "Use with Gemini, ChatGPT, or Midjourney. Botvis auto-resizes to a crisp 256x256 transparent WebP and adds subtle idle and working motion.",
      specs: ["1:1 Square", "Transparent BG", "12% Safe Margin", "PNG / WebP / JPG", "Max 5 MB"],
      prompt: `Design a bespoke mascot icon for a desktop AI assistant Bot:

[Character Concept]
${subjectEn}

[Composition & Requirements]
- Aspect ratio: 1:1 square (1024x1024 recommended), single centered character mascot.
- Background: Fully transparent PNG background (or a clean solid background for easy cutout).
- Safe margin: Character fills ~75%-80% of the canvas with ~10%-12% clean padding around every edge. No circular frame, card background, or pedestal.
- Aesthetic: Polished modern 3D matte clay or tactile vector sticker look, friendly rounded silhouette, expressive eyes, clean shading.
- Light & dark theme ready: Rich colors with clear silhouette contrast on both light and dark UI surfaces.
- Strictly avoid: Text, letters, watermarks, cluttered scenery, or tiny unreadable details. Must remain unmistakable at 28x28px.`,
    },
    {
      mode: "animated_raster",
      label: "Animated (GIF / WebP)",
      badge: "Image-to-Video / Sticker",
      summary:
        "Animate your character in Veo, Kling, or Runway and export a looping transparent GIF, animated WebP, or APNG for direct upload.",
      specs: [
        "256x256 Square",
        "12-15 fps",
        "2-3s Seamless Loop",
        "GIF / WebP / APNG",
        "Max 1.5 MB",
      ],
      prompt: `Animate my Bot character image into a seamless looping idle sticker animation (to export as a transparent GIF, animated WebP, or APNG):

[Character Concept]
${subjectEn}

[Camera & Motion Spec]
1. Locked front camera: Completely static framing with zero pan, zoom, or rotation. Keep the character centered with ~12% safe margin on all sides.
2. Seamless 2-3 second loop: Subtle floating/breathing bob, one natural eye blink, and a tiny playful detail motion (gentle ear/antenna bounce or curious eye glance).
3. Clean & restrained: Keep all motion inside the safe center area with no jitter, flicker, or distortion.
4. Background: Clean solid chroma background or alpha transparency for easy cutout.

[Export Settings for Upload]
- Resolution: 256x256 (1:1 square)
- Frame rate: 12-15 fps, 2-3s seamless infinite loop
- Format: Transparent GIF, animated WebP, or APNG, file size <= 1.5 MB`,
    },
  ];
}
