// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { getHeader } from "./httpHelpers.ts";

const MAX_OPEN_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
const OPEN_RANGE_SPLIT_THRESHOLD_BYTES = 8 * 1024 * 1024;

export interface ServeMediaOptions {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly mimeType: string;
  readonly filename?: string | undefined;
  readonly download?: boolean | undefined;
  readonly cacheControl?: string | undefined;
}

type MediaSource =
  | { readonly kind: "file"; readonly filePath: string; readonly totalSize: number }
  | { readonly kind: "buffer"; readonly data: Buffer; readonly totalSize: number };

function buildBaseMediaHeaders(
  options: ServeMediaOptions,
  contentLength: number,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": options.mimeType,
    "content-length": String(contentLength),
    "accept-ranges": "bytes",
    "cache-control": options.cacheControl ?? "private, max-age=300",
    "x-content-type-options": "nosniff",
  };
  if (options.filename) {
    const safeName = encodeURIComponent(options.filename);
    headers["content-disposition"] =
      `${options.download ? "attachment" : "inline"}; filename*=UTF-8''${safeName}`;
  }
  const lowerMime = options.mimeType.toLowerCase();
  if (lowerMime.includes("svg") || lowerMime.includes("html")) {
    headers["content-security-policy"] = "default-src 'none'; sandbox";
  }
  return headers;
}

function readSourceSlice(source: MediaSource, start: number, length: number): Uint8Array {
  if (length <= 0) return new Uint8Array(0);
  if (source.kind === "buffer") {
    return new Uint8Array(source.data.subarray(start, start + length));
  }
  const buffer = Buffer.allocUnsafe(length);
  const fd = NodeFS.openSync(source.filePath, "r");
  try {
    const bytesRead = NodeFS.readSync(fd, buffer, 0, length, start);
    const slice = bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
    return new Uint8Array(slice);
  } finally {
    NodeFS.closeSync(fd);
  }
}

function serveMediaSource(
  source: MediaSource,
  options: ServeMediaOptions,
): HttpServerResponse.HttpServerResponse {
  const { totalSize } = source;
  const isHead = options.request.method.toUpperCase() === "HEAD";
  const rangeHeader = getHeader(options.request, "range");

  if (!isHead && rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
    if (!match || totalSize === 0) {
      return HttpServerResponse.empty({
        status: 416,
        headers: {
          "content-range": `bytes */${totalSize}`,
          "accept-ranges": "bytes",
        },
      });
    }
    const rawStart = match[1];
    const rawEnd = match[2];
    let start = 0;
    let end = totalSize - 1;
    if (rawStart === "" && rawEnd !== "") {
      const suffix = Number(rawEnd);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        return HttpServerResponse.empty({
          status: 416,
          headers: {
            "content-range": `bytes */${totalSize}`,
            "accept-ranges": "bytes",
          },
        });
      }
      start = Math.max(0, totalSize - suffix);
    } else if (rawStart !== "") {
      start = Number(rawStart);
      if (rawEnd !== "") {
        end = Math.min(totalSize - 1, Number(rawEnd));
      } else if (totalSize - start > OPEN_RANGE_SPLIT_THRESHOLD_BYTES) {
        // Stream open-ended video/audio requests in bounded 4 MiB chunks for instant seek/start.
        end = Math.min(totalSize - 1, start + MAX_OPEN_RANGE_CHUNK_BYTES - 1);
      }
    } else {
      return HttpServerResponse.empty({
        status: 416,
        headers: {
          "content-range": `bytes */${totalSize}`,
          "accept-ranges": "bytes",
        },
      });
    }
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= totalSize ||
      end < start
    ) {
      return HttpServerResponse.empty({
        status: 416,
        headers: {
          "content-range": `bytes */${totalSize}`,
          "accept-ranges": "bytes",
        },
      });
    }
    const slice = readSourceSlice(source, start, end - start + 1);
    const headers = buildBaseMediaHeaders(options, slice.byteLength);
    headers["content-range"] = `bytes ${start}-${start + slice.byteLength - 1}/${totalSize}`;
    return HttpServerResponse.uint8Array(slice, {
      status: 206,
      headers,
    });
  }

  const headers = buildBaseMediaHeaders(options, totalSize);
  if (isHead || totalSize === 0) {
    return HttpServerResponse.empty({
      status: 200,
      headers,
    });
  }

  const body =
    source.kind === "buffer"
      ? new Uint8Array(source.data)
      : new Uint8Array(NodeFS.readFileSync(source.filePath));
  return HttpServerResponse.uint8Array(body, {
    status: 200,
    headers,
  });
}

export function serveMediaFileResponse(
  filePath: string,
  options: ServeMediaOptions,
): HttpServerResponse.HttpServerResponse {
  const stat = NodeFS.statSync(filePath);
  return serveMediaSource({ kind: "file", filePath, totalSize: stat.size }, options);
}

export function serveMediaBufferResponse(
  data: Buffer,
  options: ServeMediaOptions,
): HttpServerResponse.HttpServerResponse {
  return serveMediaSource({ kind: "buffer", data, totalSize: data.byteLength }, options);
}
