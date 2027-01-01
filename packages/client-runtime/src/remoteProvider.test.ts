import type { RemoteProviderAdminInput, RemoteProviderAdminResult } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { initialSharingState, providerSharing, relayPublicUrl } from "./remoteProvider.ts";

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
