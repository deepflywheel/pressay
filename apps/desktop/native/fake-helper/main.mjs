#!/usr/bin/env node
/**
 * pressay-fake-helper
 *
 * The third implementation of the same set of stdio JSONL protocol, alongside mac-helper and windows-helper.
 * Its existence is not for 'saving effort', but for resource utilization: a true helper should handle event tapping, read AX,
 * Replace the clipboard, write on the real front end—these are the only and non-derivable resources of the whole machine, use them wisely.
 * The testing cannot share a machine with humans. The proxy transfers the same protocol semantics into a pure user-mode process.
 * Thus, the majority of verifications have been downgraded from "host-exclusive" to "derived-exclusive". See the verification rules.
 *
 * It must run alongside the real implementation in tests/native/protocol/helper-contract-cases.ts; without those contractual constraints.
 * The stand-in will drift silently, and layer-based operations are just using fake green lights to gain speed.
 *
 * Scenario Injection (all optional):
 *   PRESSAY_FAKE_HELPER_SCENARIO        Scene JSON file, reread upon each request, modifications allowed during testing
 *   PRESSAY_FAKE_HELPER_JOURNAL        JSONL Flow, recording each command received and delivery results
 *
 * Can be run independently, convenient for troubleshooting compared to the actual helper:
 *   echo '{"id":"1","cmd":"permissions"}' | node native/fake-helper/main.mjs
 */

import { appendFileSync, readFileSync } from 'node:fs';

const scenarioPath = process.env['PRESSAY_FAKE_HELPER_SCENARIO'] ?? null;
const journalPath = process.env['PRESSAY_FAKE_HELPER_JOURNAL'] ?? null;

/**
 * Default scenario description: A newly installed host with assisted functionality authorized, with editable targets on the front end.
 * The microphone has not been questioned yet. This is the most honest initial value under the newly created userData directory.
 * Also ensure that both "permission prompt" and "screen delivery" can be verified in the same startup process.
 */
const DEFAULT_SCENARIO = {
  accessibility: true,
  microphone: 'not-determined',
  context: {
    appBundleId: 'ai.pressay.fake-target',
    appName: 'Fake Target',
    appPid: 4242,
    focusTargetId: 'fake-target-field',
    windowId: 'fake-target-window',
    accessibility: true,
    secure: false,
    editable: true,
  },
  /** When set to true, insert-text will execute injection_failed to verify the downgrade path. */
  injectionFails: false,
  /**
   * `selection` Selected text in the command return: null, meaning no selection.
   * Scenario can be rewritten midway to indicate "the previous selection has changed before writing back".
   */
  selectedText: null,
  /**
   * `field-context` Snapshot of the input box for commands.
   * When `fullFieldContent` is null, the value is provided by the internal state of the process: if insert-text is successful, the written text will be appended at the end.
   * The scenario can be rewritten midway to indicate that "the user has changed the text just written"; `readable` is used to falsely indicate that the main text is not readable.
   */
  field: { readable: true, fullFieldContent: null, cursorOffset: null, reason: null },
  /**
   * Window position with surface anchoring. The default is for the same foreground application in the context.
   * Window geometry; the scene can be changed to `{ found: false, reason: "no_window" }` representation with lost anchor points.
   */
  anchor: { found: true, pid: 4242, x: 120, y: 80, width: 800, height: 600 },
  /**
   * The system bar (Dock / taskbar) is currently occupying the space at the bottom of the screen where the surface is located.
   * `null` indicates non-occurrence of events—the landing point of the host-neutral events should not depend on the Dock configuration of the machine running the test case.
   * The bottom surface is therefore stable and lies on the physical bottom edge. A number is used to indicate that the 'bottom bar is present, and the upper edge is here'.
   */
  systemBarTop: null,
};

/** Internal process state: Only these can be changed by commands; the rest are determined by scenarios. */
const state = {
  keyMonitorRunning: false,
  captureMode: false,
  boundKeys: [],
  /** Input box text when not covered by scenarios: Added upon successful injection. */
  fieldContent: '',
  observeReturn: false,
};

/**
 * Request a reread of the scenario file each time.
 *
 * Caching can prevent cases where "host state changes during testing" from being captured, and that is precisely what the proxy is designed to avoid.
 * The main increment of the real helper: The authorization of the real host cannot change arbitrarily in the test cases.
 */
function scenario() {
  if (!scenarioPath) return DEFAULT_SCENARIO;
  try {
    const overrides = JSON.parse(readFileSync(scenarioPath, 'utf8'));
    return {
      ...DEFAULT_SCENARIO,
      ...overrides,
      context: { ...DEFAULT_SCENARIO.context, ...(overrides.context ?? {}) },
      field: { ...DEFAULT_SCENARIO.field, ...(overrides.field ?? {}) },
    };
  } catch {
    return DEFAULT_SCENARIO;
  }
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function emitResult(id, data) {
  emit({ type: 'result', id, ok: true, data });
}

function emitFailure(id, message) {
  emit({ type: 'result', id, ok: false, error: message });
}

function journal(entry) {
  if (!journalPath) return;
  try {
    appendFileSync(journalPath, `${JSON.stringify(entry)}\n`);
  } catch {
    // Flow is evidence, not a factual source; it should not affect the behavior being tested.
  }
}

const clockId = 'fake-helper-monotonic';

function emitBoundKeys(pressed) {
  if (!state.keyMonitorRunning) return;
  const event = {
    type: 'keys',
    pressed,
    at: performance.now(),
    clockId,
  };
  journal({ cmd: 'signal-keys', ...event });
  emit(event);
}

function permissionSnapshot() {
  const current = scenario();
  return {
    accessibility: current.accessibility === true,
    microphone: current.microphone ?? 'not-determined',
    keyMonitorRunning: state.keyMonitorRunning,
  };
}

function insertText(id, object) {
  if (
    object.requireEmptySelection === true &&
    (scenario().selectedText || object.expectedTargetId !== scenario().context.focusTargetId)
  ) {
    emitResult(id, { inserted: false, reason: 'target_changed' });
    return;
  }

  const current = scenario();
  const text = typeof object['text'] === 'string' ? object['text'] : '';
  const expectedTargetId = object['expectedTargetId'];

  const deliver = (data) => {
    journal({ cmd: 'insert-text', text, expectedTargetId: expectedTargetId ?? null, ...data });
    emitResult(id, data);
  };

  if (current.accessibility !== true) {
    deliver({ inserted: false, reason: 'accessibility_denied' });
    return;
  }
  // In the same order as the real helper: the target verification occurs before injection, to avoid writing code into controls that have already been replaced.
  if (expectedTargetId !== undefined && expectedTargetId !== current.context.focusTargetId) {
    deliver({ inserted: false, reason: 'target_changed' });
    return;
  }
  if (
    typeof object.expectedSelection === 'string' &&
    current.selectedText !== object.expectedSelection
  ) {
    deliver({ inserted: false, reason: 'target_changed' });
    return;
  }
  if (current.injectionFails === true) {
    deliver({ inserted: false, reason: 'injection_failed' });
    return;
  }
  // The injection is successful, meaning the written text is appended to the end of the input box. The observation window will find it in the snapshot.
  state.fieldContent += text;
  const observationTargetId = current.context.focusTargetId;
  deliver({
    inserted: true,
    ...(object.captureObservationTarget === true && observationTargetId
      ? { observationTargetId }
      : {}),
  });
}

function dispatch(object) {
  const command = object['cmd'];
  const id = typeof object['id'] === 'string' ? object['id'] : '';
  if (typeof command !== 'string') return;
  if (command !== 'insert-text') journal({ cmd: command });

  switch (command) {
    case 'permissions':
      emitResult(id, permissionSnapshot());
      return;

    case 'request-accessibility':
      emitResult(id, { accessibility: scenario().accessibility === true });
      return;

    case 'request-microphone':
      emitResult(id, { microphone: scenario().microphone ?? 'not-determined' });
      return;

    case 'open-privacy-settings':
      // The real implementation opens Settings and takes the host out of the foreground. The test double only verifies that it received the call.
      emitResult(id, {});
      return;

    case 'capture-clock':
      emitResult(id, { atTicks: performance.now(), clockId });
      return;

    case 'watch-keys':
      state.keyMonitorRunning = scenario().accessibility === true;
      emitResult(id, { running: state.keyMonitorRunning });
      return;

    case 'stop-keys':
      state.keyMonitorRunning = false;
      emitResult(id, { running: false });
      return;

    case 'reset-keys':
      emitResult(id, {});
      return;

    case 'configure-key-monitor': {
      const bindings = Array.isArray(object['capturedBindings']) ? object['capturedBindings'] : [];
      state.boundKeys = bindings[0] ?? [];
      emitResult(id, {});
      return;
    }

    case 'set-key-capture-mode': {
      const enabled = object['enabled'] === true;
      state.captureMode = enabled;
      emitResult(id, { enabled });
      return;
    }

    case 'check-key-binding':
      emitResult(id, { checked: false, available: true });
      return;

    case 'insert-text':
      insertText(id, object);
      return;

    case 'context':
      emitResult(id, scenario().context);
      return;

    case 'dictation-context':
      emitResult(id, {});
      return;
    case 'field-context': {
      const current = scenario();
      const identity = {
        appBundleId: current.context.appBundleId,
        appName: current.context.appName,
        appPid: current.context.appPid,
        focusTargetId: current.context.focusTargetId,
        editable: current.context.editable === true,
        secure: current.context.secure === true,
      };
      if (typeof object.expectedTargetId !== 'string' || !object.expectedTargetId) {
        emitResult(id, { readable: false, reason: 'target_unavailable' });
        return;
      }
      if (identity.focusTargetId !== object.expectedTargetId) {
        emitResult(id, { readable: false, reason: 'target_changed' });
        return;
      }
      if (current.context.secure === true) {
        emitResult(id, { ...identity, readable: false, reason: 'secure' });
        return;
      }
      if (current.field.readable !== true) {
        emitResult(id, {
          ...identity,
          readable: false,
          reason: current.field.reason ?? 'value_unavailable',
        });
        return;
      }
      const fullFieldContent =
        typeof current.field.fullFieldContent === 'string'
          ? current.field.fullFieldContent
          : state.fieldContent;
      const cursorOffset = Number.isInteger(current.field.cursorOffset)
        ? current.field.cursorOffset
        : fullFieldContent.length;
      const selectedLength = current.field.selectedLength ?? 0;
      if (
        !Number.isInteger(selectedLength) ||
        selectedLength < 0 ||
        cursorOffset < selectedLength ||
        cursorOffset > fullFieldContent.length
      ) {
        emitResult(id, { ...identity, readable: false, reason: 'selection_unavailable' });
        return;
      }
      if (selectedLength > 5000) {
        emitResult(id, { ...identity, readable: false, reason: 'selection_too_long' });
        return;
      }
      const start = cursorOffset - selectedLength;
      const clip = (text, suffix) => {
        let first = suffix ? Math.max(0, text.length - 5000) : 0;
        let last = suffix ? text.length : Math.min(text.length, 5000);
        if (first < last && /[\uDC00-\uDFFF]/u.test(text[first])) first++;
        if (last > first && /[\uD800-\uDBFF]/u.test(text[last - 1])) last--;
        return text.slice(first, last);
      };
      const before = clip(fullFieldContent.slice(0, start), true);
      const selected = fullFieldContent.slice(start, cursorOffset);
      const after = clip(fullFieldContent.slice(cursorOffset), false);
      emitResult(id, {
        ...identity,
        readable: true,
        fullFieldContent: before + selected + after,
        cursorOffset: before.length + selected.length,
      });
      return;
    }

    case 'set-return-observation': {
      state.observeReturn = object.enabled === true;
      journal({ cmd: 'set-return-observation', enabled: state.observeReturn });
      emitResult(id, { observing: state.observeReturn });
      return;
    }

    case 'selection': {
      // Semantic equivalent to real helper: The password field never has a selected area; an empty string means no selection.
      const current = scenario();
      const text = current.selectedText;
      if (current.context.secure === true) {
        emitResult(id, { reason: 'secure_field' });
        return;
      }
      if (typeof text !== 'string' || text.length === 0) {
        emitResult(id, { reason: 'empty' });
        return;
      }
      emitResult(id, { selectedText: text });
      return;
    }

    case 'anchor-bounds': {
      // Semantic equivalent to the real helper: The pid must match when checking frozen targets; exclude itself when checking foreground.
      const anchor = scenario().anchor;
      const { pid: anchorPid, ...bounds } = anchor;
      if (anchor.found !== true) {
        emitResult(id, { found: false, reason: anchor.reason ?? 'no_window' });
        return;
      }
      if (
        typeof object['pid'] === 'number' &&
        anchorPid !== undefined &&
        object['pid'] !== anchorPid
      ) {
        emitResult(id, { found: false, reason: 'no_window' });
        return;
      }
      if (typeof object['excludePid'] === 'number' && object['excludePid'] === anchorPid) {
        emitResult(id, { found: false, reason: 'self' });
        return;
      }
      emitResult(id, bounds);
      return;
    }

    case 'watch-system-bar': {
      // Semantic equivalent to the real helper: immediately return to the current value and start monitoring; the "monitoring" of the substitute is the scene file.
      // Each request for rereading can be represented by a scenario where the scenario is rewritten mid-way, indicating a system bar flip.
      const top = scenario().systemBarTop;
      emitResult(id, typeof top === 'number' ? { occupied: true, top } : { occupied: false });
      return;
    }

    case 'ping':
      emitResult(id, { pong: true });
      return;

    default:
      emitFailure(id, `unknown_command:${command}`);
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newlineIndex = buffer.indexOf('\n');
  while (newlineIndex >= 0) {
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (line) {
      try {
        dispatch(JSON.parse(line));
      } catch {
        // Consistent with the real helper: Unparseable lines are discarded directly, without breaking connections.
      }
    }
    newlineIndex = buffer.indexOf('\n');
  }
});
// After the main process exits, stdin is closed, and the surrogate terminates, leaving no orphan processes.
process.stdin.on('end', () => process.exit(0));

// E2E is a real helper process driven by operating system signals; the key input still comes from
// The official configure-key-monitor issued by the main process does not copy default keys during testing.
process.on('SIGUSR1', () => {
  const current = scenario();
  emitBoundKeys(current.pressedKeys ?? [...state.boundKeys]);
  // The order of delivery of two independent signals is not guaranteed. The points are sent sequentially by the helper according to the protocol.
  if (current.tapOnPressSignal) emitBoundKeys([]);
});
process.on('SIGUSR2', () => emitBoundKeys([]));

journal({ cmd: 'hello', pid: process.pid });
emit({ type: 'hello', pid: process.pid });
const initialContext = scenario().context;
emit({
  type: 'host-input-focus',
  hostInputFocused: initialContext.editable === true && initialContext.secure !== true,
});
