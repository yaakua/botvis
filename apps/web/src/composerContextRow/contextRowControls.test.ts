import { describe, expect, it } from "vite-plus/test";

import { hasContextRowControls, resolveContextRowControls } from "./contextRowControls";

describe("the row under the composer's controls", () => {
  it("shows the project selector, checkout and branch in a git project, and the environment when it is notable", () => {
    expect(
      resolveContextRowControls({
        isGitRepo: true,
        isScratch: false,
        showEnvironmentIndicator: true,
      }),
    ).toEqual({ project: true, environment: true, git: true });
    const environmentOnly = resolveContextRowControls({
      isGitRepo: false,
      isScratch: false,
      showEnvironmentIndicator: true,
    });
    expect(environmentOnly).toEqual({ project: true, environment: true, git: false });
    expect(hasContextRowControls(environmentOnly)).toBe(true);
  });

  it("keeps the project selector visible without git or in the scratch folder, and hides only when all controls are off", () => {
    expect(
      resolveContextRowControls({
        isGitRepo: false,
        isScratch: false,
        showEnvironmentIndicator: false,
      }),
    ).toEqual({ project: true, environment: false, git: false });
    expect(
      resolveContextRowControls({
        isGitRepo: true,
        isScratch: true,
        showEnvironmentIndicator: true,
      }),
    ).toEqual({ project: true, environment: false, git: false });
    expect(
      hasContextRowControls(
        resolveContextRowControls({
          isGitRepo: false,
          isScratch: true,
          showEnvironmentIndicator: false,
          showProjectSelector: false,
        }),
      ),
    ).toBe(false);
  });
});
