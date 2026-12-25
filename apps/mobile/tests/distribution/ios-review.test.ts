import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  assertRejectedItems,
  assertReport,
  assertRows,
  digestArchive,
  enforceFindings,
  parseOfficialPage,
  readOfficialSources,
  scanSources,
  scanText,
  ACCEPTED_RISK,
  sourceUrls,
  submissionIds,
  supplementalIds,
} from '../../scripts/store/ios-review/index.mjs';

let base: string;
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'pressay-ios-review-'));
  writeFileSync(path.join(base, 'proof.txt'), '实际候选操作、观察结果及证据索引');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
const rows = (ids: string[]) =>
  ids.map((id) => ({
    id,
    status: 'pass',
    reason: '已逐项验证此编号全部子要求，实际观察与预期一致',
    evidence: ['proof.txt'],
  }));
function fixture() {
  const config = { appId: 'test-app', version: '1.2.0', build: '60' };
  const official = {
    sources: { guidelines: { url: sourceUrls.guidelines, sha256: 'current-content' } },
    ids: ['2.5.1', '4.4.1'],
  };
  const report = {
    schema: 1,
    head: 'head-a',
    ...config,
    reviewer: '测试执行方',
    checkedAt: new Date().toISOString(),
    sources: structuredClone(official.sources),
    guidelines: rows(official.ids),
    supplemental: rows(supplementalIds),
    submission: rows(submissionIds),
    archiveDigest: 'binary-a',
    resolvedItems: [],
  };
  return {
    report,
    context: { head: 'head-a', config, official, stage: 'submit', base, archiveDigest: 'binary-a' },
  };
}

it.each([{ prefix: [] }, { prefix: ['--'] }])(
  '模板 CLI 接受参数前缀 $prefix，缺少输出路径时先报告用法',
  ({ prefix }) => {
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../../scripts/store/ios-review/index.mjs', import.meta.url)),
        ...prefix,
        'template',
      ],
      { encoding: 'utf8', timeout: 5_000 },
    );

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('用法：index.mjs template <Git 外检查记录.json>');
    expect(result.stderr).not.toContain('未知 iOS 条款检查阶段');
  },
);

it('官方 HTML 按结构取正文和全部编号，包含命名锚点和字母子项，忽略导航与脚本', () => {
  const result = parseOfficialPage(`<nav>not policy</nav><main><h3 id="safety">Safety</h3>
    <li data-sidenav="3.1.2 Subscriptions"><strong>3.1.2</strong> ${'actual policy '.repeat(12)}
    <li id="permissible-uses"><strong>3.1.2(a)</strong> requirements</li></li>
    <li id="2.5.1"><strong>2.5.1</strong> Public APIs</li><li id="6.1">Future chapter</li>
    <script>hidden script</script></main>`);

  expect(result.ids).toEqual(['2.5.1', '3.1.2', '3.1.2(a)', '6.1']);
  expect(result.sections).toContain('safety');
  expect(result.text).not.toMatch(/not policy|hidden script/u);
});

it('官方不可读取、页面失配或五章不完整均不能生成绿灯', async () => {
  await expect(
    readOfficialSources(vi.fn().mockResolvedValue({ ok: false, status: 503 })),
  ).rejects.toThrow(/无法读取/u);
  expect(() => parseOfficialPage('<main>Access denied</main>')).toThrow();
  await expect(
    readOfficialSources(
      vi.fn().mockResolvedValue({
        ok: true,
        text: async () =>
          `<main>${'incomplete '.repeat(20)}<li id="2.5.1"></li><li id="4.4.1"></li><li id="5.1.1"></li></main>`,
      }),
    ),
  ).rejects.toThrow(/不完整/u);
});

it('完整记录可放行，源码阶段不冒充真机或 Archive 证据', () => {
  const { report, context } = fixture();

  expect(() => assertReport(report, context)).not.toThrow();
  expect(() =>
    assertReport({ ...report, submission: [], archiveDigest: '' }, { ...context, stage: 'source' }),
  ).not.toThrow();
  expect(() => assertReport({ ...report, submission: [] }, context)).toThrow(/不完整/u);
});

it('已检查但尚无明确结论的准则与补充要求输出风险并允许继续', () => {
  const { report, context } = fixture();
  const risk = {
    ...rows(['2.5.4'])[0],
    status: 'risk',
    reason: '已核对 PiP 采音承载用途，Apple 对此具体方案尚无明确审核结论',
  };
  const risks = assertReport(
    {
      ...report,
      guidelines: [...report.guidelines, risk],
      supplemental: report.supplemental.map((row) => ({ ...row, status: 'risk' })),
    },
    { ...context, official: { ...context.official, ids: [...context.official.ids, risk.id] } },
  );
  const warn = vi.fn();

  expect(() => enforceFindings(risks, warn)).not.toThrow();
  expect(warn).toHaveBeenCalledTimes(1 + supplementalIds.length);
  expect(warn.mock.calls[0][0]).toMatch(/风险提示.*2.5.4.*尚无明确审核结论/u);
});

it('风险必须完成说明与留证，明确违反和正式审核缺证不能降级为风险', () => {
  const { report, context } = fixture();
  for (const row of [
    { ...report.guidelines[0], status: 'risk', reason: '' },
    { ...report.guidelines[0], status: 'risk', evidence: [] },
    { ...report.guidelines[0], status: 'violation' },
  ])
    expect(() =>
      assertReport({ ...report, guidelines: [row, report.guidelines[1]] }, context),
    ).toThrow();

  expect(() =>
    assertReport(
      { ...report, submission: report.submission.map((row) => ({ ...row, status: 'risk' })) },
      context,
    ),
  ).toThrow();
  expect(() =>
    enforceFindings(scanText('NSClassFromString("LSApplicationWorkspace")', 'main'), vi.fn()),
  ).toThrow(/2.5.1/u);
});

it('少条款、多条款、重复编号、待确认与无理由不适用均阻断', () => {
  const { report, context } = fixture();
  for (const guidelines of [
    report.guidelines.slice(1),
    [...report.guidelines, ...rows(['new'])],
    [report.guidelines[0], report.guidelines[0]],
    [{ ...report.guidelines[0], status: 'pending' }, report.guidelines[1]],
    [{ ...report.guidelines[0], status: 'not-applicable', reason: '' }, report.guidelines[1]],
  ])
    expect(() => assertReport({ ...report, guidelines }, context)).toThrow();

  expect(() =>
    assertRows([{ ...rows(['x'])[0], status: 'not-applicable' }], ['x'], base, '条款'),
  ).not.toThrow();
  expect(() =>
    assertReport(
      {
        ...report,
        submission: report.submission.map((row) => ({ ...row, status: 'not-applicable' })),
      },
      context,
    ),
  ).toThrow();
});

it('HEAD、版本、build、条款正文、新增编号或 Archive 变化使旧记录失效', () => {
  const { report, context } = fixture();
  for (const field of ['head', 'appId', 'version', 'build', 'archiveDigest']) {
    expect(() => assertReport({ ...report, [field]: 'changed' }, context)).toThrow();
  }

  expect(() =>
    assertReport(report, {
      ...context,
      official: { ...context.official, ids: [...context.official.ids, '2.5.19'] },
    }),
  ).toThrow();
  expect(() =>
    assertReport(report, {
      ...context,
      official: {
        ids: context.official.ids,
        sources: { guidelines: { url: sourceUrls.guidelines, sha256: 'updated' } },
      },
    }),
  ).toThrow(/条款变化/u);
  expect(() => assertReport({ ...report, checkedAt: '2000-01-01' }, context)).toThrow(/时间/u);
  expect(() => assertReport({ ...report, checkedAt: '2099-01-01' }, context)).toThrow(/时间/u);
});

it('不存在、空文件、越界和符号链接逃逸不能充当检查证据', () => {
  writeFileSync(path.join(base, 'empty.txt'), '');
  symlinkSync(path.resolve('package.json'), path.join(base, 'outside.txt'));
  for (const evidence of [
    [],
    ['missing'],
    ['empty.txt'],
    ['/etc/hosts'],
    ['../outside'],
    ['outside.txt'],
  ]) {
    expect(() => assertRows([{ ...rows(['x'])[0], evidence }], ['x'], base, '条款')).toThrow();
  }
});

it('未登记接受的私有 API 即使声称测试通过也阻断，已接受风险的三项降为提示，公开 API 不误判', () => {
  expect(scanText('NSClassFromString("LSApplicationWorkspace")', 'main')).toContainEqual(
    expect.objectContaining({ id: '2.5.1', status: 'violation' }),
  );
  expect(
    scanText('"AVPictureInPicturePlatformAdapter"; "_proxyControlsStyle"', 'pip')[0],
  ).toMatchObject({ id: '2.5.1', status: 'risk', reason: expect.stringContaining(ACCEPTED_RISK) });
  expect(scanText('"_UIKeyboardArbiterClient"', 'keyboard')[0]).toMatchObject({
    id: '2.5.1',
    status: 'risk',
    reason: expect.stringContaining(ACCEPTED_RISK),
  });
  expect(
    scanText(
      '"pressay://standby-recovery"; application.open(url, options: [:])',
      'keyboard',
      true,
    )[0],
  ).toMatchObject({ id: '4.4.1', status: 'risk', reason: expect.stringContaining(ACCEPTED_RISK) });
  expect(
    scanText('AVPictureInPictureController; UIApplication.openSettingsURLString', 'public'),
  ).toEqual([]);
  for (const dir of ['PressayMobile', 'PressayKeyboard', 'Shared'])
    mkdirSync(path.join(base, 'ios', dir), { recursive: true });
  writeFileSync(path.join(base, 'ios/Shared/Old.m'), 'LSApplicationWorkspace');

  expect(() => scanSources(base)).toThrow(/停止发布/u);
});

it('极小 PiP 承载保持为风险提示，单独存在时不阻断源码检查', () => {
  for (const dir of ['PressayMobile', 'PressayKeyboard', 'Shared'])
    mkdirSync(path.join(base, 'ios', dir), { recursive: true });
  writeFileSync(
    path.join(base, 'ios/PressayMobile/PictureInPictureStandby.swift'),
    'class PictureInPictureStandby { var controller: AVPictureInPictureController?; let aspectRatio = 5280.0 }',
  );
  const warn = vi.fn();

  expect(scanSources(base, warn)).toEqual([
    expect.objectContaining({ id: '2.5.4', status: 'risk' }),
  ]);
  expect(warn).toHaveBeenCalledOnce();
  expect(warn.mock.calls[0][0]).toMatch(/风险提示.*保留功能/u);
});

it('风险与明确违反分别报告：已接受的 PiP 非公开接口只提示，同文件里未接受的私有 API 仍阻断', () => {
  const accepted = scanText(
    'PictureInPictureStandby; AVPictureInPictureController; "_proxyControlsStyle"',
    'pip',
  );
  const warn = vi.fn();
  expect(
    enforceFindings(accepted, warn)
      .map((item: { id: string }) => item.id)
      .sort(),
  ).toEqual(['2.5.1', '2.5.4']);
  expect(warn).toHaveBeenCalledTimes(2);
  const mixed = scanText(
    'PictureInPictureStandby; AVPictureInPictureController; "_proxyControlsStyle"; LSApplicationWorkspace',
    'pip',
  );
  expect(() => enforceFindings(mixed, vi.fn())).toThrow(/2.5.1.*公开应用管理接口/su);
});

it('键盘只有 URL 字符串时提示待核对；实际开 App 调用为已接受风险，同样只提示', () => {
  const warn = vi.fn();

  expect(() =>
    enforceFindings(scanText('"pressay://keyboards"', 'keyboard', true), warn),
  ).not.toThrow();
  expect(warn.mock.calls[0][0]).toMatch(/风险提示.*尚不足以确认实际跳转/u);
  expect(() =>
    enforceFindings(
      scanText('"pressay://keyboards"; current.perform(legacy, with: url)', 'keyboard', true),
      warn,
    ),
  ).not.toThrow();
  expect(warn.mock.calls[1][0]).toMatch(/风险提示.*4.4.1.*书面接受风险/u);
});

it('实际包内容、路径或符号链接目标变化均改变 Archive 摘要', () => {
  const first = digestArchive(base);
  writeFileSync(path.join(base, 'proof.txt'), '替换实际二进制');

  expect(digestArchive(base)).not.toBe(first);
  const second = digestArchive(base);
  symlinkSync('proof.txt', path.join(base, 'link'));

  expect(digestArchive(base)).not.toBe(second);
  symlinkSync(path.resolve('package.json'), path.join(base, 'escape'));

  expect(() => digestArchive(base)).toThrow(/越出/u);
});

it('未修复拒审项、无证据和其他版本条目不能自动标记 resolved', () => {
  const item = {
    id: 'rejected-item',
    attributes: { state: 'REJECTED' },
    relationships: { appStoreVersion: { data: { id: 'version-a' } } },
  };

  expect(() => assertRejectedItems([item], 'version-a', { resolvedItems: [] }, base)).toThrow(
    /缺少修复/u,
  );
  const report = { resolvedItems: [{ ...rows(['rejected-item'])[0], guideline: '2.5.1' }] };

  expect(() => assertRejectedItems([item], 'version-a', report, base)).not.toThrow();
  expect(() => assertRejectedItems([item], 'version-b', report, base)).toThrow(/不属于当前版本/u);
  expect(() =>
    assertRejectedItems(
      [item],
      'version-a',
      { resolvedItems: [{ ...report.resolvedItems[0], status: 'pending' }] },
      base,
    ),
  ).toThrow();
  expect(() =>
    assertRejectedItems(
      [item],
      'version-a',
      { resolvedItems: [{ ...report.resolvedItems[0], status: 'risk' }] },
      base,
    ),
  ).toThrow();
});
