/**
 * Guidance progress.
 *
 * `index` is the step being viewed at this moment, `reached` is the farthest step reached in this guide:
 * Return to the previous step. Only move `index` back, and `reached` only increases or remains unchanged.
 * Therefore, the "step has been confirmed" still holds true after returning.
 *
 * The progress must be held by the boot container. The `useState` in the step component will be cleared together with the unmount when returning.
 * Language steps: Then forget about the user's confirmed selection, and fill the explicitly chosen empty array back with the recommended values.
 * "Confirmed" is a factual progress, not a one-time local state of a step component, nor should it be considered a separate account preference boolean.
 *
 * `reached` It also cannot exist only within the rendering process: the boot window is destroyed when closed, and it needs to be restarted every time it is launched if it does not complete its task.
 * Resetting the progress in memory means returning to a state where nothing has been confirmed. Its persistent location is at the device level `device.onboardingStep`.
 * (storage, same name and format as the mobile version), the container is responsible for reading it in and pushing it up.
 */
export interface OnboardingProgress {
  readonly index: number;
  readonly reached: number;
}

export const ONBOARDING_START: OnboardingProgress = { index: 0, reached: 0 };

/** One step forward. Already returned as in the last step; the final action is determined by the container. */
export function advanceOnboarding(progress: OnboardingProgress, count: number): OnboardingProgress {
  const index = Math.min(progress.index + 1, count - 1);
  return { index, reached: Math.max(progress.reached, index) };
}

/**
 * Persistent progress restart guidance: Return to the farthest step reached from the current location.
 * Out-of-bounds values (files modified by others, step lists shortened) are clipped to the last step, preventing the container from rendering steps that do not exist.
 */
export function resumeOnboarding(reached: number, count: number): OnboardingProgress {
  const index = Math.min(Math.max(0, Math.trunc(reached)), count - 1);
  return { index, reached: index };
}

/** Back to the previous step. Only move the browsing position without backing the progress. */
export function rewindOnboarding(progress: OnboardingProgress): OnboardingProgress {
  return { ...progress, index: Math.max(0, progress.index - 1) };
}

/** Return to a previously visited step. Only move the cursor; the target not visited is re-circled to the farthest previously visited step. */
export function seekOnboarding(progress: OnboardingProgress, index: number): OnboardingProgress {
  return { ...progress, index: Math.min(Math.max(0, Math.trunc(index)), progress.reached) };
}

/** The current step has already been confirmed in this guide—confirmation means it has been processed in a later step. */
export function isStepConfirmed(progress: OnboardingProgress): boolean {
  return progress.reached > progress.index;
}
