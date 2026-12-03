import { EventEmitter } from 'node:events';

import type { PermissionState } from '../../shared/desktop-status.js';

import { nativeHelper } from './native-helper.js';
import { systemPermission } from './system-permission.js';

/**
 * Permission status monitoring.
 *
 * Users can revoke accessibility permissions at any time in system settings, without the system notifying the application.
 * Once revoked, the global key listening will silently cease to function—users will not receive any response when pressing shortcut keys, and no explanations will be displayed.
 * Therefore, polling is performed here, and when the state flips, the button listening is actively restarted/stopped, and the interface is notified.
 */
const POLL_INTERVAL_MS = 2_000;

const UNKNOWN_STATE: PermissionState = {
  accessibility: false,
  microphone: 'not-determined',
  keyMonitorRunning: false,
};

export class PermissionMonitor extends EventEmitter {
  private state: PermissionState = UNKNOWN_STATE;
  private timer: NodeJS.Timeout | null = null;
  private pollInFlight: Promise<PermissionState> | null = null;
  private repairInFlight: Promise<PermissionState> | null = null;

  current(): PermissionState {
    return this.state;
  }

  async start(): Promise<PermissionState> {
    if (this.timer) return this.poll();
    this.timer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    // Do not allow the prompt center to treat UNKNOWN_STATE as "permission revoked" before the first real snapshot is completed.
    return this.poll();
  }

  async refreshAccessibility(): Promise<PermissionState> {
    return this.poll();
  }

  /** Clear a stale grant for the running app so the user can authorize its current signature. */
  async repairAccessibility(): Promise<PermissionState> {
    if (this.repairInFlight) return this.repairInFlight;

    this.repairInFlight = (async () => {
      const current = await this.poll();
      if (current.accessibility) return current;
      await nativeHelper.stopKeyMonitor().catch(() => undefined);
      await systemPermission.resetStaleAccessibility();
      await nativeHelper.restart();
      systemPermission.requestAccessibility();
      await nativeHelper.openPrivacySettings('accessibility');
      return this.poll();
    })().finally(() => {
      this.repairInFlight = null;
    });
    return this.repairInFlight;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async requestAccessibility(): Promise<PermissionState> {
    systemPermission.requestAccessibility();
    return this.poll();
  }

  async requestMicrophone(): Promise<PermissionState> {
    const requested = await systemPermission.requestMicrophone();
    if (requested === null) await nativeHelper.requestMicrophone().catch(() => 'denied');
    return this.poll();
  }

  async openSettings(pane: 'accessibility' | 'microphone'): Promise<void> {
    await nativeHelper.openPrivacySettings(pane);
  }

  private poll(): Promise<PermissionState> {
    if (this.pollInFlight) return this.pollInFlight;
    this.pollInFlight = this.pollOnce().finally(() => {
      this.pollInFlight = null;
    });
    return this.pollInFlight;
  }

  private async pollOnce(): Promise<PermissionState> {
    if (!nativeHelper.isRunning) return this.state;

    let helperState: PermissionState;
    try {
      helperState = await nativeHelper.permissions();
    } catch {
      return this.state;
    }

    let next: PermissionState = {
      ...helperState,
      // TCC must be read as the main application; the results of the helper can only serve as a factual source for the host-neutral surrogate.
      accessibility: systemPermission.accessibility(helperState.accessibility),
      microphone: systemPermission.microphone(helperState.microphone),
    };

    const accessibilityLost = !next.accessibility && this.state.accessibility;
    const previous = this.state;

    this.state = next;

    // Self-healing when authorized but no monitoring; this applies to both initial startup and helper refresh/crash restarts.
    // Terminate actively when permissions are revoked to avoid leaving an invalid event tap.
    if (next.accessibility && !next.keyMonitorRunning) {
      await nativeHelper.startKeyMonitor().catch(() => false);
      const afterStart = await nativeHelper.permissions().catch(() => helperState);
      next = {
        ...afterStart,
        accessibility: systemPermission.accessibility(afterStart.accessibility),
        microphone: systemPermission.microphone(afterStart.microphone),
      };
      this.state = next;
    }
    if (accessibilityLost || (!next.accessibility && next.keyMonitorRunning)) {
      await nativeHelper.stopKeyMonitor().catch(() => undefined);
      next = { ...this.state, keyMonitorRunning: false };
      this.state = next;
    }

    const changed =
      this.state.accessibility !== previous.accessibility ||
      this.state.microphone !== previous.microphone ||
      this.state.keyMonitorRunning !== previous.keyMonitorRunning;
    if (changed) this.emit('changed', this.state);
    return this.state;
  }
}

export const permissionMonitor = new PermissionMonitor();
