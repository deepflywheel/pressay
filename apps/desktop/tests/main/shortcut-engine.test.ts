import { SHORTCUT_HOLD_HINT_MS, type ShortcutBinding } from '../../src/shared/shortcuts.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ShortcutEngine,
  type ShortcutEngineEvent,
} from '../../src/main/shortcuts/shortcut-engine.js';

function setup(binding: ShortcutBinding = ['Fn']): {
  engine: ShortcutEngine;
  events: ShortcutEngineEvent[];
} {
  const engine = new ShortcutEngine(binding);
  const events: ShortcutEngineEvent[] = [];
  engine.on('intent', (event: ShortcutEngineEvent) => events.push(event));
  return { engine, events };
}

function crossHintThreshold(): void {
  vi.advanceTimersByTime(SHORTCUT_HOLD_HINT_MS);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('单一点按语义', () => {
  it('完整绑定形成时立即预录，阈值前干净松开是一次点按且候选不销毁', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);

    expect(events).toEqual([{ type: 'arm' }]);

    vi.advanceTimersByTime(SHORTCUT_HOLD_HINT_MS - 1);
    engine.handleKeys([]);
    crossHintThreshold();
    // No discard: Whether the candidate is confirmed by the session judge, with audio retained by T_press.
    expect(events).toEqual([{ type: 'arm' }, { type: 'tap' }]);
  });

  it('按住跨过提示阈值只产生 hint，不确认任何东西', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);
    crossHintThreshold();

    expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }]);
  });

  it('阈值后的干净释放是 holdRelease，不得重分类为点按', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);
    crossHintThreshold();
    engine.handleKeys([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }, { type: 'holdRelease' }]);
  });

  it('提示阈值为 600ms 的唯一产品阈值', () => {
    expect(SHORTCUT_HOLD_HINT_MS).toBe(600);
  });
});

describe('点按（tap）', () => {
  it('组合绑定逐键松开也是一次点按：全部离开键盘时才宣布', () => {
    const { engine, events } = setup(['Fn', 'Space']);
    engine.handleKeys(['Fn']);
    engine.handleKeys(['Fn', 'Space']);

    expect(events).toEqual([{ type: 'arm' }]);

    engine.handleKeys(['Fn']); // First Raise Space
    expect(events).toEqual([{ type: 'arm' }]);
    engine.handleKeys([]); // Raise Fn
    expect(events).toEqual([{ type: 'arm' }, { type: 'tap' }]);
  });

  it('组合绑定跨过阈值后逐键松开：全部离开时宣布 holdRelease', () => {
    const { engine, events } = setup(['Fn', 'Space']);
    engine.handleKeys(['Fn', 'Space']);
    crossHintThreshold();
    engine.handleKeys(['Fn']);
    engine.handleKeys([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }, { type: 'holdRelease' }]);
  });

  it('松开途中按下绑定之外的键，结论作废且候选销毁', () => {
    const { engine, events } = setup(['Fn', 'Space']);
    engine.handleKeys(['Fn', 'Space']);
    engine.handleKeys(['Fn']);
    engine.handleKeys(['Fn', 'Q']);
    engine.handleKeys([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'discard', rejected: true }]);
  });

  it('Esc 销毁预录不产生点按', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);
    engine.handleEscape();
    engine.handleKeys([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'discard' }]);
  });

  it('多按无关键的无效序列，释放后不是点按', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);
    engine.handleKeys(['Fn', 'LeftCommand']);
    engine.handleKeys([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'discard', rejected: true }]);
  });

  it('绑定单独 Command 时组合键（⌘C）到达即放弃手势：销毁预录、不点按、不开录', () => {
    // The native layer releases the inert modifier key (shortcuts listening), and the combination attribution is determined by the pollution judgment here.
    const { engine, events } = setup(['LeftCommand']);
    engine.handleKeys(['LeftCommand']);

    expect(events).toEqual([{ type: 'arm' }]);

    engine.handleKeys(['LeftCommand', '__PressayOtherKey__']);
    engine.handleKeys(['__PressayOtherKey__']);
    engine.handleKeys([]);
    crossHintThreshold();

    expect(events).toEqual([{ type: 'arm' }, { type: 'discard', rejected: true }]);
  });

  it('提示态里到达组合键同样否决：销毁预录、收回提示、原动作透传', () => {
    const { engine, events } = setup(['LeftCommand']);
    engine.handleKeys(['LeftCommand']);
    crossHintThreshold();

    expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }]);

    engine.handleKeys(['LeftCommand', '__PressayOtherKey__']);
    engine.handleKeys(['__PressayOtherKey__']);
    engine.handleKeys([]);

    expect(events).toEqual([
      { type: 'arm' },
      { type: 'hint' },
      { type: 'discard', rejected: true },
    ]);
  });
});

describe('引擎不知道 run', () => {
  it('同一串按键永远产出同一串事件，与会话阶段无关', () => {
    /*
     * The engine once classified windows into two types based on whether they were running or not. Thus, it and the run controller each held one copy of the classification.
     * The truth changes during those few milliseconds when the window is open. Currently, only the pressing fact is reported; the meaning is determined by the controller.
     * Ruling at the current stage—this test case requires the engine to be fixed and not allowed to produce a second piece of truth.
     */
    const { engine, events } = setup(['Fn']);
    engine.handleKeys(['Fn']);
    engine.handleKeys([]);
    engine.handleKeys(['Fn']);
    engine.handleKeys([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'tap' }, { type: 'arm' }, { type: 'tap' }]);
  });

  it('跨过阈值后的一次按压只产出一个结论', () => {
    const { engine, events } = setup(['Fn']);
    engine.handleKeys(['Fn']);
    crossHintThreshold();
    crossHintThreshold();
    engine.handleKeys([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }, { type: 'holdRelease' }]);
  });

  it('窗口只存在于绑定键按下期间：键抬起后的任何键都不产生结论', () => {
    const { engine, events } = setup(['Fn']);
    engine.handleKeys(['__PressayOtherKey__']);
    engine.handleKeys([]);

    expect(events).toEqual([]);
  });
});

describe('完全相等判定', () => {
  it('通用 Command 允许任一侧，单侧 Command 只允许对应物理键', () => {
    const either = setup(['Command']);
    either.engine.handleKeys(['RightCommand']);
    either.engine.handleKeys([]);

    expect(either.events).toEqual([{ type: 'arm' }, { type: 'tap' }]);

    const right = setup(['RightCommand']);
    right.engine.handleKeys(['LeftCommand']);
    crossHintThreshold();

    expect(right.events).toEqual([]);
  });

  it('左右 Command 同时绑定时必须两键齐全', () => {
    const { engine, events } = setup(['LeftCommand', 'RightCommand']);
    engine.handleKeys(['LeftCommand']);

    expect(events).toEqual([]);
    engine.handleKeys(['LeftCommand', 'RightCommand']);

    expect(events).toEqual([{ type: 'arm' }]);
  });

  it('绑定按键以任意顺序到达都得到相同结果，普通键不单独开麦', () => {
    const { engine, events } = setup(['Fn', 'Space']);
    engine.handleKeys(['Space']);

    expect(events).toEqual([]);
    engine.handleKeys(['Space', 'Fn']);

    expect(events).toEqual([{ type: 'arm' }]);
  });

  it('不完整前缀不会开麦，完整绑定形成后才开始预录', () => {
    const { engine, events } = setup(['Fn', 'D']);
    engine.handleKeys(['Fn']);
    crossHintThreshold();

    expect(events).toEqual([]);
    engine.handleKeys(['Fn', 'D']);

    expect(events).toEqual([{ type: 'arm' }]);
  });

  it('额外键使整次按键序列无效，松开额外键也不得降级触发', () => {
    const { engine, events } = setup(['Fn', 'Space']);
    engine.handleKeys(['Fn', 'Space', 'LeftCommand']);
    engine.handleKeys(['Fn', 'Space']);
    crossHintThreshold();

    expect(events).toEqual([]);
    engine.handleKeys([]);
    engine.handleKeys(['Fn', 'Space']);

    expect(events).toEqual([{ type: 'arm' }]);
  });

  it('预录中到达额外键立即否决，松开额外键不重复触发', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);
    engine.handleKeys(['Fn', 'LeftCommand']);
    engine.handleKeys(['Fn']);
    crossHintThreshold();

    expect(events).toEqual([{ type: 'arm' }, { type: 'discard', rejected: true }]);
  });

  it('Windows 默认右 Alt 触发点按，左 Shift 等无关修饰键不得混入', () => {
    const { engine, events } = setup(['RightAlt']);
    engine.handleKeys(['RightAlt']);
    engine.handleKeys([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'tap' }]);

    const other = setup(['RightAlt']);
    other.engine.handleKeys(['RightAlt', 'LeftShift']);
    crossHintThreshold();

    expect(other.events).toEqual([]);
  });

  it('重复按键状态不得触发', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn', 'Fn']);
    crossHintThreshold();

    expect(events).toEqual([]);
  });
});

describe('销毁、录制与复位', () => {
  it('Esc 在提示态同样静默销毁', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);
    crossHintThreshold();
    engine.handleEscape();

    expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }, { type: 'discard' }]);
  });

  it('录制快捷键期间只回传最大组合', () => {
    const { engine, events } = setup();
    const captured: string[][] = [];
    engine.on('captured', (binding: string[]) => captured.push(binding));
    engine.startCapture();
    engine.handleKeys(['Fn']);
    engine.handleKeys(['Fn', 'LeftShift']);
    engine.handleKeys([]);

    expect(events).toEqual([]);
    expect(captured).toEqual([['Fn', 'LeftShift']]);
  });

  it('录制保留修饰键物理侧，同时按两侧不合并', () => {
    const { engine } = setup();
    const captured: string[][] = [];
    engine.on('captured', (binding: string[]) => captured.push(binding));
    engine.startCapture();
    engine.handleKeys(['RightCommand']);
    engine.handleKeys([]);
    engine.handleKeys(['LeftCommand']);
    engine.handleKeys(['LeftCommand', 'RightCommand']);
    engine.handleKeys([]);

    expect(captured).toEqual([['RightCommand'], ['LeftCommand', 'RightCommand']]);
  });

  it('reset 会取消提示计时器', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);
    engine.reset();
    crossHintThreshold();

    expect(events).toEqual([{ type: 'arm' }]);
  });

  it('状态不可信时销毁候选——引擎从不持有已确认的 run', () => {
    const arming = setup();
    arming.engine.handleKeys(['Fn']);
    arming.engine.invalidate();

    expect(arming.events).toEqual([{ type: 'arm' }, { type: 'discard' }]);

    const hinting = setup();
    hinting.engine.handleKeys(['Fn']);
    crossHintThreshold();
    hinting.engine.invalidate();

    expect(hinting.events).toEqual([{ type: 'arm' }, { type: 'hint' }, { type: 'discard' }]);
  });

  it('换绑定时销毁进行中的候选', () => {
    const { engine, events } = setup();
    engine.handleKeys(['Fn']);
    crossHintThreshold();
    engine.setBinding(['RightAlt']);

    expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }, { type: 'discard' }]);
  });
});

describe('三模式公共前缀', () => {
  it.each([
    { keys: [['Fn'], []], mode: 'dictation' },
    { keys: [['Fn'], ['Fn', 'LeftShift'], ['Fn'], []], mode: 'translation' },
    { keys: [['Space'], ['Space', 'Fn'], ['Space'], []], mode: 'command' },
  ])('只确认最终模式 $mode', ({ keys, mode }) => {
    const engine = new ShortcutEngine(['Fn']);
    engine.setBindings({
      dictation: ['Fn'],
      translation: ['Fn', 'LeftShift'],
      command: ['Fn', 'Space'],
    });
    const events: { type: string; mode?: string }[] = [];
    engine.on('intent', (event) => events.push(event));
    for (const pressed of keys) engine.handleKeys(pressed);

    expect(events.filter((event) => event.type === 'tap')).toEqual([{ type: 'tap', mode }]);
    expect(events.filter((event) => event.type === 'arm')).toHaveLength(1);
    expect(events.some((event) => event.type === 'discard')).toBe(false);
  });
});

it('自定义长组合未按完整时不能退回公共前缀启动口述', () => {
  const engine = new ShortcutEngine(['Fn']);
  engine.setBindings({ dictation: ['Fn'], translation: ['Fn', 'LeftShift', 'F17'] });
  const events: ShortcutEngineEvent[] = [];
  engine.on('intent', (event) => events.push(event));
  for (const keys of [['Fn'], ['Fn', 'LeftShift'], ['Fn'], []]) engine.handleKeys(keys);

  expect(events.map((event) => event.type)).toEqual(['arm', 'discard']);
  expect(events[1]).toMatchObject({ rejected: true });
});

it.each([
  { keys: [['RightOption'], []], mode: 'dictation' },
  {
    keys: [['RightShift'], ['RightOption', 'RightShift'], ['RightOption'], []],
    mode: 'translation',
  },
  { keys: [['RightOption'], ['RightOption', 'Space'], ['Space'], []], mode: 'command' },
])('Dev 右 Option 组合只确认最终 $mode', ({ keys, mode }) => {
  const engine = new ShortcutEngine(['RightOption']);
  engine.setBindings({
    dictation: ['RightOption'],
    translation: ['RightOption', 'RightShift'],
    command: ['RightOption', 'Space'],
  });
  const events: ShortcutEngineEvent[] = [];
  engine.on('intent', (event) => events.push(event));
  for (const keysDown of keys) engine.handleKeys(keysDown);

  expect(events.filter((event) => event.type === 'tap')).toEqual([{ type: 'tap', mode }]);
  expect(events.filter((event) => event.type === 'arm')).toHaveLength(1);
});

it('Dev 右 Option 预录期间按下斜杠会否决口述点按', () => {
  const engine = new ShortcutEngine(['RightOption']);
  engine.setBindings({
    dictation: ['RightOption'],
    translation: ['RightOption', 'RightShift'],
    command: ['RightOption', 'Space'],
  });
  const events: ShortcutEngineEvent[] = [];
  engine.on('intent', (event) => events.push(event));

  engine.handleKeys(['RightOption']);
  // The native helper reports unbound regular keys (including slashes) as opaque sentinels.
  engine.handleKeys(['RightOption', '__PressayOtherKey__']);
  engine.handleKeys(['RightOption']);
  engine.handleKeys([]);

  expect(events.map((event) => event.type)).toEqual(['arm', 'discard']);
  expect(events.at(-1)).toMatchObject({ rejected: true });
});

it.each(['RightOption', 'RightAlt'] as const)('%s 先按住时，指令从完整命中重新计时', (key) => {
  const { engine, events } = setup([key]);
  engine.setBindings({ dictation: [key], command: [key, 'Space'] });
  engine.handleKeys([key]);
  vi.advanceTimersByTime(450);
  engine.handleKeys([key, 'Space']);
  vi.advanceTimersByTime(300);
  engine.handleKeys([key]);
  vi.advanceTimersByTime(299);
  engine.handleKeys([]);
  expect(events).toEqual([
    { type: 'arm', mode: 'dictation' },
    { type: 'tap', mode: 'command' },
  ]);
});

it('短组合过期后补齐指令，以新候选计时和预录', () => {
  const { engine, events } = setup(['RightOption']);
  engine.setBindings({ dictation: ['RightOption'], command: ['RightOption', 'Space'] });
  engine.handleKeys(['RightOption']);
  crossHintThreshold();
  engine.handleKeys(['RightOption', 'Space']);
  vi.advanceTimersByTime(200);
  engine.handleKeys(['RightOption']);
  engine.handleKeys([]);
  expect(events).toEqual([
    { type: 'arm', mode: 'dictation' },
    { type: 'hint', mode: 'dictation' },
    { type: 'arm', mode: 'command', replacesExpiredCandidate: true },
    { type: 'tap', mode: 'command' },
  ]);
});

it('组合停录手势只在全部松开时确定授权终点', () => {
  const { engine, events } = setup(['Fn', 'Space']);
  engine.handleKeys(['Fn', 'Space'], { atTicks: 100, clockId: 'native' });
  engine.handleKeys(['Fn'], { atTicks: 180, clockId: 'native' });
  expect(events).toHaveLength(1);
  engine.handleKeys([], { atTicks: 300, clockId: 'native' });
  expect(events.at(-1)).toMatchObject({
    type: 'tap',
    timing: { pressAtTicks: 100, eventAtTicks: 300, clockId: 'native' },
  });
});

it('扩展组合按新命中的原生时间截止，重复状态和部分松开均不续时', () => {
  const { engine, events } = setup(['RightOption']);
  engine.setBindings({ dictation: ['RightOption'], command: ['RightOption', 'Space'] });
  for (const [atTicks, pressed] of [
    [1000, ['RightOption']],
    [1400, ['RightOption', 'Space']],
    [1800, ['RightOption', 'Space']],
    [1900, ['RightOption']],
    [2000, []],
  ] as const)
    engine.handleKeys(pressed, { atTicks, clockId: 'native' });
  expect(events.map(({ type, mode }) => [type, mode])).toEqual([
    ['arm', 'dictation'],
    ['hint', 'command'],
    ['holdRelease', 'command'],
  ]);
});

it('短组合超时后夹入无关按键，松开无关按键也不能重新确认', () => {
  const { engine, events } = setup(['RightOption']);
  engine.setBindings({ dictation: ['RightOption'], command: ['RightOption', 'Space'] });
  engine.handleKeys(['RightOption']);
  crossHintThreshold();
  engine.handleKeys(['RightOption', 'A']);
  engine.handleKeys(['RightOption']);
  engine.handleKeys(['RightOption', 'Space']);
  engine.handleKeys([]);
  expect(events.map(({ type }) => type)).toEqual(['arm', 'hint', 'discard']);
});

it('组合键部分释放后截止时间仍有效，超时不得补确认', () => {
  const { engine, events } = setup(['Fn', 'Space']);
  engine.handleKeys(['Fn', 'Space']);
  vi.advanceTimersByTime(300);
  engine.handleKeys(['Fn']);
  vi.advanceTimersByTime(300);

  expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }]);
  vi.advanceTimersByTime(5_000);
  engine.handleKeys([]);

  expect(events).toEqual([{ type: 'arm' }, { type: 'hint' }, { type: 'holdRelease' }]);
  engine.handleKeys(['Fn', 'Space']);
  engine.handleKeys([]);

  expect(events.at(-1)).toEqual({ type: 'tap' });
});

it('599 毫秒全部释放有效，600 毫秒仍有键按住即超时', () => {
  const first = setup();
  first.engine.handleKeys(['Fn']);
  vi.advanceTimersByTime(599);
  first.engine.handleKeys([]);

  expect(first.events.at(-1)).toEqual({ type: 'tap' });
  const second = setup();
  second.engine.handleKeys(['Fn']);
  vi.advanceTimersByTime(600);

  expect(second.events.at(-1)).toEqual({ type: 'hint' });
  second.engine.handleKeys([]);

  expect(second.events.some((event) => event.type === 'tap')).toBe(false);
});

it('定时器尚未调度时仍按原生单调时间拒绝超过 600ms 的释放', () => {
  const { engine, events } = setup();
  engine.handleKeys(['Fn'], { clockId: 'native', atTicks: 1000 });
  engine.handleKeys([], { clockId: 'native', atTicks: 1600 });

  expect(events.map((event) => event.type)).toEqual(['arm', 'hint', 'holdRelease']);
});

it.each(['换绑定', '辅助进程重启', '录制快捷键', '取消', '结束', 'Esc'])(
  '组合键部分释放后发生%s，先丢弃预录，超时后的点按只能确认新候选',
  (action) => {
    const { engine, events } = setup();
    const bindings: Record<'dictation' | 'command', ShortcutBinding> = {
      dictation: ['Fn'],
      command: ['Fn', 'Space'],
    };
    engine.setBindings(bindings);
    engine.handleKeys(['Fn']);
    engine.handleKeys(['Fn', 'Space']);
    engine.handleKeys(['Fn']);
    expect(engine.isActive).toBe(true);
    if (action === '换绑定') engine.setBindings(bindings);
    if (action === '辅助进程重启') engine.invalidate();
    if (action === '录制快捷键') {
      engine.startCapture();
      engine.stopCapture();
    }
    if (action === '取消') engine.cancelFromUi();
    if (action === '结束') engine.finishFromUi();
    if (action === 'Esc') engine.handleEscape();
    expect(engine.isActive).toBe(false);
    vi.advanceTimersByTime(2000);
    engine.handleKeys([]);
    engine.handleKeys(['Fn']);
    engine.handleKeys([]);
    expect(events.map(({ type }) => type)).toEqual(['arm', 'discard', 'arm', 'tap']);
  },
);
