/**
 * Account ownership of device boot progress, same rules for desktop and mobile.
 *
 * Progress is a matter of device facts, but "where you have been, what you have confirmed" only applies to accounts that have completed the process: log in with the original email after deletion.
 * The server creates a new account (`onboardingCompleted` is false). If we continue with the old progress, it will directly fall behind in subsequent steps or even on the last page.
 * Click to mark the new account as completed. If the attribution does not match, start over.
 *
 * Old Version Not Attributable (null): Unfinished progress can only be due to the current account being stopped midway. Continue.
 * The completed step (having crossed the last hurdle, `>= stepCount`) indicates that the account is not yet in a state where the process can be considered complete. Completing this step will also mark the account as having completed the process. –
 * Consider as someone else's, calculate from scratch.
 */
export function onboardingProgressFor(
  device: {
    readonly onboardingStep: number;
    readonly onboardingOwnerId?: string | null | undefined;
  },
  ownerId: string | null | undefined,
  stepCount: number,
): number {
  const owner = device.onboardingOwnerId ?? null;
  if (ownerId && owner === ownerId) return device.onboardingStep;
  if (ownerId && owner === null && device.onboardingStep < stepCount) return device.onboardingStep;
  return 0;
}
