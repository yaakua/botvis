// @effect-diagnostics nodeBuiltinImport:off -- The TLS PSK callback and single-use grant replacement must be synchronous.
import type { BotvisControlPlane } from "@botvis/server/runtime";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { z } from "zod";
import { endpoint, failure, label, scopeSchema, sourcesSchema } from "./transportProtocol.ts";

const common = { id: z.uuid(), label, scope: scopeSchema };
const grant = z.discriminatedUnion("direction", [
  z.strictObject({
    ...common,
    direction: z.literal("incoming"),
    binding: z.union([
      z.strictObject({ expiresAt: z.iso.datetime() }),
      z.strictObject({ device: z.uuid() }),
    ]),
  }),
  z.strictObject({
    ...common,
    direction: z.literal("outgoing"),
    device: z.uuid(),
    url: z.string().transform(endpoint),
    sources: sourcesSchema,
    offline: z.boolean(),
  }),
]);
type Grant = z.infer<typeof grant>;
type Outgoing = Extract<Grant, { direction: "outgoing" }>;
const metadata = z.array(grant).max(128);
const actor = "botvis.provider-share";

function key(entry: Grant) {
  const kind =
    entry.direction === "incoming" && "expiresAt" in entry.binding ? "invite" : entry.direction;
  return `botvis/provider-share/${kind}/${entry.id}`;
}

export function makeStore(dir: string, vault: BotvisControlPlane["vault"], now: () => number) {
  const file = NodePath.join(dir, "provider-share.json");

  function save(entries: readonly Grant[]) {
    const content = JSON.stringify(metadata.parse(entries));
    const temp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
    try {
      NodeFS.writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
      NodeFS.renameSync(temp, file);
    } finally {
      NodeFS.rmSync(temp, { force: true });
    }
  }

  function erase(entry: Grant) {
    const secret = vault.getSecretMetadata(key(entry));
    if (secret) vault.deleteSecret(secret.id, actor);
  }

  function list() {
    if (!NodeFS.existsSync(file)) return [];
    const entries = metadata.parse(JSON.parse(NodeFS.readFileSync(file, "utf8")));
    const expired = entries.filter(
      (entry) =>
        entry.direction === "incoming" &&
        "expiresAt" in entry.binding &&
        Date.parse(entry.binding.expiresAt) <= now(),
    );
    if (!expired.length) return entries;
    const live = entries.filter((entry) => !expired.includes(entry));
    save(live);
    expired.forEach(erase);
    return live;
  }

  function outgoing(id: string) {
    const entry = list().find((item) => item.id === id);
    if (entry?.direction !== "outgoing") throw failure();
    return entry;
  }

  function incoming(id: string, pairing: boolean) {
    const entry = list().find((item) => item.id === id);
    if (entry?.direction !== "incoming" || "expiresAt" in entry.binding !== pairing)
      throw failure();
    return entry;
  }

  function credential(entry: Grant) {
    const { value } = vault.resolveSecretForRuntime({
      secretRef: `secret://${key(entry)}`,
      actor,
      skillId: actor,
      approved: true,
    });
    if (!/^[a-zA-Z0-9_-]{43}$/.test(value)) throw failure();
    return value;
  }

  // No await between checking the invitation, installing its replacement and consuming it.
  function install(entry: Grant, secret: string, redeem = false) {
    const entries = list();
    const previous = entries.find((item) => item.id === entry.id);
    if (
      redeem ? previous?.direction !== "incoming" || !("expiresAt" in previous.binding) : previous
    )
      throw failure();
    const next = metadata.parse([...entries.filter((item) => item !== previous), entry]);
    vault.createSecret({
      key: key(entry),
      value: secret,
      kind: "token",
      actor,
      requireApproval: true,
      allowedSkillIds: [actor],
      ...(entry.direction === "incoming" && "expiresAt" in entry.binding
        ? { expiresAt: entry.binding.expiresAt }
        : {}),
    });
    try {
      save(next);
    } catch (error) {
      erase(entry);
      throw error;
    }
    if (previous) erase(previous);
  }

  function update(entry: Outgoing) {
    const entries = list();
    const index = entries.findIndex(
      (item) =>
        item.id === entry.id && item.direction === "outgoing" && item.device === entry.device,
    );
    if (index === -1) throw failure();
    entries[index] = { ...entry, label: entries[index]!.label };
    save(entries);
  }

  function edit(id: string, name: string, sourceIds?: readonly string[]) {
    const entries = list();
    const entry = entries.find((item) => item.id === id);
    if (!entry) throw failure();
    entry.label = label.parse(name);
    if (sourceIds !== undefined) {
      if (entry.direction !== "incoming" || !("device" in entry.binding)) throw failure();
      entry.scope = scopeSchema.parse([...new Set(sourceIds)]);
    }
    save(entries);
  }

  function remove(id: string, direction: Grant["direction"]) {
    const entries = list();
    const entry = entries.find((item) => item.id === id && item.direction === direction);
    if (!entry) throw failure();
    save(entries.filter((item) => item !== entry));
    erase(entry);
  }

  return { list, outgoing, incoming, install, credential, update, edit, remove };
}
