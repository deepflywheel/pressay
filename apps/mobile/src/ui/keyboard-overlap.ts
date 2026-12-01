/**
 * How much the keyboard presses the container (iOS).
 *
 * Position on the keyboard along the main window's keyboard layout reference line (`mobileRuntime.keyboardGuide`), calculate the coordinates independently from keyboard events:
 * The iPhone app is displayed in iPhone-sized windows in the "Full Screen App" mode on the iPad, but keyboard events are reported based on the iPad's actual screen coordinates.
 * Measured on iPad Air 11: window size is 375×667, the top edge of the keyboard in the event is 841. The top edge of the window as indicated by the reference line is 584.5.
 * In React Native, both the `KeyboardAvoidingView` and automatic layout of scroll containers use event coordinates to determine whether an element is "not blocked".
 * The "Continue" button on the practice page remains behind the keyboard (App Store Review Guideline 4 rejection).
 */

/** Height of the container bottom edge (window coordinates) pressed by the keyboard; set to 0 when the keyboard is folded or cannot be pressed. */
export function keyboardOverlap(containerBottom: number, keyboardTop: number): number {
  return Math.max(0, Math.round(containerBottom - keyboardTop));
}

/**
 * The system automatically handles the skipped section: The automatic layout of scroll containers is calculated based on keyboard event coordinates. Here, the same algorithm is used to estimate how much it has been laid out already.
 * Only the difference is compensated, not superimposed. The windowing coordinates for iPhone and iPad are consistent, and the difference is 0.
 */
export function overlapMissedBySystem(
  containerBottom: number,
  keyboardTop: number,
  eventKeyboardTop: number | null,
): number {
  const actual = keyboardOverlap(containerBottom, keyboardTop);
  const countedBySystem =
    eventKeyboardTop === null ? 0 : keyboardOverlap(containerBottom, eventKeyboardTop);
  return Math.max(0, actual - countedBySystem);
}
