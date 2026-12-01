// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  editableFocusVerdict,
  installEditableFocusProbe,
} from '../../../src/renderer/shared/editable-focus-probe.js';

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('页面在焦点内且选区替换后全文刚好放得下才允许写入', () => {
  const input = document.createElement('textarea');
  input.value = '原有文字';
  input.maxLength = 5;
  document.body.append(input);
  input.focus();
  input.setSelectionRange(1, 3);

  expect(editableFocusVerdict(3)).toBe('editable');
  expect(editableFocusVerdict(4)).toBe('over-limit');
  vi.mocked(document.hasFocus).mockReturnValue(false);
  expect(editableFocusVerdict(1)).toBe('not-editable');
});

it('探测沿 Shadow DOM 查找焦点，密码和只读输入均拒绝写入', () => {
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const input = document.createElement('input');
  shadow.append(input);
  document.body.append(host);
  input.focus();

  expect(editableFocusVerdict(1)).toBe('editable');
  input.type = 'password';
  expect(editableFocusVerdict(1)).toBe('not-editable');
  input.type = 'text';
  input.readOnly = true;
  expect(editableFocusVerdict(1)).toBe('not-editable');
});

it('收到主进程探测后只回传请求编号和判定', () => {
  const replyEditableFocusProbe = vi.fn();
  const onEditableFocusProbeRequested =
    vi.fn<(listener: (id: number, length: number) => void) => void>();
  vi.stubGlobal('pressay', { windows: { onEditableFocusProbeRequested, replyEditableFocusProbe } });
  installEditableFocusProbe();

  const [listener] = onEditableFocusProbeRequested.mock.calls[0]!;
  listener(12, 10);

  expect(replyEditableFocusProbe).toHaveBeenCalledExactlyOnceWith(12, 'not-editable');
});
