# Devlog Replay Baseline

Fixture: generated through `createDevlogRecord`.

## trace

```text
summary:
- total=5
- trace_ids=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
- range=2026-08-12T01:00:00.000Z -> 2026-08-12T01:00:02.520Z
- runtimes=desktop-main=3, server=2
- services=pressay-desktop=3, pressay-server=2
- levels=info=5

timeline:
- 2026-08-12T01:00:00.000Z | desktop-main | voice.run.phase.changed | level=info | op=voice-replay-1
- 2026-08-12T01:00:00.120Z | desktop-main | voice.runtime.connections_ready | level=info | op=voice-replay-1
- 2026-08-12T01:00:00.180Z | server | voice.flow.started | level=info | op=voice-replay-1
- 2026-08-12T01:00:02.400Z | server | voice.flow.completed | level=info | op=voice-replay-1
- 2026-08-12T01:00:02.520Z | desktop-main | voice.delivery.completed | level=info | op=voice-replay-1 | decision=inserted
```

## report

```text
summary:
- total=5
- trace_ids=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
- range=2026-08-12T01:00:00.000Z -> 2026-08-12T01:00:02.520Z
- runtimes=desktop-main=3, server=2
- services=pressay-desktop=3, pressay-server=2
- levels=info=5

voice diagnostics:
- Q1 lifecycle: first=voice.run.phase.changed, last=voice.delivery.completed
- Q2 linkage: trace=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, operation=voice-replay-1
- Q3 runtime coverage: desktop-main -> server
- Q4 readiness: connections_ready=seen, latency_ms=120
- Q5 server: completion=seen, duration_ms=2220
- Q6 outcome: delivery=inserted, failures=0

lifecycle:
- 2026-08-12T01:00:00.000Z | desktop-main | voice.run.phase.changed | level=info | op=voice-replay-1
- 2026-08-12T01:00:00.120Z | desktop-main | voice.runtime.connections_ready | level=info | op=voice-replay-1
- 2026-08-12T01:00:00.180Z | server | voice.flow.started | level=info | op=voice-replay-1
- 2026-08-12T01:00:02.400Z | server | voice.flow.completed | level=info | op=voice-replay-1
- 2026-08-12T01:00:02.520Z | desktop-main | voice.delivery.completed | level=info | op=voice-replay-1 | decision=inserted

key failures:
- none

retry chain:
- none

final state:
- last_event=voice.delivery.completed @ 2026-08-12T01:00:02.520Z
- operation voice-replay-1 -> voice.delivery.completed
```
