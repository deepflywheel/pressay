import { readFileSync } from 'node:fs';
import { CLIENT_VERSION_SCHEMA, DF_CLIENT_HEADER, formatClientHeader } from '@pressay/contracts';

/** Release probes must supply the activated client version explicitly. */
export function desktopProbeHeaders(version: unknown) {
  const parsed = CLIENT_VERSION_SCHEMA.safeParse(version);
  if (!parsed.success)
    throw new Error('请用 PROBE_CLIENT_VERSION 指定要模拟的桌面客户端版本（MAJOR.MINOR.PATCH）');
  const kind = process.platform === 'win32' ? 'pressay-windows' : 'pressay-macos';
  return { [DF_CLIENT_HEADER]: formatClientHeader({ kind, version: parsed.data }) };
}

export function localDesktopHeaders() {
  // Simulations default to the local server build, without requiring a desktop checkout.
  const version = process.env['PROBE_CLIENT_VERSION'];
  if (version !== undefined) return desktopProbeHeaders(version);
  const manifest = new URL('../../package.json', import.meta.url);
  return desktopProbeHeaders(JSON.parse(readFileSync(manifest, 'utf8')).version);
}
