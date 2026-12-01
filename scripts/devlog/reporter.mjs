function voiceEntries(entries) {
  return entries.filter((entry) => entry['event.name'].startsWith('voice.'));
}

function attribute(entry, key) {
  return entry?.attributes?.[key];
}

function buildVoiceDiagnostics(entries) {
  const records = voiceEntries(entries);
  if (records.length === 0) return [];
  const first = records[0];
  const last = records.at(-1);
  const failures = records.filter(
    (entry) => entry.level === 'error' || entry['event.name'].endsWith('.failed'),
  );
  const runtimes = [...new Set(records.map((entry) => entry.runtime))];
  const connections = records.find(
    (entry) => entry['event.name'] === 'voice.runtime.connections_ready',
  );
  const serverCompletion = records.find((entry) => entry['event.name'] === 'voice.flow.completed');
  const delivery = [...records]
    .reverse()
    .find((entry) => entry['event.name'] === 'voice.delivery.completed');
  return [
    `- Q1 lifecycle: first=${first['event.name']}, last=${last['event.name']}`,
    `- Q2 linkage: trace=${last.trace_id ?? 'unknown'}, operation=${last['operation.id'] ?? 'unknown'}`,
    `- Q3 runtime coverage: ${runtimes.join(' -> ')}`,
    `- Q4 readiness: connections_ready=${connections ? 'seen' : 'missing'}, latency_ms=${connections?.['event.duration'] ?? 'unknown'}`,
    `- Q5 server: completion=${serverCompletion ? 'seen' : 'missing'}, duration_ms=${serverCompletion?.['event.duration'] ?? 'unknown'}`,
    `- Q6 outcome: delivery=${delivery?.decision ?? attribute(delivery, 'voice.delivery_outcome') ?? 'unknown'}, failures=${failures.length}`,
  ];
}

export default function reportDevlog(entries) {
  return [{ title: 'voice diagnostics', lines: buildVoiceDiagnostics(entries) }];
}
