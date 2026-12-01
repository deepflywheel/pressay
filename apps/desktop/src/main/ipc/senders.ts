import { windowManager } from '../windows/window-manager.js';

export function requireHub(sender: Electron.WebContents): void {
  if (windowManager.get('hub')?.webContents.id !== sender.id) throw new Error('Hub required');
}
