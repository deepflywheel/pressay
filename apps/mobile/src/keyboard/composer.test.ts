import { describe, expect, it } from 'vitest';
import type { Ime } from './bridge';
import { Composer, type ComposerHost } from './composer';
import { IME_NOT_READY, type ImeSnapshot } from './model';

/** Minimalistic Engine Proxy: Only recognizes the two syllables "ni/hao", sufficient for route verification, not a candidate for impersonating librime's quality. */
function fakeIme(options: { ready?: boolean } = {}): Ime & { calls: string[] } {
  let input = '';
  const calls: string[] = [];
  const snapshot = (commit = ''): ImeSnapshot => ({
    ...IME_NOT_READY,
    ready: options.ready ?? true,
    input,
    preedit: input.replace(/^(ni)(hao)?$/u, (_, a: string, b?: string) => (b ? `${a} ${b}` : a)),
    candidates:
      input === 'nihao'
        ? [{ text: '你好', comment: '' }]
        : input
          ? [{ text: '你', comment: '' }]
          : [],
    commit,
  });
  const take = (): ImeSnapshot => {
    const text = input === 'nihao' ? '你好' : input ? '你' : '';
    input = '';
    return snapshot(text);
  };
  return {
    calls,
    open: async () => (calls.push('open'), snapshot()),
    close: async () => void calls.push('close'),
    type: async (letter) => (calls.push(`type:${letter}`), (input += letter), snapshot()),
    backspace: async () => (calls.push('backspace'), (input = input.slice(0, -1)), snapshot()),
    confirm: async () => (calls.push('confirm'), take()),
    select: async () => (calls.push('select'), take()),
    commitRaw: async () => {
      calls.push('commitRaw');
      const raw = input;
      input = '';
      return snapshot(raw);
    },
    changePage: async () => snapshot(),
    clear: async () => (calls.push('clear'), (input = ''), snapshot()),
  };
}

function recordingHost(): ComposerHost & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    insertText: (text) => log.push(`insert:${text}`),
    setComposition: (text) => log.push(`mark:${text}`),
    deleteBackward: () => log.push('delete'),
    performReturn: () => log.push('return'),
  };
}

async function typed(composer: Composer, keys: string): Promise<void> {
  for (const key of keys) void composer.letter(key);
  await composer.settled();
}

describe('组字路由', () => {
  it('拼音以标记文本写进宿主，空格上屏首选并先收起标记', async () => {
    const host = recordingHost();
    const composer = new Composer(fakeIme(), host, () => undefined);
    await composer.useSchema('zh_hans_pinyin');
    await typed(composer, 'nihao');

    expect(host.log).toEqual(['mark:n', 'mark:ni', 'mark:nih', 'mark:niha', 'mark:ni hao']);

    await composer.space();

    expect(host.log.slice(-2)).toEqual(['mark:', 'insert:你好']);
    expect(composer.composing).toBe(false);
  });

  it('引擎未就绪时字母直通上屏，不吞字也不写标记', async () => {
    const host = recordingHost();
    const composer = new Composer(fakeIme({ ready: false }), host, () => undefined);
    await composer.useSchema('zh_hans_pinyin');
    await typed(composer, 'ni');

    expect(host.log).toEqual(['insert:n', 'insert:i']);
  });

  it('无引擎的打字面字母直接上屏', async () => {
    const host = recordingHost();
    const composer = new Composer(fakeIme(), host, () => undefined);
    await composer.useSchema(null);
    await typed(composer, 'hi');

    expect(host.log).toEqual(['insert:h', 'insert:i']);
  });

  it('组字中输入标点：先上屏首选，再接标点', async () => {
    const host = recordingHost();
    const composer = new Composer(fakeIme(), host, () => undefined);
    await composer.useSchema('zh_hans_pinyin');
    await typed(composer, 'ni');
    await composer.text('，');

    expect(host.log.slice(-3)).toEqual(['mark:', 'insert:你', 'insert:，']);
  });

  it('Shift 下的大写字母不进引擎：组字中先上屏原始编码串，再接大写字母', async () => {
    const host = recordingHost();
    const ime = fakeIme();
    const composer = new Composer(ime, host, () => undefined);
    await composer.useSchema('zh_hans_pinyin');
    await typed(composer, 'ni');
    await composer.letter('A');

    expect(host.log.slice(-3)).toEqual(['mark:', 'insert:ni', 'insert:A']);
    expect(ime.calls).not.toContain('type:A');

    await composer.letter('B');

    expect(host.log.at(-1)).toBe('insert:B');
  });

  it('组字中 return 上屏原始编码、不触发宿主 return；空闲时才交给宿主', async () => {
    const host = recordingHost();
    const composer = new Composer(fakeIme(), host, () => undefined);
    await composer.useSchema('zh_hans_pinyin');
    await typed(composer, 'nih');
    await composer.enter();

    expect(host.log.slice(-2)).toEqual(['mark:', 'insert:nih']);

    await composer.enter();

    expect(host.log.at(-1)).toBe('return');
  });

  it('backspace 组字中删编码字母，缓冲空了才删宿主文本', async () => {
    const host = recordingHost();
    const composer = new Composer(fakeIme(), host, () => undefined);
    await composer.useSchema('zh_hans_pinyin');
    await typed(composer, 'n');
    await composer.backspace();

    expect(host.log.slice(-1)).toEqual(['mark:']);

    await composer.backspace();

    expect(host.log.at(-1)).toBe('delete');
  });

  it('换宿主只丢引擎缓冲，不往新宿主写空标记', async () => {
    const host = recordingHost();
    const ime = fakeIme();
    const composer = new Composer(ime, host, () => undefined);
    await composer.useSchema('zh_hans_pinyin');
    await typed(composer, 'ni');
    const before = host.log.length;
    await composer.abandon();

    expect(ime.calls.at(-1)).toBe('clear');
    expect(host.log.length).toBe(before);
    expect(composer.composing).toBe(false);
  });

  it('切面前上屏旧组字，再换会话', async () => {
    const host = recordingHost();
    const ime = fakeIme();
    const composer = new Composer(ime, host, () => undefined);
    await composer.useSchema('zh_hans_pinyin');
    await typed(composer, 'ni');
    await composer.useSchema(null);

    expect(host.log.slice(-2)).toEqual(['mark:', 'insert:你']);
    expect(ime.calls.at(-1)).toBe('close');
  });
});
