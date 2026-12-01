import { z } from 'zod';

import { admissionService } from '../updates/admission-service.js';
import { updateService } from '../updates/update-service.js';
import { windowManager } from '../windows/window-manager.js';
import type { RegisterInvokeHandler } from './register.js';

export function registerUpdateHandlers(handle: RegisterInvokeHandler): void {
  handle('admission:get', () => admissionService.current());
  handle('admission:dismiss-recommended', () => {
    admissionService.dismissRecommended();
    return admissionService.current();
  });
  handle('updates:get', () => updateService.current());
  handle('updates:check', () => updateService.check());
  handle('updates:check-silently', () => updateService.checkSilently());
  const updateDialogWindows = ['hub', 'login', 'onboarding'] as const;
  const watchedUpdateDialogSenders = new WeakSet<Electron.WebContents>();
  const openUpdateDialogs = new Map<Electron.WebContents, number>();
  const clearUpdateDialogs = (sender: Electron.WebContents) => {
    if (openUpdateDialogs.delete(sender) && openUpdateDialogs.size === 0) {
      return updateService.setDialogOpen(false);
    }
    return updateService.current();
  };
  handle('updates:set-dialog-open', ({ sender }, open: unknown) => {
    if (!updateDialogWindows.some((key) => windowManager.get(key)?.webContents === sender)) {
      throw new Error('更新弹窗只属于登录、引导和主界面');
    }
    const dialogOpen = z.boolean().parse(open);
    const count = openUpdateDialogs.get(sender) ?? 0;
    // The access control and system menus may each open a pop-up window. Count each window individually, and resume the silent check only after the last window is closed.
    if (!dialogOpen) {
      if (count <= 1) return clearUpdateDialogs(sender);
      openUpdateDialogs.set(sender, count - 1);
      return updateService.current();
    }
    if (!watchedUpdateDialogSenders.has(sender)) {
      watchedUpdateDialogSenders.add(sender);
      const reset = (): void => {
        void clearUpdateDialogs(sender);
      };
      sender.once('destroyed', reset);
      sender.on('did-start-loading', reset);
    }
    openUpdateDialogs.set(sender, count + 1);
    return updateService.setDialogOpen(true);
  });
  handle('updates:install', () => updateService.install());
}
