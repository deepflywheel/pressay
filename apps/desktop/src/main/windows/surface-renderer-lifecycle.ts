import type { BrowserWindow } from 'electron';

import { logger } from '../diagnostics/logger.js';

type SurfaceRendererKey = 'capsule' | 'audio' | 'translation';

/** The renderer will back off step by step until it succeeds once every ten seconds, if it fails continuously. */
const SURFACE_RENDERER_RETRY_BACKOFF_MS = [250, 1_000, 3_000, 10_000] as const;

/**
 * Convergence is triggered during the window lifecycle, rather than as a one-time event.
 *
 * The rendering layer in dev loads slowly from the vite dev server, and the `ready-to-show` transparent window may also be delayed.
 * Even if it doesn't come, the reload after hot reloading will definitely not reissue it again. `did-finish-load` Overrides include hot reloading.
 * Every time the load is performed, both hooks trigger the same idempotent convergence: repetition is harmless, missing either of them does not cause any harm.
 */
export function reconcileSurfaceOnLoad(window: BrowserWindow, reconcile: () => void): void {
  window.on('ready-to-show', reconcile);
  window.webContents.on('did-finish-load', reconcile);
}

/**
 * The surface native window is alive, but it does not mean it has a renderable renderer.
 *
 * Both failure to load the main frame and abnormal exit by the Renderer follow the same recovery mechanism. Active cancellation of navigation and normal exit are handled by the same mechanism.
 * Not failure; other failures are handled with capped backoff. Recovery only reconstructs the page process; success is still determined by the unique method.
 * Convergence of presentation state is shown and hidden; no separate presentation state is created.
 */
export function attachSurfaceRendererRecovery(
  key: SurfaceRendererKey,
  window: BrowserWindow,
): void {
  const recovery = { attempt: 0, timer: null as NodeJS.Timeout | null };
  let closed = false;

  function scheduleRecovery(reason: string, errorCode?: number): void {
    if (closed || window.isDestroyed()) return;
    logger.event('warn', {
      eventName: 'desktop.surface.renderer.failed',
      retryable: true,
      retryCount: recovery.attempt,
      attrs: {
        'surface.key': key,
        'surface.reason': reason,
        ...(errorCode === undefined ? {} : { 'surface.error_code': `net-${Math.abs(errorCode)}` }),
      },
    });
    if (recovery.timer) return;

    recovery.attempt = Math.min(recovery.attempt + 1, SURFACE_RENDERER_RETRY_BACKOFF_MS.length);
    const backoffMs = SURFACE_RENDERER_RETRY_BACKOFF_MS[recovery.attempt - 1]!;
    recovery.timer = setTimeout(() => {
      recovery.timer = null;
      if (window.isDestroyed() || window.webContents.isDestroyed()) return;
      logger.event('info', {
        eventName: 'desktop.surface.renderer.retrying',
        retryCount: recovery.attempt,
        attrs: {
          'surface.key': key,
          'surface.backoff_ms': backoffMs,
        },
      });
      try {
        window.webContents.reload();
      } catch {
        scheduleRecovery('reload-failed');
      }
    }, backoffMs);
  }

  window.webContents.on(
    'did-fail-load',
    (_event, errorCode, _errorDescription, _validatedURL, isMainFrame) => {
      // ERR_ABORTED indicates that the reload, hot update, or subsequent navigation actively cancels the old request, and should not trigger a recovery storm.
      if (!isMainFrame || errorCode === -3) return;
      scheduleRecovery('load-failed', errorCode);
    },
  );
  window.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    scheduleRecovery(details.reason);
  });
  window.webContents.on('did-finish-load', () => {
    if (closed) return;
    const recovered = recovery.attempt > 0 || recovery.timer !== null;
    if (recovery.timer) clearTimeout(recovery.timer);
    recovery.attempt = 0;
    recovery.timer = null;
    if (!recovered) return;
    logger.event('info', {
      eventName: 'desktop.surface.renderer.recovered',
      attrs: { 'surface.key': key },
    });
  });
  window.on('closed', () => {
    closed = true;
    if (recovery.timer) clearTimeout(recovery.timer);
  });
}
