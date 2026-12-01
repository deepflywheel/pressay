import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { PermissionState } from '../../shared/desktop-status.js';
import { systemPreferences } from 'electron';

import { getRuntimeProfile, isHostNeutralRuntime } from '../runtime/runtime-profile.js';

const execFileAsync = promisify(execFile);

type MicrophonePermission = PermissionState['microphone'];

/**
 * The macOS TCC permissions must be read by the main application identity.
 *
 * In the system settings, the Pressay line is bound to the designated requirement of the app bundle. Native helper.
 * It is another executable identity; its AX/AVFoundation results cannot be used to impersonate the application authorization facts.
 */
export const systemPermission = {
  accessibility(helperReported: boolean): boolean {
    // Automation must have a defined authorization baseline; otherwise, the same prompt case will be executed for machines with different historical TCCs.
    // Record random successes or failures. However, the certainty comes from the dummy scenarios at the helper boundaries, not from the product code.
    // Fixed branch—Writing it in a fixed way will prevent real behaviors like "permission flipping" from being automated.
    if (isHostNeutralRuntime()) return helperReported;
    if (process.platform !== 'darwin') return helperReported;
    return systemPreferences.isTrustedAccessibilityClient(false);
  },

  requestAccessibility(): boolean {
    if (process.platform !== 'darwin') return true;
    return systemPreferences.isTrustedAccessibilityClient(true);
  },

  microphone(helperReported: MicrophonePermission): MicrophonePermission {
    if (isHostNeutralRuntime()) return helperReported;
    if (process.platform !== 'darwin') return helperReported;
    const status = systemPreferences.getMediaAccessStatus('microphone');
    if (status === 'granted' || status === 'denied' || status === 'restricted') return status;
    return 'not-determined';
  },

  async requestMicrophone(): Promise<boolean | null> {
    if (process.platform !== 'darwin') return null;
    return systemPreferences.askForMediaAccess('microphone');
  },

  /**
   * Fixing legacy accessibility TCC code requirements from previous installations.
   *
   * Only reset Pressay's own Accessibility records, allowing the system to create a new line for the current signature.
   * History, dictionary, account, and microphone permissions are not affected.
   */
  async resetStaleAccessibility(): Promise<void> {
    if (process.platform !== 'darwin') return;
    // tccutil has modified the entire TCC database—host-exclusive and non-rollbackable, with no manual intervention.
    if (isHostNeutralRuntime()) return;
    const profile = getRuntimeProfile();
    await execFileAsync('/usr/bin/tccutil', ['reset', 'Accessibility', profile.identifier]);
  },
};
