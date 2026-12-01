import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * The development version only needs to recognize the installed official version; the Dev instance is constrained by an independent single-instance lock.
 * macOS matches the executable path of the official .app file, while Windows matches the process name after official installation. Neither method matches the Electron Dev shell.
 */
export async function isProductionDesktopRunning(
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  try {
    if (platform === 'darwin') {
      await execFileAsync('/usr/bin/pgrep', [
        '-f',
        String.raw`/Pressay[.]app/Contents/MacOS/Pressay([[:space:]]|$)`,
      ]);
      return true;
    }
    if (platform === 'win32') {
      const { stdout } = await execFileAsync('tasklist.exe', [
        '/FI',
        'IMAGENAME eq Pressay.exe',
        '/FO',
        'CSV',
        '/NH',
      ]);
      return /"Pressay\.exe"/i.test(stdout);
    }
  } catch {
    // pgrep returns an exit code of 1 if the process is not found; it also treats the query as not found when the tool is unavailable. The main process should not be affected by this.
  }
  return false;
}

/** When the official version starts, give the already running Dev a polling period to release the global voice shortcuts first. */
export async function isDevelopmentDesktopRunning(
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  try {
    if (platform === 'darwin') {
      await execFileAsync('/usr/bin/pgrep', [
        '-f',
        String.raw`/Pressay Dev[.]app/Contents/MacOS/Pressay Dev([[:space:]]|$)`,
      ]);
      return true;
    }
    if (platform === 'win32') {
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process -Filter "Name = \'electron.exe\'" | Select-Object -ExpandProperty CommandLine',
      ]);
      return stdout.includes('--pressay-profile=development');
    }
  } catch {
    // No process found or the query tool is unavailable.
  }
  return false;
}
