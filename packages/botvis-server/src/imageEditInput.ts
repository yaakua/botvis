// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const MAX_IMAGE_EDIT_INPUT_BYTES = 15 * 1024 * 1024;

function sniffLocalImageMime(buf: Buffer): string | null {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "GIF8") {
    return "image/gif";
  }
  return null;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (lower === "localhost" || lower === "::1" || lower.endsWith(".local")) return true;
  if (/^127\./u.test(lower) || /^10\./u.test(lower) || /^192\.168\./u.test(lower)) return true;
  if (/^169\.254\./u.test(lower) || /^0\./u.test(lower)) return true;
  const m172 = /^172\.(\d{1,3})\./u.exec(lower);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

/** Resolves image-edit inputs: passes reachable public URLs directly, else auto-downloads or reads local files as data URLs. */
export async function resolveImageEditSourcesForTool(
  raw: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  readonly sources: string[];
  readonly strategies: Array<{ readonly input: string; readonly strategy: string }>;
}> {
  const urlInputs: string[] = [];
  if (typeof raw.imageUrl === "string" && raw.imageUrl.trim()) {
    urlInputs.push(raw.imageUrl.trim());
  }
  if (Array.isArray(raw.imageUrls)) {
    for (const item of raw.imageUrls) {
      if (typeof item === "string" && item.trim()) urlInputs.push(item.trim());
    }
  }

  const fileInputs: string[] = [];
  if (typeof raw.referenceImagePath === "string" && raw.referenceImagePath.trim()) {
    fileInputs.push(raw.referenceImagePath.trim());
  }
  if (Array.isArray(raw.referenceImagePaths)) {
    for (const item of raw.referenceImagePaths) {
      if (typeof item === "string" && item.trim()) fileInputs.push(item.trim());
    }
  }

  const sources: string[] = [];
  const strategies: Array<{ readonly input: string; readonly strategy: string }> = [];

  for (const rawUrl of new Set(urlInputs)) {
    if (/^data:image\/[a-z0-9.+-]+;base64,/iu.test(rawUrl)) {
      sources.push(rawUrl);
      strategies.push({ input: "data:image/...", strategy: "data_url_passthrough" });
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`无效的图片链接：${rawUrl}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`图片链接仅支持 HTTP(S) 或 data:image URL：${rawUrl}`);
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      throw new Error(`不允许通过 imageUrl 访问本机或内网地址，本地图片请使用 referenceImagePath`);
    }

    let directReachable = false;
    try {
      const headRes = await fetchImpl(rawUrl, {
        method: "HEAD",
        redirect: "follow",
        signal: AbortSignal.timeout(5000),
      });
      const ct = (headRes.headers.get("content-type") || "").toLowerCase();
      if (headRes.ok && (!ct || ct.startsWith("image/"))) {
        directReachable = true;
      }
    } catch {
      directReachable = false;
    }

    if (directReachable) {
      sources.push(rawUrl);
      strategies.push({ input: parsed.hostname, strategy: "direct_url" });
      continue;
    }

    const getRes = await fetchImpl(rawUrl, {
      method: "GET",
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(15000),
    });
    if (!getRes.ok) {
      throw new Error(`图片链接下载失败（HTTP ${getRes.status}）：${parsed.hostname}`);
    }
    const buf = Buffer.from(await getRes.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_IMAGE_EDIT_INPUT_BYTES) {
      throw new Error(`下载的图片为空或超过 15 MiB 限制：${parsed.hostname}`);
    }
    const mime = sniffLocalImageMime(buf);
    if (!mime) {
      throw new Error(`下载的内容不是有效的 JPEG/PNG/WebP/GIF 图片：${parsed.hostname}`);
    }
    sources.push(`data:${mime};base64,${buf.toString("base64")}`);
    strategies.push({ input: parsed.hostname, strategy: "downloaded_data_url" });
  }

  for (const rawPath of new Set(fileInputs)) {
    const resolvedPath = NodePath.resolve(rawPath);
    if (!NodeFS.existsSync(resolvedPath) || !NodeFS.statSync(resolvedPath).isFile()) {
      throw new Error(`找不到本地参考图文件：${rawPath}`);
    }
    const buf = NodeFS.readFileSync(resolvedPath);
    if (buf.length === 0 || buf.length > MAX_IMAGE_EDIT_INPUT_BYTES) {
      throw new Error(`本地参考图为空或超过 15 MiB 限制：${NodePath.basename(resolvedPath)}`);
    }
    const mime = sniffLocalImageMime(buf);
    if (!mime) {
      throw new Error(
        `本地参考图仅支持 JPEG/PNG/WebP/GIF 格式：${NodePath.basename(resolvedPath)}`,
      );
    }
    sources.push(`data:${mime};base64,${buf.toString("base64")}`);
    strategies.push({ input: NodePath.basename(resolvedPath), strategy: "local_file_data_url" });
  }

  return { sources, strategies };
}
