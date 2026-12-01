import { logger } from '../../diagnostics/logger.js';
import { isDevelopmentDesktopRunning } from '../profile-resource-guard.js';

import type { ProfileInputCoordinator } from './types.js';

export const profileInputCoordinator: ProfileInputCoordinator = {
  async prepare() {
    if (!(await isDevelopmentDesktopRunning())) return true;
    logger.log('profile', '检测到本机调试实例；等待它释放全局语音快捷键');
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    return true;
  },
  monitor() {
    return null;
  },
};
