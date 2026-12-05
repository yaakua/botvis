// @effect-diagnostics nodeBuiltinImport:off cryptoRandomUUID:off
import * as NodeCrypto from "node:crypto";

export function id(prefix: string): string {
  return `${prefix}_${NodeCrypto.randomUUID()}`;
}

export function sha256Hex(value: string | Buffer): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

export function stableId(prefix: string, value: string): string {
  const digest = sha256Hex(value).slice(0, 24);
  return `${prefix}_${digest}`;
}

export function stableProjectKey(
  hostId: string,
  realPath: string,
  gitCommonDir: string | null = null,
): string {
  return `${hostId}::${realPath}::${gitCommonDir ?? ""}`;
}
