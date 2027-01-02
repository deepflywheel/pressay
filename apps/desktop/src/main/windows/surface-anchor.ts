import { screen } from 'electron';

import { isHostNeutralRuntime } from '../runtime/runtime-profile.js';
import { windowManager } from './window-manager.js';
import { hostGateway } from '../system/host-gateway.js';
import { nativeHelper, type SystemBarOccupancy } from '../system/native-helper.js';

/** Capsule selection screen follows the mouse, checking every 100ms; spoken targets and focus are not involved. */
const ANCHOR_POLL_MS = 100;

export class SurfaceAnchor {
  private pollTimer: NodeJS.Timeout | null = null;
  private tickInFlight = false;
  private displayId: number | null = null;
  private watchId = 0;
  private systemBarListener: ((occupancy: SystemBarOccupancy, watchId: number) => void) | null =
    null;

  /** Idempotent startup. Host-neutral, no polling: Floating layer fixed to the main display, no anchor point migration. */
  start(): void {
    if (isHostNeutralRuntime()) return;
    if (this.pollTimer) return;
    this.listenToSystemBar();
    void this.tick();
    this.pollTimer = setInterval(() => void this.tick(), ANCHOR_POLL_MS);
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.watchId++;
    if (this.systemBarListener) nativeHelper.off('system-bar', this.systemBarListener);
    this.systemBarListener = null;
  }

  /**
   * The system bar flips over from the native layer, without waiting for the next poll: The animation for bringing up the Dock lasts only a few hundred milliseconds.
   * A 500ms beat will cause the user to first see the entrance being covered, and then see it pop up.
   */
  private listenToSystemBar(): void {
    if (this.systemBarListener) return;
    const listener = (occupancy: SystemBarOccupancy, watchId: number): void => {
      if (watchId !== this.watchId || this.displayId !== hostGateway.surfaceDisplay().id) return;
      hostGateway.setSystemBarTop(this.systemBarTopFrom(occupancy, this.watchedDisplayRect()));
      windowManager.syncSurfacesToAnchor();
    };
    this.systemBarListener = listener;
    nativeHelper.on('system-bar', listener);
  }

  private async tick(): Promise<void> {
    // Helper request timeout (5s) is much longer than the polling interval; no queuing, just skip it.
    // Mouse selection synchronization completed without being blocked by the system bar helper's pending requests.
    this.syncAnchorDisplay();
    if (this.tickInFlight) return;
    this.tickInFlight = true;
    try {
      await this.syncSystemBar();
    } finally {
      this.tickInFlight = false;
    }
  }

  /**
   * Reposition the system bar subscription to the current screen, and reconcile the current results once.
   *
   * The flip itself performs the push. This action can only be done by handling two polling tasks: switching subscriptions to the new screen after the screen change.
   * And reinstall the subscription after the helper restarts—`watch-system-bar` Therefore, it must be idempotent.
   * The old screen will be discarded when the mouse returns to the other screen later, and the dock geometry of the old screen cannot be rearranged for the new screen.
   */
  private async syncSystemBar(): Promise<void> {
    const displayId = hostGateway.surfaceDisplay().id;
    const display = this.watchedDisplayRect();
    const watchId = ++this.watchId;
    const occupancy = await nativeHelper.watchSystemBar(display, watchId);
    if (watchId !== this.watchId) return;
    if (hostGateway.surfaceDisplay().id !== displayId) return;
    // If not found, then just don't try to force the surface down with a single failure. Keep the previous conclusion and don't let a single failure push the surface off the dock.
    if (occupancy === null) return;
    hostGateway.setSystemBarTop(this.systemBarTopFrom(occupancy, display));
    windowManager.syncSurfacesToAnchor();
  }

  /** This rectangular screen is shared for subscription and conversion; the helper coordinate system is the same as anchorBounds: macOS uses DIP, while Windows uses physical pixels. */
  private watchedDisplayRect(): { x: number; y: number; width: number; height: number } {
    const { bounds } = hostGateway.surfaceDisplay();
    return process.platform === 'win32' ? screen.dipToScreenRect(null, bounds) : bounds;
  }

  /**
   * The native conclusion is converted into an upper edge that is useful for placement.
   *
   * When present but unable to measure the upper limit (assistance function not authorized), return undefined, allowing hostGateway to return to the system.
   * Available area lower edge - The entrance should be a bit higher, not hidden in the Dock. The coordinates of Windows are in physical pixels.
   * This conversion is carried out in terms of DIP, which is the same as the conversion for `anchorBounds`.
   *
   * The conversion must take into account the x value of this screen: `screenToDipRect`. The scaling factor is determined based on where the rectangle falls on the monitor.
   * The `x: 0` will be displayed on the main screen. When the sub-screens have different DPIs, the upper edge of the sub-screen will be calculated using the main-screen coefficient, resulting in incorrect placement.
   */
  private systemBarTopFrom(
    occupancy: SystemBarOccupancy,
    display: { readonly x: number },
  ): number | null | undefined {
    if (!occupancy.occupied) return null;
    if (occupancy.top === null) return undefined;
    if (process.platform !== 'win32') return occupancy.top;
    return screen.screenToDipRect(null, {
      x: display.x,
      y: Math.round(occupancy.top),
      width: 1,
      height: 1,
    }).y;
  }

  private syncAnchorDisplay(): void {
    const display = hostGateway.cursorDisplay();
    if (this.displayId === display.id) return;
    this.watchId++;
    this.displayId = display.id;
    hostGateway.setSurfaceAnchorDisplay(display.id);
    windowManager.syncSurfacesToAnchor();
  }
}

export const surfaceAnchor = new SurfaceAnchor();
