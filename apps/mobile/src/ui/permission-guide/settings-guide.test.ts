import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { settingsGuideScript, type SettingsGuideKind } from './settings-guide';

const KINDS: SettingsGuideKind[] = ['network', 'microphone', 'keyboard', 'fullAccess'];
const LOCALES = ['zh-CN', 'en-US', 'zh-TW'] as const;

describe('设置指引小窗的脚本', () => {
  it.each(KINDS)('%s：每屏恰好一个目标行，屏数与行数都在原生画得下的上限内', (kind) => {
    const native = readFileSync(
      path.resolve(__dirname, '../../../ios/PressayMobile/PictureInPictureGuide.swift'),
      'utf8',
    );
    const maxScenes = Number(/static let maxScenes = (\d+)/u.exec(native)?.[1]);
    const maxRows = Number(/static let maxRows = (\d+)/u.exec(native)?.[1]);
    for (const locale of LOCALES) {
      const script = settingsGuideScript(kind, locale, false);
      expect(script.scenes.length).toBeGreaterThan(0);
      expect(script.scenes.length).toBeLessThanOrEqual(maxScenes);
      for (const scene of script.scenes) {
        expect(scene.rows.length).toBeLessThanOrEqual(maxRows);
        expect(scene.rows.filter((row) => row.target)).toHaveLength(1);
        expect(scene.caption).not.toBe('');
        // No entry matches the semantic key "mobile.*".
        for (const text of [scene.title, scene.caption, ...scene.rows.map((row) => row.label)]) {
          expect(text).not.toMatch(/^mobile\./u);
        }
      }
    }
  });

  it('文字跟界面语言，深浅原样带给原生', () => {
    expect(settingsGuideScript('network', 'zh-CN', true)).toMatchObject({
      dark: true,
      scenes: [{ rows: [{ label: '无线数据' }] }, {}],
    });
    expect(settingsGuideScript('network', 'en-US', false).scenes[0]?.rows[0]?.label).toBe(
      'Wireless Data',
    );
    expect(settingsGuideScript('microphone', 'en-US', false).scenes).toHaveLength(1);
  });

  it('原生认得脚本里用到的每一种控件', () => {
    const native = readFileSync(
      path.resolve(__dirname, '../../../ios/PressayMobile/PictureInPictureGuide.swift'),
      'utf8',
    );
    const known = new Set([...native.matchAll(/^\s+case (\w+)$/gmu)].map((match) => match[1]));
    for (const kind of KINDS) {
      for (const scene of settingsGuideScript(kind, 'zh-CN', false).scenes) {
        for (const row of scene.rows) expect(known.has(row.control)).toBe(true);
      }
    }
  });

  it('指引与采音承载互斥：去设置前收承载，回前台先收指引再建承载，口述中不起指引', () => {
    const runtime = readFileSync(
      path.resolve(__dirname, '../../../ios/PressayMobile/PressayMobileRuntime.swift'),
      'utf8',
    );
    const open = runtime.slice(
      runtime.indexOf('func openSettingsWithGuide('),
      runtime.indexOf('@objc(showKeyboardPicker:rejecter:)'),
    );

    expect(open).toContain('guard !self.captureEnabled,');
    expect(open.indexOf('self.pictureInPicture.stop()')).toBeLessThan(
      open.indexOf('self.settingsGuide.start('),
    );
    const active = runtime.slice(
      runtime.indexOf('@objc private func applicationDidBecomeActive()'),
      runtime.indexOf('@objc private func applicationDidEnterBackground()'),
    );

    expect(active.indexOf('settingsGuide.stop()')).toBeGreaterThan(-1);
    expect(active.indexOf('settingsGuide.stop()')).toBeLessThan(
      active.indexOf('armPictureInPictureIfNeeded()'),
    );
    expect(runtime).toContain(
      'guard microphonePermissionGranted, !pictureInPicture.isActive, !settingsGuide.isRunning else {',
    );
    // Guidelines only apply to public APIs; do not touch upon the appearance-related aspects of standby “PiP Appearance”.
    const guide = readFileSync(
      path.resolve(__dirname, '../../../ios/PressayMobile/PictureInPictureGuide.swift'),
      'utf8',
    );

    expect(guide).not.toContain('PictureInPictureAppearance');
    expect(guide).not.toContain('NSSelectorFromString');
  });
});
