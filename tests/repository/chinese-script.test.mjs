import assert from 'node:assert/strict';
import test from 'node:test';

import { auditCatalogs } from '../../scripts/localization/chinese-script.mjs';

const catalogs = {
  'en-US': { enabled: 'Enabled' },
  'zh-CN': { enabled: '已启用' },
  'zh-TW': { enabled: '已啟用' },
};

test('正确的简繁文案通过，启和啟混写时双向报错', () => {
  assert.deepEqual(auditCatalogs(catalogs), []);
  assert.deepEqual(
    auditCatalogs({
      ...catalogs,
      'zh-CN': { enabled: '已啟用' },
      'zh-TW': { enabled: '已启用' },
    }),
    ['enabled：简中混入繁体「啟」→ 已啟用', 'enabled：繁中混入简体「启」→ 已启用'],
  );
});

test('单语调用只检查指定目录，并继续检查该语言的字形', () => {
  for (const [locale, text, problem] of [
    ['en-US', '已启用', 'enabled：英文含汉字「已启用」'],
    ['zh-CN', '已啟用', 'enabled：简中混入繁体「啟」→ 已啟用'],
    ['zh-TW', '已启用', 'enabled：繁中混入简体「启」→ 已启用'],
  ]) {
    assert.deepEqual(auditCatalogs({ [locale]: catalogs[locale] }, [locale]), []);
    assert.deepEqual(auditCatalogs({ [locale]: { enabled: text } }, [locale]), [problem]);
  }
});

test('Admin 双语目录可省略繁中，指定语言缺少条目时仍报错', () => {
  const { 'en-US': en, 'zh-CN': cn } = catalogs;
  const locales = ['en-US', 'zh-CN'];
  assert.deepEqual(auditCatalogs({ 'en-US': en, 'zh-CN': cn }, locales), []);
  assert.deepEqual(auditCatalogs({ 'en-US': en, 'zh-CN': {} }, locales), ['enabled：缺 zh-CN']);
});

test('选中的目录全部为空时对账失败', () => {
  assert.deepEqual(auditCatalogs({ 'en-US': {}, 'zh-CN': {}, 'zh-TW': {} }), [
    'en-US、zh-CN、zh-TW 目录没有文案条目',
  ]);
  assert.deepEqual(auditCatalogs({ 'zh-TW': {} }, ['zh-TW']), ['zh-TW 目录没有文案条目']);
});

test('未指定任何待检查的语言时对账失败', () => {
  assert.deepEqual(auditCatalogs(catalogs, []), ['未指定待检查的语言']);
});
