import {
  EnvironmentId,
  type RemoteProviderAdminInput,
  type RemoteProviderAdminResult,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import {
  initialSharingState,
  providerSharing,
  relayPublicUrl,
  sharingDevices,
  sharedAccounts,
} from "./remoteProvider.ts";

it("keeps the relay machine path and allows manual setup without an active relay", () => {
  const publicUrl = "https://relay.example/m/office";
  expect(relayPublicUrl({ publicUrl, status: "connected" })).toBe(publicUrl);
  expect(relayPublicUrl({ status: { publicUrl } })).toBe(publicUrl);
  expect(relayPublicUrl({ publicUrl: null })).toBe("");
});

it("shares only selected eligible sources and discards single-use codes after pairing", async () => {
  const result: RemoteProviderAdminResult = {
    sources: [
      { id: "a", name: "Work", driver: "codex", models: [], mode: "tools" },
      { id: "b", name: "Personal", driver: "codex", models: [], mode: "tools" },
      { id: "c", name: "Other", driver: "other", models: [], mode: "unsupported" },
    ],
    connections: [],
  };
  let state: typeof initialSharingState = { ...initialSharingState, result, label: " Office " };
  const requests: RemoteProviderAdminInput[] = [];
  const view = () =>
    providerSharing(
      state,
      (next) => {
        state = next;
      },
      async (input) => {
        requests.push(input);
        return AsyncResult.success(
          input.action === "invite" ? { ...result, invitation: "once" } : result,
        );
      },
    );
  expect(view().invite).toBeUndefined();
  expect(view().sources.map((source) => source.id)).toEqual(["a", "b"]);
  view().update({ selected: ["a", "c", "removed"], baseUrl: " https://host.example/m/mac " });
  await view().invite?.();
  expect(requests).toEqual([
    { action: "invite", label: "Office", baseUrl: "https://host.example/m/mac", sourceIds: ["a"] },
  ]);
  expect(state.result?.invitation).toBe("once");
  view().update({ label: "Mac", code: " once " });
  await view().connect?.();
  expect(requests[1]).toEqual({ action: "connect", label: "Mac", invitation: "once" });
  expect(state.code).toBe("");
  expect(state.result?.invitation).toBeUndefined();
  expect(view().invite).toBeUndefined();
});

it("shares with an authorized environment once and updates that pairing when accounts change", async () => {
  const host = EnvironmentId.make("host");
  const peer = EnvironmentId.make("peer");
  const viewer = EnvironmentId.make("viewer");
  const idle = EnvironmentId.make("idle");
  const devices = sharingDevices(
    [host, peer, viewer, idle].map((environmentId) => ({
      environmentId,
      label: "Laptop",
      connection: {
        phase: environmentId === idle ? ("available" as const) : ("connected" as const),
      },
    })),
    host,
    new Set([host, peer, viewer, idle]),
    new Set([host, peer, idle]),
  );
  expect(devices.peers.map((d) => d.environmentId)).toEqual([peer]);
  const sources = ["work", "home"].map((id) => ({
    id,
    name: "Codex",
    driver: "codex",
    models: [],
    mode: "tools" as const,
  }));
  expect(sharedAccounts(sources, "Text only").map((s) => s.label)).toEqual([
    "Codex · work",
    "Codex · home",
  ]);
  let state = initialSharingState;
  let paired = false;
  const requests: [EnvironmentId | undefined, RemoteProviderAdminInput][] = [];
  const view = () =>
    providerSharing(
      state,
      (next) => {
        state = next;
      },
      async (input, target) => {
        requests.push([target, input]);
        if (input.action === "invite")
          return AsyncResult.success({ sources, connections: [], invitation: "once" });
        if (input.action === "connect") paired = true;
        const result: RemoteProviderAdminResult = {
          sources,
          connections: paired
            ? [
                {
                  direction: target === peer ? "outgoing" : "incoming",
                  id: "grant",
                  label: "Laptop",
                  status: "paired",
                  sources: sources.slice(0, 1),
                  sourceIds: ["work", "absent"],
                },
              ]
            : [],
        };
        return AsyncResult.success(result);
      },
      devices,
    );
  await view().run({ action: "list" });
  expect(view().showManual).toBe(false);
  await view().choose(devices.peers[0]!);
  view().toggle("work");
  await view().share?.();
  expect(requests).toContainEqual([
    peer,
    { action: "connect", invitation: "once", label: "Laptop" },
  ]);
  expect(state.result?.invitation).toBeUndefined();
  expect(view().peers).toHaveLength(0);
  view().edit(state.result!.connections[0]!);
  expect(state.selected).toEqual(["work", "absent"]);
  view().toggle("work");
  view().toggle("absent");
  view().update({ label: "Office" });
  await view().save?.();
  expect(requests.slice(-2)).toEqual([
    [undefined, { action: "update", id: "grant", sourceIds: [], label: "Office" }],
    [peer, { action: "refresh", id: "grant" }],
  ]);
  expect(requests.filter(([, input]) => input.action === "invite")).toHaveLength(1);
});
