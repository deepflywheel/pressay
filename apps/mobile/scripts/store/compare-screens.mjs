#!/usr/bin/env node
// Interface screenshot baseline (acceptance layer L2): compare the raw interface captures of a candidate
// with the baseline of the last release, scene by scene. The captures are the ones the store screenshot
// generators take on the offline Release fixture (`<root>/<locale>/<scene>.png`), so no extra environment
// is needed. Unchanged scenes need no look; every changed, added or removed scene gets a highlighted
// diff image and must be confirmed by a person (acceptance case store-listing/S2) before the release.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

/** A pixel counts as changed when any channel moves more than this (0–255): absorbs encoder noise. */
export const CHANNEL_TOLERANCE = 16;
/** A scene counts as changed when more than this share of its pixels changed. */
export const CHANGED_RATIO = 0.001;

/** `{ "<locale>/<scene>": absolute path }` for every PNG one level below the root. */
export function listCaptures(root) {
  const captures = {};
  if (!existsSync(root)) return captures;
  for (const locale of readdirSync(root, { withFileTypes: true })) {
    if (!locale.isDirectory()) continue;
    for (const file of readdirSync(path.join(root, locale.name))) {
      if (file.endsWith('.png'))
        captures[`${locale.name}/${file.slice(0, -4)}`] = path.join(root, locale.name, file);
    }
  }
  return captures;
}

async function rgba(file) {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Changed-pixel share of two captures and a diff image: changed pixels red over a faded candidate. */
export async function diffCapture(baselineFile, candidateFile, diffFile) {
  const [before, after] = await Promise.all([rgba(baselineFile), rgba(candidateFile)]);
  if (before.width !== after.width || before.height !== after.height)
    return { ratio: 1, size: `${before.width}×${before.height} → ${after.width}×${after.height}` };
  const out = Buffer.alloc(after.data.length);
  let changed = 0;
  for (let i = 0; i < after.data.length; i += 4) {
    let moved = false;
    for (let c = 0; c < 4; c++)
      if (Math.abs(after.data[i + c] - before.data[i + c]) > CHANNEL_TOLERANCE) moved = true;
    if (moved) {
      changed += 1;
      out.set([255, 0, 0, 255], i);
    } else {
      for (let c = 0; c < 3; c++) out[i + c] = 255 - Math.round((255 - after.data[i + c]) * 0.25);
      out[i + 3] = 255;
    }
  }
  const ratio = changed / (after.width * after.height);
  if (diffFile && ratio > CHANGED_RATIO) {
    mkdirSync(path.dirname(diffFile), { recursive: true });
    await sharp(out, { raw: { width: after.width, height: after.height, channels: 4 } })
      .png()
      .toFile(diffFile);
  }
  return { ratio };
}

/**
 * Compare a candidate capture root with a baseline root.
 * @returns {Promise<{ scenes: { key: string, status: 'same'|'changed'|'added'|'removed', ratio?: number, size?: string, diff?: string }[], review: string[] }>}
 */
export async function compareScreens({ baseline, candidate, output }) {
  const before = listCaptures(baseline);
  const after = listCaptures(candidate);
  if (Object.keys(after).length === 0) throw new Error(`候选没有任何界面截图：${candidate}`);
  const scenes = [];
  for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    if (!before[key]) scenes.push({ key, status: 'added' });
    else if (!after[key]) scenes.push({ key, status: 'removed' });
    else {
      const diff = output ? path.join(output, 'diff', `${key}.png`) : undefined;
      const result = await diffCapture(before[key], after[key], diff);
      scenes.push({
        key,
        status: result.ratio > CHANGED_RATIO ? 'changed' : 'same',
        ratio: Number(result.ratio.toFixed(5)),
        ...(result.size ? { size: result.size } : {}),
        ...(result.ratio > CHANGED_RATIO && diff && !result.size ? { diff } : {}),
      });
    }
  }
  return { scenes, review: scenes.filter((s) => s.status !== 'same').map((s) => s.key) };
}

const STATUS = { same: '无变化', changed: '有变化', added: '新增', removed: '缺失' };

export function formatScreenReport({ scenes, review }, { baseline, candidate }) {
  return [
    '# 界面截图比对',
    '',
    `- 基线：\`${baseline}\``,
    `- 候选：\`${candidate}\``,
    `- 共 ${scenes.length} 个场景，${review.length} 个需人确认（商店与上架 S2）。`,
    '',
    '| 场景 | 结论 | 变化像素占比 | 差异图 |',
    '| --- | --- | --- | --- |',
    ...scenes.map(
      (s) =>
        `| ${s.key} | ${STATUS[s.status]} | ${s.size ?? (s.ratio === undefined ? '' : `${(s.ratio * 100).toFixed(2)}%`)} | ${s.diff ? `\`${s.diff}\`` : ''} |`,
    ),
    '',
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: {
      baseline: { type: 'string' },
      candidate: { type: 'string' },
      output: { type: 'string' },
      promote: { type: 'boolean', default: false },
    },
  });
  if (!values.baseline || !values.candidate)
    throw new Error(
      '用法：compare-screens.mjs --baseline <基线目录> --candidate <候选目录> [--output <报告目录>] | --promote',
    );
  const baseline = path.resolve(values.baseline);
  const candidate = path.resolve(values.candidate);
  if (values.promote) {
    // After the release ships, its captures become the baseline of the next one.
    rmSync(baseline, { recursive: true, force: true });
    cpSync(candidate, baseline, { recursive: true });
    process.stdout.write(`已把 ${candidate} 设为界面截图基线。\n`);
  } else {
    const output = path.resolve(values.output ?? path.join(candidate, '..', 'screen-compare'));
    rmSync(output, { recursive: true, force: true });
    mkdirSync(output, { recursive: true });
    const report = await compareScreens({ baseline, candidate, output });
    writeFileSync(path.join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(
      path.join(output, 'report.md'),
      formatScreenReport(report, { baseline, candidate }),
    );
    process.stdout.write(
      `${report.scenes.length} 个场景，${report.review.length} 个需人确认：${report.review.join('、') || '无'}\n报告：${path.join(output, 'report.md')}\n`,
    );
  }
}
