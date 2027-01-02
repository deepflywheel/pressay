import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as getAssociation } from '../apps/web/src/pages/.well-known/apple-app-site-association.js';
import { GET as getRobots } from '../apps/web/src/pages/robots.txt.js';

const codeRoot = fileURLToPath(new URL('../', import.meta.url));
const read = (file: string) => readFileSync(path.join(codeRoot, 'apps/mobile', file), 'utf8');

afterEach(() => vi.unstubAllEnvs());

describe('移动端与官网投影', () => {
  it('键盘关联域与官网 Universal Link 声明对齐', async () => {
    const entitlements = read('ios/PressayMobile/PressayMobile.entitlements');
    const signing = read('ios/Config/Pressay.xcconfig');
    const bundleId = /^DF_BUNDLE_PREFIX\s*=\s*(\S+)$/mu.exec(signing)?.[1];

    expect(bundleId, 'iOS 构建配置缺少主应用标识').toBeTruthy();

    const robots = await (await getRobots({} as never)).text();
    const sitemap = /^Sitemap:\s*(https:\/\/\S+)$/mu.exec(robots)?.[1];

    expect(sitemap, '官网 robots.txt 缺少站点地图地址').toBeTruthy();
    expect(entitlements).toContain(`<string>applinks:${new URL(sitemap!).host}</string>`);

    const appId = `A1B2C3D4E5.${bundleId}`;
    vi.stubEnv('PRESSAY_IOS_ASSOCIATED_APP_ID', appId);
    const association = await (await getAssociation({} as never)).json();

    expect(association.applinks.details).toContainEqual(
      expect.objectContaining({
        appIDs: expect.arrayContaining([appId]),
      }),
    );
  });

  it('移动端数据发送同意页和桌面引导的三项隐私说明各用 Gravity UI 的平台图标，不用 Unicode 符号', () => {
    const consent = read('src/app/features/account/PrivacyConsentScreen.tsx');
    const desktopRoot = path.join(codeRoot, 'apps/desktop');
    const desktopIcons = readFileSync(
      path.join(desktopRoot, 'src/renderer/shared/icons.tsx'),
      'utf8',
    );
    const desktopStep = readFileSync(
      path.join(desktopRoot, 'src/renderer/onboarding/permissions-step.tsx'),
      'utf8',
    );
    const gravityRoot = path.join(desktopRoot, 'node_modules/@iconify-icons/gravity-ui/data');
    for (const [id, icon, gravity, binding, desktopName] of [
      ['retention', 'cloud-off', 'cloud-slash', 'cloudSlash', 'NoRetentionIcon'],
      ['training', 'ban', 'ban', 'ban', 'NoTrainingIcon'],
      ['history', 'display', 'display', 'display', 'LocalHistoryIcon'],
    ] as const) {
      const data = readFileSync(path.join(gravityRoot, gravity[0]!, `${gravity}.js`), 'utf8');
      const shape = /d=\\"([^"\\]+)\\"/u.exec(data)?.[1];
      expect(shape, gravity).toBeTruthy();
      const mobileIcon = id === 'history' ? 'smartphone' : icon;
      const mobileShape =
        id === 'history'
          ? /d=\\"([^"\\]+)\\"/u.exec(
              readFileSync(path.join(gravityRoot, 's/smartphone.js'), 'utf8'),
            )?.[1]
          : shape;
      expect(mobileShape, mobileIcon).toBeTruthy();
      expect(read(`src/ui/icons/${mobileIcon}.svg`), mobileIcon).toContain(` d="${mobileShape}"/>`);
      expect(consent).toContain(`icon="${mobileIcon}"`);
      expect(desktopIcons).toContain(
        `import ${binding} from '@iconify-icons/gravity-ui/${gravity}';`,
      );
      expect(desktopIcons).toContain(`export const ${desktopName} = gravityIcon(${binding});`);
      expect(desktopStep).toContain(`{ id: '${id}', Icon: ${desktopName} }`);
    }

    expect(consent).not.toMatch(/[☁⊘▣✦]|>🌐</u);
  });

  it('官网隐私图用三个 SVG 区分识别服务商、设备和云端，口述音频和文字分别从设备发给识别服务商和云端', () => {
    const { JSDOM } = createRequire(import.meta.url)('jsdom');
    const web = readFileSync(
      path.join(codeRoot, 'apps/web/src/components/home-privacy.astro'),
      'utf8',
    );
    // Quote the Astro template literals so the HTML parser keeps each route label intact.
    const source: DocumentFragment = JSDOM.fragment(
      web.replaceAll(/aria-label=\{`([^`]+)`\}/gu, 'aria-label="$1"'),
    );
    const route = source.querySelector('figure.dictation-route')!;
    expect(
      [...route.children].map((part) => part.textContent.trim().replace(/\s+/gu, ' ')),
    ).toEqual([
      '{t(flow.provider)} {t(flow.providerChoice)}',
      '{t(flow.audio)}',
      '{t(flow.device)} {t(flow.localHistory)}',
      '{t(flow.context)}',
      '{t(flow.cloud)} {t(flow.textRetention)}',
    ]);
    // Only the provider and the device carry a waveform. The cloud contains two lines of text.
    const nodes = [...route.querySelectorAll<HTMLElement>('[data-node]')];
    expect(nodes.map((node) => node.dataset.node)).toEqual(['provider', 'device', 'cloud']);
    expect(
      nodes.map((node) => {
        const svg = node.querySelector('svg.route-symbol[aria-hidden="true"]')!;
        expect(svg.getAttribute('viewBox')).toBe('0 0 88 64');
        return [...svg.querySelectorAll('path')].map((part) => part.getAttribute('d'));
      }),
    ).toEqual([
      [
        'M23 9H15a6 6 0 0 0-6 6v34a6 6 0 0 0 6 6h8M65 9h8a6 6 0 0 1 6 6v34a6 6 0 0 1-6 6h-8',
        'M20 32h6c3 0 3-6 5-6s1 14 4 14 3-24 6-24 1 32 5 32 3-24 6-24 1 14 4 14 2-8 4-8 2 2 4 2h4',
      ],
      [
        'M9 46V13a4 4 0 0 1 4-4h52a4 4 0 0 1 4 4v7M50 53H12c-7 0-9-3-9-6h28l2 2h9l2-2h6',
        'M56 25a4 4 0 0 1 4-4h19a4 4 0 0 1 4 4v31a4 4 0 0 1-4 4H60a4 4 0 0 1-4-4zM67 26h5m-6 29h7',
        'M24 27v3m5-6v9m5-14v19m5-22v25m5-19v13m5-9v5',
      ],
      ['M24 53h41a16 16 0 0 0 1-32A22 22 0 0 0 24 24a14.5 14.5 0 0 0 0 29Z', 'M33 31h24M33 39h16'],
    ]);
    const legs = [...route.querySelectorAll<HTMLElement>('[data-transfer][role="img"]')];
    expect(legs.map((leg) => [leg.dataset.transfer, leg.getAttribute('aria-label')])).toEqual([
      ['audio', '${t(flow.audio)} · ${t(flow.device)} → ${t(flow.provider)}'],
      ['context', '${t(flow.context)} · ${t(flow.device)} → ${t(flow.cloud)}'],
    ]);
  });
});
