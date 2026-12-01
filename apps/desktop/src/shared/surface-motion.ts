/**
 * Duration and geometry shared by floating layer choreography.
 *
 * The main process and the rendering layer each take half: The rendering layer handles the completion shots and fadeouts, while the main process decides based on the same set of numbers.
 * Notify when the final state is displayed, how long it takes before hiding the window, etc. Writing one copy on each side will cause errors after modifying the token.
 */
/** Progress arrangement with full completion time; capsule entry completed, then fill up first, and the final state notification will be displayed on the screen. */
export const PILL_COMPLETE_MS = 240;
/** Fill up and then pause for one frame before fading out: 320ms, taken as 4/3 of the filling duration. */
export const PILL_COMPLETE_EXIT_DELAY_MS = (PILL_COMPLETE_MS * 4) / 3;
/** Completion duration: filling, pause, fade out; the capsule renderer reports idle only after this. */
export const PILL_COMPLETE_TOTAL_MS = PILL_COMPLETE_EXIT_DELAY_MS + PILL_COMPLETE_MS;

/** Notification exit fade-out duration: The rendering layer fades out, and the main process waits for a certain time before hiding the window. */
export const NOTICE_FADE_MS = 150;

/**
 * Result notification after "copying": float into (`motion-swap`) and pause for one frame (match the pause of the capsule), then fade out and remove.
 * It is a section of the receipt choreography, not taking a default pause file: The user has already received the text, and keeping the notification will only cause a hang.
 */
export const NOTICE_COPIED_DWELL_MS = 220 + PILL_COMPLETE_EXIT_DELAY_MS;

/**
 * Leave inner margins around the notification window root node for projections: The window equals the outer rectangle of the content. Without this margin, the outer projection will be cut off by the window boundaries.
 * When the final state notification takes over the capsule position, the main process presses the bottom of the window even further so that the bottom of the bubble coincides with the bottom of the capsule.
 */
export const NOTICE_SURFACE_INSET_PX = 12;
