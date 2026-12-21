import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  expectAppearsBefore,
  mobileRoot,
} from '../support/mobile-source';

describe('应用商店截图生成与上传', () => {
  it('商店截图是断网 fixture 里的八张卖点图，按语言整组替换上传', () => {
    type Segment = { text: string; removed?: boolean };
    type Shot = {
      file: string;
      scene: string;
      title: string;
      subtitle?: string;
      spoken?: Segment[] | string;
      draft?: string;
      instruction?: string;
      places?: string[];
      typingWpm?: number;
      voiceWpm?: number;
      languages?: string[];
      target?: number;
      banner?: string;
    };
    type Locale = {
      shots: Shot[];
      history: unknown[];
      messageDraft: string;
      contact: { name: string; monogram: string };
    };
    const shots = JSON.parse(read('store/app-store/screenshots.json')) as Record<string, Locale>;
    const generator = read('scripts/store/generate-app-store-screenshots.mjs');
    const connect = read('scripts/store/app-store-connect.mjs');
    const sync = connect
      .split('async function syncScreenshots() {')[1]
      .split('async function inspectReleaseStatus')[0];

    for (const locale of Object.values(shots)) {
      expect(locale.shots.map((shot) => [shot.file, shot.scene])).toEqual([
        ['01-slogan.png', 'slogan'],
        ['02-speed.png', 'speed'],
        ['03-filler.png', 'filler'],
        ['04-format.png', 'format'],
        ['05-write.png', 'write'],
        ['06-translate.png', 'translate'],
        ['07-any-app.png', 'anyApp'],
        ['08-privacy.png', 'privacy'],
      ]);
      // Each has only one title, no subtitle.
      for (const shot of locale.shots) {
        expect(shot.title.trim()).not.toBe('');
        expect(shot.subtitle).toBeUndefined();
      }
      const scene = Object.fromEntries(locale.shots.map((shot) => [shot.scene, shot]));
      // In the original text of the mantra "Go Oral Chant One," there are words that have been crossed out and other words that remain intact. The final version is compiled from the fragments left in the script, without creating a separate document.
      const spoken = scene.filler.spoken as Segment[];
      expect(
        spoken.some((segment) => segment.removed) && spoken.some((segment) => !segment.removed),
      ).toBe(true);
      expectSourceToContain(generator, 'keptText(shots.filler)');
      for (const name of ['format', 'write', 'translate', 'anyApp'])
        expect(scene[name].draft?.trim()).toBeTruthy();
      expect(typeof scene.format.spoken === 'string' && scene.format.spoken.trim()).toBeTruthy();
      // Writing a card is a writing requirement; translating a card is the original text. The area selected on the keyboard must be included in the commonly used translation targets of the account (up to three areas).
      expect(scene.write.instruction?.trim()).toBeTruthy();
      expect(
        typeof scene.translate.spoken === 'string' && scene.translate.spoken.trim(),
      ).toBeTruthy();
      expect(scene.translate.languages?.length).toBeGreaterThan(0);
      expect(scene.translate.languages?.length).toBeLessThanOrEqual(3);
      expect(scene.translate.languages?.[scene.translate.target ?? -1]).toBeTruthy();
      expect(scene.anyApp.places?.length).toBeGreaterThan(0);
      // A banner reads, "Audio is not processed through our own servers, a fact that has been disclosed."
      expect(scene.privacy.banner?.trim()).toBeTruthy();
      // Replace the demonstration number in the "Information" title with a fictional contact name; neither the name nor the initials of the avatar can be a number.
      expect(locale.contact.name.trim()).not.toMatch(/^[\d\s()+-]*$/u);
      expect([...locale.contact.monogram]).toHaveLength(1);
      expect(locale.messageDraft.trim()).not.toBe('');
      // The demonstration history schedule has only five slots (before 9:41 in the status bar).
      expect(locale.history.length).toBeGreaterThan(0);
      expect(locale.history.length).toBeLessThanOrEqual(5);
    }
    // Network disconnection fixture: Does not read any real credentials, nor logs in with a production account.
    for (const source of [generator, read('scripts/store/store-screenshots.mjs')]) {
      expect(source).not.toMatch(/sops|PRESSAY_(?:IOS|PLAY)_REVIEW_OTP|process\.env\.APPLE_API/u);
    }
    // The supplement only includes the App Group; writing application-identifier will cause the Simulator to refuse to launch the process.
    expectSourceToContain(generator, 'com.apple.security.application-groups');
    expect(generator).not.toContain('<key>application-identifier</key>');
    expectSourceToContain(generator, 'showsPressayKeyboard(destination)');
    // There may be other sessions running on the same machine. Using idb: Only cancel the companion of the current device, not use the global idb kill to interrupt others' connections.
    expect(generator).not.toMatch(/run\(idb, \['kill'\]/u);
    expectSourceToContain(generator, "run(idb, ['disconnect', udid]");
    expectSourceToContain(generator, '`idb_companion --udid ${udid}`');
    // Translate the keyboard stoppage in the real package to the translation target selection. The commonly used translation targets are written into the demonstration account.
    expectSourceToContain(
      generator,
      "captureMessages(system, shots.translate.draft, file('translate'), {choose: shots.translate})",
    );
    expectSourceToContain(generator, 'matchesDraft(message, text)');
    expectSourceToContain(generator, 'matchesDraft(title, text)');
    expectSourceToContain(
      read('scripts/store/store-screenshots.mjs'),
      "translationLanguages: locale.shots.find((shot) => shot.scene === 'translate').languages",
    );

    expectSourceToContain(
      generator,
      'renameConversation(raw[name].file, raw[name].band.header, locale.contact, store)',
    );
    expect(sync).toContain("method: 'DELETE'");
    expect(sync).toContain("'COMPLETE'");
    expect(sync).not.toContain('fileName');
  });

  it('Play 商店截图是模拟器断网 fixture 里的同一套八张图', () => {
    const generator = read('scripts/store/generate-play-store-screenshots.mjs');
    // Scenes, titles, and demo text are all from the App Store version. The synthesis and demo data generators share the same implementation.
    expectSourceToContain(generator, "from './store-screenshots.mjs'");
    expect(read('scripts/store/generate-app-store-screenshots.mjs')).toContain(
      "from './store-screenshots.mjs'",
    );
    expect(existsSync(path.join(mobileRoot, 'store/play-store/screenshots.json'))).toBe(false);
    // Even a single app's network blocking doesn't work (demonstration shows tokens reach production), the entire device must be disconnected from the network and confirmed that there is no default network connection.
    expectSourceToContain(
      generator,
      "shell('svc wifi disable; svc data disable; settings put global mobile_data 0')",
    );
    expectAppearsBefore(generator, 'await ensureOffline();', "adb(['install', '-r', '-g', apk]");
    // After the framework restarts, confirm the disconnection again before writing the demonstration data.
    expectAppearsBefore(
      generator.split('async function switchSystemLocale')[1],
      'await ensureOffline();',
      'selectKeyboard();',
    );

    expectSourceToContain(generator, "'Active default network: none'");
    // Mobile data will be restored by the system after the framework restarts: DNS points to an unreachable address from the start, disconnected again before the app is launched, and the assertion demonstration session is still ongoing after the session is completed.
    expectSourceToContain(generator, "const BLACKHOLE_DNS = '192.0.2.1'");
    expectSourceToContain(generator, '-dns-server ${BLACKHOLE_DNS}');
    expectAppearsBefore(
      generator.split('async function captureHistory')[1],
      'await ensureOffline();',
      'am start -W -n',
    );

    expectSourceToContain(generator, "failWith('演示会话被清掉了：有请求出了网，截图作废')");
    expect(generator).not.toContain('set-package-networking-enabled');
    // Only install productionQa from the same origin as the Release, without reading signature materials or any real credentials.
    expectSourceToContain(generator, "const packageName = 'com.deepflywheel.pressay.qa'");
    expect(generator).not.toMatch(/sops|DF_ANDROID_|PRESSAY_(?:IOS|PLAY)_REVIEW_OTP/u);
    // Rootable Google APIs images; each round of temporary AVD cold start and data clearing, and the entire device is deleted at the end.
    expectSourceToContain(
      generator,
      "const SYSTEM_IMAGE = 'system-images/android-36/google_apis/arm64-v8a'",
    );
    expectSourceToContain(generator, '-no-snapshot -wipe-data');
    // Fictitious contacts are only created in the simulator; the numbers are fictitious North American 555-01xx segment.
    expect(generator.match(/number: '\+1\d{3}55501\d{2}'/gu)).toHaveLength(3);
    expectSourceToContain(generator, "file('translate'), {choose: shots.translate}");

    expectSourceToContain(generator, 'showsPressayKeyboard(png)');
    // The Play requirement states that the long side should not exceed twice the short side; only at 9:16 is it eligible to enter the recommended area.
    expectSourceToContain(generator, 'canvas: {width: 1440, height: 2560}');
  });
});
