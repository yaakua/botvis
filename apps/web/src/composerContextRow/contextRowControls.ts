/**
 * Controls shown under the composer: project directory switcher, environment,
 * and git checkout/branch. Scratch hides git/environment but keeps project switching.
 */
export function resolveContextRowControls(input: {
  readonly isGitRepo: boolean;
  readonly isScratch: boolean;
  readonly showEnvironmentIndicator: boolean;
  readonly showProjectSelector?: boolean;
}): { readonly project: boolean; readonly environment: boolean; readonly git: boolean } {
  return {
    project: input.showProjectSelector ?? true,
    environment: !input.isScratch && input.showEnvironmentIndicator,
    git: input.isGitRepo && !input.isScratch,
  };
}

export function hasContextRowControls(
  controls: ReturnType<typeof resolveContextRowControls>,
): boolean {
  return controls.project || controls.environment || controls.git;
}
