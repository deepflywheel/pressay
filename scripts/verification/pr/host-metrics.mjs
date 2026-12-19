import { readFileSync } from 'node:fs';

// Compare retained PR summaries without rerunning an old scheduling policy:
// node scripts/verification/pr/host-metrics.mjs artifacts/ci/*/host-attempts/*.json
// Legacy summary.json files can be included in the same invocation.
const name = (gate) => '验证 pressay/' + gate;
const hosts = ['ios-host', 'macos-host', 'web-e2e', 'e2e'];
const start = (step) => Date.parse(step.startedAt);
const end = (step) => Date.parse(step.finishedAt);
const overlap = (a, b) => Math.max(0, Math.min(end(a), end(b)) - Math.max(start(a), start(b)));

export function hostMetrics(summaries) {
  const groups = new Map();
  const seen = new Set();
  for (const summary of summaries) {
    const gates = hosts.filter((gate) => summary.plannedSteps?.includes(gate));
    if (!gates.includes('macos-host') || !gates.includes('ios-host')) continue;
    const find = (gate) => summary.steps.find((step) => step.name === name(gate));
    const mac = find('macos-host'),
      ios = find('ios-host'),
      e2e = find('e2e');
    if (!mac && !ios) continue;
    // Only attribute unlabelled historical runs to the old policy when overlap was observed.
    const policy =
      (mac ?? ios).hostSchedule ?? (mac && ios && overlap(mac, ios) > 0 ? 'overlap' : null);
    if (!policy) continue;
    if (summary.head && summary.startedAt) {
      const id = JSON.stringify([summary.head, summary.startedAt]);
      if (seen.has(id)) continue;
      seen.add(id);
    }
    const key = [policy, ...gates].join(',');
    if (!groups.has(key))
      groups.set(key, {
        policy,
        gates,
        attempts: 0,
        failures: 0,
        completeMs: [],
        iosE2eOverlapMs: [],
      });
    const group = groups.get(key);
    group.attempts++;
    const steps = gates.map(find);
    if (steps.some((step) => step?.status !== 'passed' || step.exitCode !== 0)) {
      group.failures++;
      continue;
    }
    if (steps.some((step) => !(end(step) >= start(step))))
      throw new Error('Invalid host step timing');
    group.completeMs.push(Math.max(...steps.map(end)) - Math.min(...steps.map(start)));
    if (e2e) group.iosE2eOverlapMs.push(overlap(ios, e2e));
  }
  return Array.from(groups.values(), (group) => ({
    ...group,
    failureRate: group.failures / group.attempts,
  }));
}

if (import.meta.main) {
  const paths = process.argv.slice(2);
  if (!paths.length) throw new Error('Expected at least one archived PR summary');
  console.log(
    JSON.stringify(
      hostMetrics(paths.map((file) => JSON.parse(readFileSync(file, 'utf8')))),
      null,
      2,
    ),
  );
}
