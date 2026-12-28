// @effect-diagnostics nodeBuiltinImport:off
import * as NodeZlib from "node:zlib";
import { ValidationError } from "./errors.ts";

export interface ZipArchiveEntry {
  readonly name: string;
  readonly data: Buffer;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function normalizeArchiveEntryPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = cleaned.split("/").filter((part) => part.length > 0 && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) {
    throw new ValidationError(`Unsafe archive entry path "${raw}"`);
  }
  return parts.join("/");
}

/**
 * Pure zero-dependency ZIP archive encoder using DEFLATE (method 8) for compressible entries
 * and STORE (method 0) for tiny/incompressible entries.
 */
export function createZipBuffer(entries: ReadonlyArray<ZipArchiveEntry>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = normalizeArchiveEntryPath(entry.name);
    const nameBuf = Buffer.from(safeName, "utf8");
    const rawData = entry.data;
    const checksum = crc32(rawData);
    const deflated = rawData.length > 32 ? NodeZlib.deflateRawSync(rawData) : rawData;
    const useDeflate = deflated.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : rawData;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Pure zero-dependency ZIP archive reader supporting STORE (0) and DEFLATE (8).
 */
export function parseZipBuffer(
  buffer: Buffer,
  limits?: { maxFiles: number; maxBytes: number },
): Map<string, Buffer> {
  if (buffer.length < 22) {
    throw new ValidationError("Invalid ZIP archive: file too small");
  }
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new ValidationError("Invalid ZIP archive: missing EOCD record");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, Buffer>();

  if (limits && totalEntries > limits.maxFiles) throw new ValidationError("Too many ZIP entries");
  let remaining = limits?.maxBytes ?? Number.MAX_SAFE_INTEGER;
  let ptr = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new ValidationError("Invalid ZIP archive: corrupt central directory header");
    }
    const method = buffer.readUInt16LE(ptr + 10);
    const expectedCrc = buffer.readUInt32LE(ptr + 16);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const expandedSize = buffer.readUInt32LE(ptr + 24);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);

    const rawName = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith("/")) continue;
    const safeName = normalizeArchiveEntryPath(rawName);

    if (
      localHeaderOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new ValidationError(`Invalid ZIP archive: corrupt local header for "${safeName}"`);
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);

    if (limits && (entries.has(safeName) || expandedSize > remaining))
      throw new ValidationError("Duplicate or oversized ZIP entry");
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = NodeZlib.inflateRawSync(
        compressed,
        limits ? { maxOutputLength: Math.max(1, remaining) } : undefined,
      );
    } else {
      throw new ValidationError(`Unsupported ZIP compression method ${method} for "${safeName}"`);
    }

    remaining -= data.length;
    if (remaining < 0) throw new ValidationError("Expanded ZIP exceeds limit");
    const actualCrc = crc32(data);
    if (expectedCrc !== 0 && actualCrc !== expectedCrc) {
      throw new ValidationError(`ZIP CRC32 mismatch for "${safeName}"`);
    }
    entries.set(safeName, data);
  }

  return entries;
}
