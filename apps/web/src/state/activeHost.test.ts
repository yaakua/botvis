import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { desktopLocalConnectionId } from "../connection/desktopLocal";
import {
  isLocalHostEnvironment,
  resolveActiveHostEnvironmentId,
  resolveActiveHostRemoteState,
} from "./activeHost";

const LOCAL_ID = EnvironmentId.make("env-local");
const REMOTE_ID = EnvironmentId.make("env-remote");
const SECOND_REMOTE_ID = EnvironmentId.make("env-remote-2");
const DESKTOP_LOCAL_ID = EnvironmentId.make("env-desktop-local");

function entry(
  target: ConnectionCatalogEntry["target"],
  enabled = true,
): Pick<ConnectionCatalogEntry, "enabled" | "target"> {
  return { enabled, target };
}

describe("resolveActiveHostEnvironmentId", () => {
  it("selects the preferred remote host when enabled", () => {
    const entries = new Map([
      [
        LOCAL_ID,
        entry(
          new PrimaryConnectionTarget({
            environmentId: LOCAL_ID,
            label: "This Mac",
            httpBaseUrl: "http://127.0.0.1:3773",
            wsBaseUrl: "ws://127.0.0.1:3773",
          }),
        ),
      ],
      [
        REMOTE_ID,
        entry(
          new RelayConnectionTarget({
            environmentId: REMOTE_ID,
            label: "Mac Mini",
          }),
        ),
      ],
    ]);

    expect(
      resolveActiveHostEnvironmentId({
        preferredHostId: REMOTE_ID,
        primaryEnvironmentId: LOCAL_ID,
        entries,
      }),
    ).toBe(REMOTE_ID);
  });

  it("falls back to primary when preferred host is disabled, missing, or desktop-local", () => {
    const entries = new Map([
      [
        LOCAL_ID,
        entry(
          new PrimaryConnectionTarget({
            environmentId: LOCAL_ID,
            label: "This Mac",
            httpBaseUrl: "http://127.0.0.1:3773",
            wsBaseUrl: "ws://127.0.0.1:3773",
          }),
        ),
      ],
      [
        REMOTE_ID,
        entry(
          new BearerConnectionTarget({
            environmentId: REMOTE_ID,
            label: "Offline Mac",
            connectionId: "conn-remote-1",
          }),
          false,
        ),
      ],
      [
        DESKTOP_LOCAL_ID,
        entry(
          new BearerConnectionTarget({
            environmentId: DESKTOP_LOCAL_ID,
            label: "Desktop Local",
            connectionId: desktopLocalConnectionId("secondary"),
          }),
        ),
      ],
    ]);

    expect(
      resolveActiveHostEnvironmentId({
        preferredHostId: REMOTE_ID,
        primaryEnvironmentId: LOCAL_ID,
        entries,
      }),
    ).toBe(LOCAL_ID);

    expect(
      resolveActiveHostEnvironmentId({
        preferredHostId: SECOND_REMOTE_ID,
        primaryEnvironmentId: LOCAL_ID,
        entries,
      }),
    ).toBe(LOCAL_ID);

    expect(
      resolveActiveHostEnvironmentId({
        preferredHostId: DESKTOP_LOCAL_ID,
        primaryEnvironmentId: LOCAL_ID,
        entries,
      }),
    ).toBe(LOCAL_ID);
  });

  it("falls back to the first enabled non-desktop-local environment when primary is null", () => {
    const entries = new Map([
      [
        DESKTOP_LOCAL_ID,
        entry(
          new BearerConnectionTarget({
            environmentId: DESKTOP_LOCAL_ID,
            label: "Desktop Local",
            connectionId: desktopLocalConnectionId("secondary"),
          }),
        ),
      ],
      [
        REMOTE_ID,
        entry(
          new RelayConnectionTarget({
            environmentId: REMOTE_ID,
            label: "Mac Mini",
          }),
        ),
      ],
    ]);

    expect(
      resolveActiveHostEnvironmentId({
        preferredHostId: null,
        primaryEnvironmentId: null,
        entries,
      }),
    ).toBe(REMOTE_ID);
  });
});

describe("resolveActiveHostRemoteState", () => {
  it("reports local vs remote active state and ignores disabled or desktop-local targets", () => {
    const entries = new Map([
      [
        LOCAL_ID,
        entry(
          new PrimaryConnectionTarget({
            environmentId: LOCAL_ID,
            label: "This PC",
            httpBaseUrl: "http://127.0.0.1:3773",
            wsBaseUrl: "ws://127.0.0.1:3773",
          }),
        ),
      ],
      [
        DESKTOP_LOCAL_ID,
        entry(
          new BearerConnectionTarget({
            environmentId: DESKTOP_LOCAL_ID,
            label: "WSL",
            connectionId: desktopLocalConnectionId("wsl"),
          }),
        ),
      ],
      [
        REMOTE_ID,
        entry(
          new RelayConnectionTarget({
            environmentId: REMOTE_ID,
            label: "Office Mac",
          }),
        ),
      ],
    ]);

    expect(
      isLocalHostEnvironment({
        environmentId: LOCAL_ID,
        localEnvironmentId: LOCAL_ID,
        target: entries.get(LOCAL_ID)!.target,
      }),
    ).toBe(true);
    expect(
      isLocalHostEnvironment({
        environmentId: REMOTE_ID,
        localEnvironmentId: LOCAL_ID,
        target: entries.get(REMOTE_ID)!.target,
      }),
    ).toBe(false);

    expect(
      resolveActiveHostRemoteState({
        activeHostId: LOCAL_ID,
        localEnvironmentId: LOCAL_ID,
        entries,
      }),
    ).toEqual({ isRemoteHostActive: false, hasRemoteHosts: true });

    expect(
      resolveActiveHostRemoteState({
        activeHostId: REMOTE_ID,
        localEnvironmentId: LOCAL_ID,
        entries,
      }),
    ).toEqual({ isRemoteHostActive: true, hasRemoteHosts: true });

    const localOnlyEntries = new Map([
      [LOCAL_ID, entries.get(LOCAL_ID)!],
      [DESKTOP_LOCAL_ID, entries.get(DESKTOP_LOCAL_ID)!],
      [REMOTE_ID, { ...entries.get(REMOTE_ID)!, enabled: false }],
    ]);
    expect(
      resolveActiveHostRemoteState({
        activeHostId: LOCAL_ID,
        localEnvironmentId: LOCAL_ID,
        entries: localOnlyEntries,
      }),
    ).toEqual({ isRemoteHostActive: false, hasRemoteHosts: false });
  });
});
