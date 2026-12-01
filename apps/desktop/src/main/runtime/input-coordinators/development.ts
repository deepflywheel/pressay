import { dialog } from 'electron';
import { t } from '../../../shared/i18n.js';
import { resolveSystemDisplayLocale } from '../../system/system-locale.js';

import { logger } from '../../diagnostics/logger.js';
import { isProductionDesktopRunning } from '../profile-resource-guard.js';

import type { ProfileInputCoordinator } from './types.js';

/** In macOS Dev, using the separate right Option key, two profiles no longer compete for the same voice shortcut. */
export function canShareProductionGlobalInput(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === 'darwin';
}

function notifyProductionInputOwner(): void {
  logger.log('profile', '检测到 Pressay 正式版正在运行；Dev 暂停 helper 与全局语音快捷键');
  const locale = resolveSystemDisplayLocale();
  void dialog.showMessageBox({
    type: 'info',
    title: t(locale, 'profile.input_paused_title'),
    message: t(locale, 'profile.input_paused_body'),
    detail: t(locale, 'profile.input_paused_detail'),
    buttons: [t(locale, 'action.dismiss')],
  });
}

export function createDevelopmentProfileInputCoordinator(
  platform: NodeJS.Platform = process.platform,
): ProfileInputCoordinator {
  return {
    async prepare() {
      if (canShareProductionGlobalInput(platform)) return true;
      return !(await isProductionDesktopRunning(platform));
    },
    monitor(initiallyBlocked, controls) {
      if (canShareProductionGlobalInput(platform)) return null;
      let blocked = initiallyBlocked;
      if (blocked) notifyProductionInputOwner();

      let checking = false;
      const timer = setInterval(() => {
        if (checking || controls.isShuttingDown()) return;
        checking = true;
        void isProductionDesktopRunning(platform)
          .then(async (running) => {
            if (controls.isShuttingDown() || running === blocked) return;
            blocked = running;
            if (running) {
              controls.suspend();
              notifyProductionInputOwner();
              return;
            }
            logger.log('profile', 'Pressay 正式版已退出；Dev 开始启用 helper 与全局语音快捷键');
            await controls.start();
          })
          .finally(() => {
            checking = false;
          });
      }, 2_000);
      timer.unref();
      return timer;
    },
  };
}

export const profileInputCoordinator = createDevelopmentProfileInputCoordinator();
