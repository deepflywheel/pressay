export interface WindowRectangle {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowSize {
  readonly width: number;
  readonly height: number;
}

/**
 * placeholder external rectangle before the capsule window reports its actual size for the first time in the rendering layer.
 *
 * The capsule appears only during the run, and the window size is always equal to the pill content; this value determines only
 * Window size before the first frame, not any click budget.
 */
export const CAPSULE_HIT_SIZE = {
  width: 118,
  height: 34,
} as const;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

/**
 * Use the capsule's standard placement rectangle to calculate its bottom edge and horizontal center.
 *
 * The side that the bottom system bar (MacOS Dock, Windows taskbar) actually occupies at this moment:
 * `systemBarTop` indicates its upper edge, `null` indicates absence, falling within the physical boundaries of the display.
 *
 * The upper edge must be provided by native facts; `workArea` cannot be used as a substitute: When the system automatically hides, the entire strip is revealed.
 * The lower edge of the available area is the physical bottom edge. Therefore, "present" and "absent" will yield the same number—that is exactly
 * The reason why changing only the boolean version has no effect at all. `workArea` Only acts as a backup when geometry cannot be measured at the native layer.
 * Determined by the caller.
 *
 * Horizontal centering reference based on platform branch: macOS uses the physical screen, with the Dock positioned sideways so that the standard center is not pushed off the screen's center.
 * Windows selects `workArea`.
 */
export function surfaceAnchorFrame(
  display: { readonly bounds: WindowRectangle; readonly workArea: WindowRectangle },
  platform: NodeJS.Platform,
  systemBarTop: number | null,
): WindowRectangle {
  const lane = platform === 'darwin' ? display.bounds : display.workArea;
  const physicalBottom = display.bounds.y + display.bounds.height;
  // If it goes beyond this screen border, consider it as if it's not there: the incorrect landing point must be brought back within the screen, and the surface must not be thrown out of the visible area.
  const bottom =
    systemBarTop === null
      ? physicalBottom
      : clamp(systemBarTop, display.workArea.y, physicalBottom);
  return { x: lane.x, y: lane.y, width: lane.width, height: bottom - lane.y };
}

/**
 * First, find the standard center by framing the anchor points, then clip the final window into the clickable area; the three Runtime Profiles land at the same point.
 * The two boxes on macOS can be different: the physical screen has a center, and workArea is responsible for avoiding the side-mounted Dock.
 */
export function anchoredSurfaceX(
  anchorFrame: WindowRectangle,
  clampFrame: WindowRectangle,
  width: number,
): number {
  const desired = Math.floor(anchorFrame.x + (anchorFrame.width - width) / 2);
  return Math.min(Math.max(desired, clampFrame.x), clampFrame.x + clampFrame.width - width);
}

/** Select the spacing between the floating layer and the top edge of the pre-ordered capsule, not for desktop notifications. */
export const ALERT_GAP = 8;

/** Select floating layer positioning: Flip to the bottom when the top cannot be placed. */
export function capsuleAlertBounds(
  host: WindowRectangle,
  size: WindowSize,
  workArea: WindowRectangle,
): WindowRectangle {
  const above = host.y - ALERT_GAP - size.height;
  const below = host.y + host.height + ALERT_GAP;
  const y =
    above >= workArea.y ? above : Math.min(below, workArea.y + workArea.height - size.height);
  return {
    x: Math.round(
      clamp(
        host.x + (host.width - size.width) / 2,
        workArea.x,
        workArea.x + workArea.width - size.width,
      ),
    ),
    y: Math.round(Math.max(workArea.y, y)),
    width: size.width,
    height: size.height,
  };
}

/** The fixed distance between the lower edge of the capsule and the bottom of the screen, measured in DIP (Product Constitution). */
export const SURFACE_BOTTOM_GAP = 6;

/**
 * The desktop notification is positioned according to standard capsule geometry, independent of the presence, visibility, or real-time size of the capsule window.
 * The size includes transparent projection space; the visible lower edge is always at the standard capsule height plus twice the bottom spacing.
 * The content grows only upwards, and does not move the lower edge down due to insufficient top space, nor flip to below the capsule.
 */
export function desktopNoticeBounds(
  anchorFrame: WindowRectangle,
  size: WindowSize,
  workArea: WindowRectangle,
  inset: number,
): WindowRectangle {
  const visibleBottom =
    anchorFrame.y + anchorFrame.height - CAPSULE_HIT_SIZE.height - 2 * SURFACE_BOTTOM_GAP;
  const windowBottom = visibleBottom + inset;
  const height = size.height;
  return {
    x: Math.round(
      clamp(
        anchorFrame.x + (anchorFrame.width - size.width) / 2,
        workArea.x,
        workArea.x + workArea.width - size.width,
      ),
    ),
    y: Math.round(windowBottom - height),
    width: size.width,
    height,
  };
}
