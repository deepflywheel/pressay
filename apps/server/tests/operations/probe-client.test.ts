import { readFileSync } from 'node:fs';
import { DF_CLIENT_HEADER } from '@pressay/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { desktopProbeHeaders, localDesktopHeaders } from '../../scripts/lib/probe-client.mjs';

const kind = process.platform === 'win32' ? 'pressay-windows' : 'pressay-macos';

afterEach(() => {
  vi.unstubAllEnvs();
});

it('未指定版本时，本地模拟使用服务端自身版本，生产探针仍须显式指定版本', () => {
  vi.stubEnv('PROBE_CLIENT_VERSION', undefined);
  const manifest = new URL('../../package.json', import.meta.url);
  const { version } = JSON.parse(readFileSync(manifest, 'utf8'));
  expect(localDesktopHeaders()).toEqual({ [DF_CLIENT_HEADER]: kind + '/' + version });
  expect(() => desktopProbeHeaders(undefined)).toThrow('PROBE_CLIENT_VERSION');
});

it('本地探针允许指定模拟版本，遇到不合法的显式版本时拒绝运行', () => {
  vi.stubEnv('PROBE_CLIENT_VERSION', '1.4.0');
  expect(localDesktopHeaders()).toEqual({ [DF_CLIENT_HEADER]: kind + '/1.4.0' });
  vi.stubEnv('PROBE_CLIENT_VERSION', 'v1.4.0');
  expect(() => localDesktopHeaders()).toThrow('PROBE_CLIENT_VERSION');
});
