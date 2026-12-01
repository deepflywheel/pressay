import {
  createChildTraceContext,
  createRootTraceContext,
  normalizeDevlogEventName,
  type DevlogEvent,
  type DevlogTraceContext,
} from '@deepflywheel/devlog';
import {
  createNodeDevlogLogger,
  type DevlogEnvironment,
  type NodeDevlogLogger,
} from '@deepflywheel/devlog/node';

import { RUNTIME_PROFILE_DEFINITION } from '@runtime-profile-definition';

import { APP_VERSION } from '../app-version.js';

export type DesktopLogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * The DevLog for producing Profile is disabled by default.
 *
 * Cannot be assigned to `NODE_ENV`: The packaged Electron does not set it, so DevLog/node is enabled by default as "non-production".
 * Use the process cwd to guess the repository root—the cwd value when the Finder starts is `/`. The profile is a compile-time fact, and it’s reliable.
 */
export function desktopDevlogEnvironment(
  env: DevlogEnvironment = process.env,
  profileKind: string = RUNTIME_PROFILE_DEFINITION.kind,
): DevlogEnvironment {
  if (profileKind !== 'production' || env.DEV_LOG_ENABLED !== undefined) return env;
  return { ...env, DEV_LOG_ENABLED: '0' };
}

/** Allow testing with isolated directories for validation, while ensuring that the product code only encounters one constrained adapter. */
export function createDesktopDevlog(
  env: DevlogEnvironment = desktopDevlogEnvironment(),
): DesktopLogger {
  return new DesktopLogger(
    createNodeDevlogLogger({
      appName: 'desktop',
      runtime: 'desktop-main',
      serviceName: env.PRESSAY_DESKTOP_SERVICE_NAME ?? 'pressay-desktop',
      serviceVersion: APP_VERSION,
      defaultAttributes: { 'pressay.app': 'desktop' },
      env,
    }),
  );
}

export class DesktopLogger {
  constructor(private readonly devlog: NodeDevlogLogger) {}

  get directory(): string {
    return this.devlog.config.dir;
  }

  start(): void {
    this.event('info', { eventName: 'desktop.runtime.ready' });
  }

  /**
   * The old call surface only retains 'scope' as a stable classification, and all 'message' entries are discarded.
   * The new diagnostic must use event() to pass stable events and security scalars, to avoid recording text, paths, and error messages.
   */
  log(scope: string, _message: string): void {
    this.event('debug', {
      eventName: `desktop.${normalizeDevlogEventName(scope)}.observed`,
    });
  }

  event(level: DesktopLogLevel, event: Omit<DevlogEvent, 'level' | 'msg'>): void {
    this.devlog.emit({
      ...event,
      level,
      msg: event.eventName,
    });
  }

  rootTrace(): DevlogTraceContext {
    return createRootTraceContext();
  }

  childTrace(trace?: DevlogTraceContext | null): DevlogTraceContext {
    return trace ? createChildTraceContext(trace) : createRootTraceContext();
  }

  async flush(): Promise<void> {
    await this.devlog.flush();
  }
}

export const logger = createDesktopDevlog();
