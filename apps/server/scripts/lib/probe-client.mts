import { readFileSync } from 'node:fs';
import { CLIENT_VERSION_SCHEMA, DF_CLIENT_HEADER, formatClientHeader } from '@pressay/contracts';

/** Release probes supply the activated version. Local simulations use the checked-out desktop. */
export function desktopProbeHeaders(version: unknown) {
  const parsed = CLIENT_VERSION_SCHEMA.safeParse(version);
  if (!parsed.success)
    throw new Error('请用 PROBE_CLIENT_VERSION 指定要模拟的桌面客户端版本（MAJOR.MINOR.PATCH）');
  const kind = process.platform === 'win32' ? 'pressay-windows' : 'pressay-macos';
  return { [DF_CLIENT_HEADER]: formatClientHeader({ kind, version: parsed.data }) };
}

export function localDesktopHeaders() {
  const manifest = new URL('../../../desktop/package.json', import.meta.url);
  return desktopProbeHeaders(JSON.parse(readFileSync(manifest, 'utf8')).version);
}
