/**
 * Shared bookkeeping for the scripted acceptance runners: per-case checks, verdicts, and the
 * results files. A check is `pass`, `fail`, or `skipped` (the run could not judge it); a skipped
 * criterion never counts as passed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MARK = { pass: '通过', fail: '失败', partial: '部分', error: '出错', skipped: '未判' };

export const brief = (text, limit = 120) => {
  const flat = String(text).replace(/\n/gu, '⏎');
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
};

export function createChecks(evidenceDirectory) {
  const checks = [];
  const observations = {};
  return {
    checks,
    observations,
    pass: (name, detail = '') => checks.push({ name, status: 'pass', detail }),
    fail: (name, detail = '') => checks.push({ name, status: 'fail', detail }),
    skip: (name, detail = '') => checks.push({ name, status: 'skipped', detail }),
    check(name, condition, detail = '') {
      checks.push({ name, status: condition ? 'pass' : 'fail', detail });
      return Boolean(condition);
    },
    note(key, value) {
      observations[key] = value;
    },
    evidence(name, content) {
      const file = path.join(evidenceDirectory, name);
      writeFileSync(
        file,
        typeof content === 'string' || Buffer.isBuffer(content)
          ? content
          : JSON.stringify(content, null, 2),
      );
      return file;
    },
  };
}

const verdict = (checks) => {
  if (checks.some((check) => check.status === 'fail')) return 'fail';
  if (checks.length === 0) return 'error';
  return checks.some((check) => check.status === 'skipped') ? 'partial' : 'pass';
};

/**
 * Runs the selected cases in order. `makeContext(directory)` builds the per-case context,
 * `beforeCase` and `afterCase` bracket each case. Returns the results.
 */
export async function runCases({ cases, out, makeContext, beforeCase, afterCase }) {
  const results = [];
  for (const item of cases) {
    const directory = path.join(out, item.id);
    mkdirSync(directory, { recursive: true });
    const context = makeContext(directory);
    const startedAt = Date.now();
    let error = null;
    process.stdout.write(`${item.id} … `);
    try {
      if (beforeCase) await beforeCase(item);
      await item.run(context);
    } catch (caught) {
      error = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught);
      context.fail('脚本执行出错', error.split('\n')[0]);
    } finally {
      if (afterCase) await Promise.resolve(afterCase(item)).catch(() => {});
    }
    const result = {
      id: item.id,
      title: item.title,
      status: error ? 'error' : verdict(context.checks),
      seconds: Math.round((Date.now() - startedAt) / 1000),
      checks: context.checks,
      observations: context.observations,
      error,
      evidence: path.relative(out, directory),
    };
    writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
    results.push(result);
    console.log(`${MARK[result.status]}（${result.seconds} 秒）`);
    for (const check of result.checks.filter((entry) => entry.status !== 'pass')) {
      console.log(
        `    ${MARK[check.status]}：${check.name}${check.detail ? ` — ${check.detail}` : ''}`,
      );
    }
  }
  return results;
}

/** Writes results.json and results.md; returns the exit code (0 all passed, 3 unjudged, 1 failed). */
export function writeResults({ out, title, notes, summary, results }) {
  const totals = Object.fromEntries(
    ['pass', 'partial', 'fail', 'error'].map((status) => [
      status,
      results.filter((result) => result.status === status).length,
    ]),
  );
  writeFileSync(
    path.join(out, 'results.json'),
    JSON.stringify({ ...summary, totals, results }, null, 2),
  );
  const lines = [
    `# ${title}`,
    '',
    ...notes.map((note) => `- ${note}`),
    `- 证据目录：\`${out}\``,
    '',
    '| 用例 | 结论 | 耗时 | 未通过或未判的判据 |',
    '| --- | --- | --- | --- |',
    ...results.map((result) => {
      const open = result.checks
        .filter((check) => check.status !== 'pass')
        .map(
          (check) =>
            `${MARK[check.status]}：${check.name}${check.detail ? `（${check.detail.replace(/\|/gu, '／')}）` : ''}`,
        )
        .join('<br>');
      return `| ${result.id} | ${MARK[result.status]} | ${result.seconds} 秒 | ${open || '—'} |`;
    }),
    '',
  ];
  writeFileSync(path.join(out, 'results.md'), lines.join('\n'));
  console.log(`\n${JSON.stringify(totals)}\n${path.join(out, 'results.md')}`);
  if (totals.fail + totals.error > 0) return 1;
  return totals.partial > 0 ? 3 : 0;
}

/**
 * Picks the cases of one run. `only` (comma-separated identifiers) wins over everything; a full
 * run leaves out the cases in `skip` and those not meant for `platform`. Cases marked
 * `standalone` change state other cases depend on (account, onboarding), so they go last.
 */
export function selectCases(cases, { only, skip, platform }) {
  const applies = (item) => !item.platforms || !platform || item.platforms.includes(platform);
  if (only) {
    return only
      .split(',')
      .map((id) => {
        const found = cases.find((item) => item.id === id.trim());
        if (!found) throw new Error(`unknown case ${id}; use --list`);
        return found;
      })
      .filter((item) => {
        // A case named with --only still runs only where the checklist applies it.
        if (applies(item)) return true;
        console.warn(`skipped ${item.id}: only for ${item.platforms.join(', ')}, not ${platform}`);
        return false;
      });
  }
  const skipped = new Set((skip ?? '').split(',').map((id) => id.trim()));
  const kept = cases.filter((item) => !skipped.has(item.id) && applies(item));
  return [...kept.filter((item) => !item.standalone), ...kept.filter((item) => item.standalone)];
}
