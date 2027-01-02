import { describe, expect, it } from 'vitest';

import { createNativeKeyRouter } from '../../../src/main/shortcuts/native-key-router.js';
import {
  ShortcutEngine,
  type ShortcutEngineEvent,
} from '../../../src/main/shortcuts/shortcut-engine.js';

import { canRun, nativePlatforms, withProbe } from '../native-probe.js';

const codes = {
  darwin: { anchor: 63, shift: 56, space: 49, escape: 53, letter: 0, unknown: 250, control: 59 },
  win32: {
    anchor: 165,
    shift: 161,
    space: 32,
    escape: 27,
    letter: 65,
    unknown: 0x88,
    control: 162,
  },
};
type Platform = keyof typeof codes;
type Key = keyof typeof codes.darwin;
type Step = [Key, number, ('up' | 'repeat')?];
type Snapshot = { at: number; keys: string[] };
type Scenario = { steps: Step[]; tap?: string; cancel?: boolean; noArm?: boolean; hint?: boolean };
const cases: Record<string, Scenario> = {
  'quick tap': {
    steps: [
      ['anchor', 0],
      ['anchor', 10, 'up'],
    ],
    tap: 'dictation',
  },
  '599 ms': {
    steps: [
      ['anchor', 0],
      ['anchor', 599, 'up'],
    ],
    tap: 'dictation',
  },
  '600 ms': {
    steps: [
      ['anchor', 0],
      ['anchor', 600, 'up'],
    ],
    hint: true,
  },
  '601 ms': {
    steps: [
      ['anchor', 0],
      ['anchor', 601, 'up'],
    ],
    hint: true,
  },
  'slow reverse translation': {
    steps: [
      ['shift', 0],
      ['anchor', 800],
      ['shift', 820, 'up'],
      ['anchor', 830, 'up'],
    ],
    tap: 'translation',
  },
  'slow reverse command': {
    steps: [
      ['space', 0],
      ['anchor', 220],
      ['anchor', 230, 'up'],
      ['space', 240, 'up'],
    ],
    tap: 'command',
  },
  'restart deadline': {
    steps: [
      ['anchor', 0],
      ['shift', 550],
      ['anchor', 610, 'up'],
      ['shift', 650, 'up'],
    ],
    tap: 'translation',
  },
  'unknown key veto': {
    steps: [
      ['anchor', 0],
      ['unknown', 40],
      ['unknown', 50, 'up'],
      ['anchor', 60, 'up'],
    ],
  },
  'typing veto': {
    steps: [
      ['letter', 0],
      ['anchor', 5],
      ['anchor', 10, 'up'],
      ['letter', 15, 'up'],
    ],
    noArm: true,
  },
  'escape after passthrough': {
    steps: [
      ['space', 0],
      ['letter', 10],
      ['escape', 20],
      ['escape', 30, 'up'],
      ['letter', 40, 'up'],
      ['space', 50, 'up'],
    ],
    cancel: true,
    noArm: true,
  },
  'typematic space': {
    steps: [
      ['space', 0],
      ['space', 300, 'repeat'],
      ['anchor', 350],
      ['anchor', 360, 'up'],
      ['space', 370, 'up'],
    ],
    noArm: true,
  },
};
const altGr: Record<string, Scenario> = {
  'physical AltGr': {
    steps: [
      ['control', 0],
      ['anchor', 1],
      ['anchor', 20, 'up'],
      ['control', 21, 'up'],
    ],
    noArm: true,
  },
  'reverse AltGr': {
    steps: [
      ['anchor', 0],
      ['control', 1],
      ['escape', 2],
      ['escape', 3, 'up'],
      ['control', 20, 'up'],
      ['anchor', 21, 'up'],
    ],
    noArm: true,
    cancel: true,
  },
};

function replay(platform: Platform, scenarios: Scenario[]): Snapshot[][] {
  const input = JSON.stringify(
    scenarios.map(({ steps }) =>
      steps.map(([key, at, kind]) => ({
        key: codes[platform][key],
        at,
        down: kind !== 'up',
        repeated: kind === 'repeat',
      })),
    ),
  );
  return withProbe(
    platform,
    {
      swift: ['KeyMonitor', 'Protocol', 'CommandChord'],
      fixture: 'tests/native/keyboard/main.swift',
      project: 'tests/native/keyboard/Keyboard.csproj',
    },
    (run) => JSON.parse(run([], input)) as Snapshot[][],
  );
}

for (const platform of nativePlatforms) {
  const windows = platform === 'win32';
  describe.runIf(canRun(platform))(platform + ' native keyboard', () => {
    const scenarios = Object.entries(windows ? { ...cases, ...altGr } : cases);
    let traces: Snapshot[][] | undefined;
    scenarios.forEach(([name, scenario], index) => {
      it(name, () => {
        traces ??= replay(
          platform,
          scenarios.map(([, value]) => value),
        );
        const anchor = windows ? 'RightAlt' : 'Fn';
        const engine = new ShortcutEngine([anchor]);
        engine.setBindings({
          dictation: [anchor],
          translation: [anchor, windows ? 'RightShift' : 'LeftShift'],
          command: [anchor, 'Space'],
        });
        const events: ShortcutEngineEvent[] = [];
        engine.on('intent', (event: ShortcutEngineEvent) => events.push(event));
        let canceled = 0;
        const route = createNativeKeyRouter({
          engine,
          getBinding: () => [anchor],
          onGlobalEscape: () => {
            canceled++;
            return true;
          },
        });
        const trace = traces[index]!;
        for (const { keys, at } of trace) {
          expect(keys).not.toContain('A');
          route(keys, { atTicks: at, clockId: platform });
        }
        expect(trace.at(-1)?.keys).toEqual([]);
        expect(events.filter((event) => event.type === 'tap').map((event) => event.mode)).toEqual(
          scenario.tap ? [scenario.tap] : [],
        );
        expect(events.some((event) => event.type === 'arm')).toBe(!scenario.noArm);
        expect(events.some((event) => event.type === 'hint')).toBe(!!scenario.hint);
        expect(canceled).toBe(scenario.cancel ? 1 : 0);
      });
    });
  });
}
