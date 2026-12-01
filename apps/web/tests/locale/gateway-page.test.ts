import { describe, expect, it } from 'vitest';
import { readBuild } from '../support/site';

describe('语言网关', () => {
  it('网关不承载正文，只做三语入口', () => {
    const gatewayHtml = readBuild('index.html');

    expect(gatewayHtml).toContain('href="/en/"');
    expect(gatewayHtml).toContain('href="/zh-hans/"');
    expect(gatewayHtml).toContain('href="/zh-hant/"');
  });
});
