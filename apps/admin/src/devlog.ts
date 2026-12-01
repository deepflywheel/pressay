/// <reference types="vite/client" />

/**
 * Admin's development log entry.
 *
 * Admin has not accessed the canonical Devlog, so troubleshooting is limited to the browser console. However, the output from the console will be used in production builds.
 * It is sent to the operating browser together, so it is uniformly controlled by `import.meta.env.DEV` gateways here.
 * It is a build constant for Vite: The entire judgment is condensed to `false` during production build, and console calls occur during the packaging phase.
 * Directly discarded, this statement does not exist in the output—since it does not involve runtime sniffing of environment variables, there is no "production misactivation" switch.
 *
 * Only receive stable, language-independent diagnostic fields (endpoint key, issue path, stable error code, status code);
 * Dynamic server error messages are not logged to the console as specified by the control plane.
 */
const PREFIX = '[pressay-admin]';

export function devWarn(message: string, ...details: readonly unknown[]): void {
  if (import.meta.env.DEV) console.warn(`${PREFIX} ${message}`, ...details);
}

export function devError(message: string, ...details: readonly unknown[]): void {
  if (import.meta.env.DEV) console.error(`${PREFIX} ${message}`, ...details);
}
