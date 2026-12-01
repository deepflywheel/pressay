import { readFileSync } from 'node:fs';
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

  it('数据发送同意页三条前的图标与桌面引导、官网隐私区各用 Gravity UI 的平台图标，不用 Unicode 符号', () => {
    const consent = read('src/app/screens/PrivacyConsentScreen.tsx');
    const desktopRoot = path.join(codeRoot, 'apps/desktop');
    const desktopIcons = readFileSync(
      path.join(desktopRoot, 'src/renderer/shared/icons.tsx'),
      'utf8',
    );
    const desktopStep = readFileSync(
      path.join(desktopRoot, 'src/renderer/onboarding/permissions-step.tsx'),
      'utf8',
    );
    const web = readFileSync(
      path.join(codeRoot, 'apps/web/src/components/home-privacy.astro'),
      'utf8',
    );
    // The only graphic source shared among three terminals is the Gravity UI icon package.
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
      const webShape = new RegExp(`\\b${id}:\\s*'([^']+)'`, 'u').exec(web)?.[1];
      expect(webShape, id).toBe(shape);
      expect(desktopIcons).toContain(
        `import ${binding} from '@iconify-icons/gravity-ui/${gravity}';`,
      );
      expect(desktopIcons).toContain(`export const ${desktopName} = gravityIcon(${binding});`);
      expect(desktopStep).toContain(`{ id: '${id}', Icon: ${desktopName} }`);
    }

    expect(consent).not.toMatch(/[☁⊘▣✦]|>🌐</u);
  });
});
