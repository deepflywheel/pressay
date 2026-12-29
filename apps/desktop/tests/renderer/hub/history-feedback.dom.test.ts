// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { FEEDBACK_MESSAGE_MAX_LENGTH, type FeedbackCapabilities } from '@pressay/contracts';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';

import { HistoryPage } from '../../../src/renderer/hub/pages/history/history-page.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type {
  AuthState,
  DesktopBridge,
  HistoryFeedbackRequest,
  HistoryFeedbackResult,
  PlayableRecording,
} from '../../../src/shared/ipc-contract.js';
import { DESKTOP_CATALOGS } from '../../../src/shared/i18n.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

/**
 * Historical "Feedback" entry and pop-up, feedback "Form" "Submit").
 *
 * The entry is controlled only by the server-side capability switch; the pop-up displays the attached records (with an icon button for accompanying instructions) and required text from top to bottom. Recording is mandatory, and there is no recording option in the form.
 * Sending process: locks the sending and closes it. There are three possible result states: local error with draft retained, "Recording not uploaded" with increased retry, and local success state.
 */
const recordingId = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
const orphanId = 'a6bbd828-d4af-44b3-b54e-2c769705ecad';
const NOW = Date.now();
const DICTATION: HistoryEntry = {
  id: 'a',
  recordingId,
  mode: 'dictation',
  status: 'inserted',
  text: '把周报的第三段改短一点。',
  appName: 'Notion',
  detectedLanguage: 'zh-CN',
  durationMs: 4_000,
  wordCount: 12,
  createdAt: new Date(NOW).toISOString(),
};
const COMMAND: HistoryEntry = {
  id: 'c',
  mode: 'command',
  status: 'copied',
  text: 'The meeting is at four.',
  appName: 'Notion',
  detectedLanguage: 'en',
  durationMs: 3_000,
  wordCount: 5,
  createdAt: new Date(NOW - 60_000).toISOString(),
  command: { original: '会议四点开始。', instruction: '翻译成英文' },
};
/** Only audio available, no historical lines, and no words explicitly mentioned: The history entry reads "Audio silent." No text provided. */
const SILENT: RecordingManifest = {
  version: 1,
  id: orphanId,
  createdAt: new Date(NOW - 120_000).toISOString(),
  mode: 'dictation',
  state: 'sealed',
  sampleCount: 16_000,
  noSpeech: true,
};

let capabilities: FeedbackCapabilities | undefined;
let playable: PlayableRecording[];
let authListener: ((state: AuthState) => void) | undefined;
const sendFeedback = vi.fn<(request: HistoryFeedbackRequest) => Promise<HistoryFeedbackResult>>();
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let user: ReturnType<typeof userEvent.setup>;

const authState = (): AuthState => ({
  user: null,
  preferences: null,
  signedIn: true,
  quota: null,
  stats: null,
  entitlement: null,
  ...(capabilities ? { feedbackCapabilities: capabilities } : {}),
});
const rows = () => [...host!.querySelectorAll('[data-testid="history-row"]')];
const actionLabels = (row: Element) =>
  [...row.querySelectorAll('[data-testid="history-actions"] button')].map((item) =>
    item.getAttribute('aria-label'),
  );
const flush = async () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const click = async (element: Element) =>
  act(async () => {
    await user.click(element);
  });
const dialog = () =>
  document.body.querySelector<HTMLElement>('[data-testid="history-feedback-dialog"]');
const dialogButton = (label: string) =>
  [...dialog()!.querySelectorAll('button')].find((item) => item.textContent === label);
const textarea = () => dialog()!.querySelector('textarea')!;
const type = async (text: string) =>
  act(async () => {
    textarea().focus();
    await user.paste(text);
  });
const feedbackButton = (row: number) =>
  rows()[row]!.querySelector<HTMLButtonElement>('button[aria-label="反馈"]')!;

async function mount(
  history: HistoryEntry[] = [DICTATION, COMMAND],
  recording: RecordingManifest = SILENT,
): Promise<void> {
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: {
      get: async () => settings,
      onChanged: () => () => undefined,
      update: async () => undefined,
    },
    auth: {
      getState: async () => authState(),
      onStateChanged: (listener: (state: AuthState) => void) => {
        authListener = listener;
        return () => undefined;
      },
    },
    recordings: {
      list: async () => [recording],
      listPlayable: async () => playable,
      onChanged: () => () => undefined,
    },
    history: {
      list: async () => history,
      onChanged: () => () => undefined,
      copy: vi.fn(),
      remove: vi.fn(),
      sendFeedback,
    },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  const container = document.createElement('div');
  document.body.append(container);
  const mounted = createRoot(container);
  host = container;
  root = mounted;
  await act(async () => {
    mounted.render(createElement(HistoryPage));
  });
  for (
    let round = 0;
    round < 50 && container.querySelector('[data-testid="history-skeleton"]');
    round += 1
  )
    await flush();
  await flush();
}

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  // Reset together with the unused one-time return value: After shuffling, the remnants of the previous item must be included in the next item.
  sendFeedback.mockReset();
  user = userEvent.setup();
  capabilities = { enabled: true, audio: true, maxAudioBytes: 17_280_044 };
  playable = [{ id: recordingId, expiresAt: null }];
  authListener = undefined;
  sendFeedback.mockResolvedValue({ status: 'sent', audio: 'attached' });
});
afterEach(() => {
  // Copy-only tests do not mount a page, so there is no root to unmount.
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  Reflect.deleteProperty(window, 'pressay');
  vi.restoreAllMocks();
  __resetDocumentLocalizationForTests();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
});

it('反馈入口不依赖能力下发，包括无正文的行', async () => {
  capabilities = undefined;
  await mount();

  expect(rows()).toHaveLength(3);
  for (const row of rows()) expect(actionLabels(row)).toContain('反馈');

  // A cached legacy response cannot hide text feedback.
  await act(async () => {
    authListener!({
      ...authState(),
      feedbackCapabilities: { enabled: false, audio: true, maxAudioBytes: 1 },
    });
  });
  for (const row of rows()) expect(actionLabels(row)).toContain('反馈');

  await act(async () => {
    authListener!({
      ...authState(),
      feedbackCapabilities: { enabled: true, audio: true, maxAudioBytes: 1 },
    });
  });
  // Oral communication involves copying, providing feedback, and more. Instructions include details, copied results, feedback, and more. Lines without text are still copyable and can be fed back. Playbacks are stored in the "More" section.
  // "More" is always on the far right, with "Feedback" immediately to its left.
  expect(actionLabels(rows()[0]!)).toEqual(['复制', '反馈', '更多']);
  expect(actionLabels(rows()[1]!)).toEqual(['详情', '复制结果', '反馈', '更多']);
  expect(actionLabels(rows()[2]!)).toEqual(['反馈', '更多']);
  const button = feedbackButton(0);

  expect(button.classList.contains('button--ghost')).toBe(true);
  expect(button.querySelector('svg')).not.toBeNull();
});

it('口述原文不展示：即使行里带着 transcript，列表、详情弹窗与反馈弹窗的卡片都不出现它', async () => {
  // The view sent to the rendering layer by the main process does not contain a transcript; it is intentionally included here to demonstrate that there is no place in the interface where it can be read.
  await mount([
    { ...DICTATION, transcript: '嗯嗯原话标记甲' },
    { ...COMMAND, transcript: '呃原话标记乙' },
  ]);

  expect(rows()).toHaveLength(3);
  expect(document.body.textContent).not.toContain('原话标记');

  await click(rows()[1]!.querySelector<HTMLButtonElement>('button[aria-label="详情"]')!);

  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.body.textContent).toContain('翻译成英文');
  expect(document.body.textContent).not.toContain('原话标记');
  await act(async () => {
    await user.keyboard('{Escape}');
  });

  await click(feedbackButton(0));

  expect(dialog()).not.toBeNull();
  expect(dialog()!.textContent).toContain(DICTATION.text);
  expect(document.body.textContent).not.toContain('原话标记');
});

it('弹窗是一个整体的输入容器：上半引用所附记录（标题、引用竖线、最多两行），下半是必填文字区；录音必传，表单里没有录音复选框、播放钮与随附说明文字', async () => {
  await mount();
  await click(feedbackButton(0));
  const modal = dialog()!;

  expect(modal.getAttribute('role')).toBe('dialog');
  expect(modal.querySelector('h2')?.textContent).toBe('反馈');
  const entry = modal.querySelector('[data-testid="history-feedback-entry"]')!;

  expect(entry.querySelector('[data-user-content]')?.textContent).toBe('把周报的第三段改短一点。');
  expect(entry.querySelector('[data-user-content]')!.classList.contains('line-clamp-2')).toBe(true);
  // The citation and text are placed in the same container: the focus outline is drawn on the container, with the citation preceding the text. The title indicates that this feedback is for this transcription.
  const composer = modal.querySelector('[data-testid="history-feedback-composer"]')!;
  const area = composer.querySelector('textarea')!;

  expect(composer.contains(entry)).toBe(true);
  expect(entry.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(composer.className).toContain('focus-within:outline-focus');
  expect(entry.textContent).toContain('针对这条转录的反馈');
  expect(entry.querySelector('[data-user-content]')!.parentElement!.className).toContain(
    'border-l-2',
  );
  // This line contains locally recorded audio that can be played back, but the form still does not offer an option to "attach this audio recording": the recording must be submitted, and users cannot exit the process.
  expect(modal.querySelector('[data-testid="history-feedback-audio"]')).toBeNull();
  expect(modal.querySelector('input[type="checkbox"]')).toBeNull();
  expect(modal.querySelector('[role="checkbox"]')).toBeNull();
  expect(modal.textContent).not.toContain('附上这段录音');
  // The entire pop-up does not provide a playback function for the recording (there is also no playback interface on the history page; see history-page.dom.test.ts).
  expect(modal.querySelector('button[aria-label="播放录音"]')).toBeNull();
  expect(modal.textContent).not.toContain('播放录音');
  // The accompanying instructions are not written in the form: The information icons on the record card do not have explanatory text.
  expect(modal.textContent).not.toContain('随反馈');
  expect(modal.querySelectorAll('p')).toHaveLength(1);
  const info = entry.querySelector<HTMLButtonElement>('button[aria-label="随附内容说明"]')!;

  expect(info.classList.contains('button--tertiary')).toBe(true);
  expect(info.classList.contains('button--sm')).toBe(true);
  expect(info.querySelector('svg')).not.toBeNull();
  // The icon button should be placed after the reference title line, below the title, without overlapping the main text.
  expect(entry.firstElementChild!.contains(info)).toBe(true);
  expect(entry.firstElementChild!.firstElementChild!.textContent).toBe('针对这条转录的反馈');
  expect(info.className).not.toContain('absolute');
  // Top-to-bottom order: Record cards, text boxes.
  const order = [entry, textarea()].map((node) => [...modal.querySelectorAll('*')].indexOf(node));

  expect(order).toEqual([...order].sort((left, right) => left - right));
  expect(dialogButton('取消')).toBeDefined();
  expect(dialogButton('发送')).toBeDefined();
});

it('必填校验：空白不能发送，超过上限就地说明；合法文字 trim 后随身份提交', async () => {
  await mount();
  await click(feedbackButton(0));

  expect(dialogButton('发送')!.disabled).toBe(true);

  await type('   ');

  expect(dialogButton('发送')!.disabled).toBe(true);

  await type('字'.repeat(FEEDBACK_MESSAGE_MAX_LENGTH + 1));

  expect(dialogButton('发送')!.disabled).toBe(true);
  expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe(
    `反馈内容最多 ${FEEDBACK_MESSAGE_MAX_LENGTH} 个字符。`,
  );
  expect(sendFeedback).not.toHaveBeenCalled();

  await act(async () => {
    await user.clear(textarea());
  });
  await type('  识别把周报听成了州报  ');

  expect(dialog()!.querySelector('[role="alert"]')).toBeNull();

  await click(dialogButton('发送')!);

  expect(sendFeedback).toHaveBeenCalledOnce();
  const request = sendFeedback.mock.calls[0]![0];

  expect(request).toEqual({
    feedbackId: expect.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    ),
    feedbackText: '识别把周报听成了州报',
    historyId: 'a',
    recordingId: null,
  });
});

const attachmentHint = async (): Promise<string | null | undefined> => {
  const info = dialog()!.querySelector<HTMLButtonElement>('button[aria-label="随附内容说明"]')!;
  await act(async () => {
    await user.tab();
    info.focus();
  });
  await flush();
  return document.body.querySelector('[role="tooltip"]')?.textContent;
};

it('打开反馈时重读本机录音，即使历史列表未收到文件移除或恢复的通知', async () => {
  await mount();
  playable = [];
  await click(feedbackButton(0));

  expect(await attachmentHint()).toBe(
    DESKTOP_CATALOGS['zh-CN']['feedback.attachments_hint_no_audio'],
  );
  await click(dialogButton('取消')!);

  playable = [{ id: recordingId, expiresAt: null }];
  await click(feedbackButton(0));
  expect(await attachmentHint()).toBe(DESKTOP_CATALOGS['zh-CN']['feedback.attachments_hint']);
});

it('信息图标钮键盘聚焦即显示随附说明；没有可附的录音时说明里不提录音', async () => {
  await mount();
  await click(feedbackButton(0));

  expect(await attachmentHint()).toBe(
    '这条转录及其对应的录音、口述时读取到的上下文（应用、窗口与屏幕上的文字），设备与版本信息，以及可用的处理耗时和错误分类，会随反馈一并提交。它们用于帮助我们提升转录质量，不会用于模型训练。',
  );
  await click(dialogButton('取消')!);
  // No local recording on the command line: The description does not mention recording.
  await click(feedbackButton(1));

  expect(await attachmentHint()).toBe(
    '这条转录、口述时读取到的上下文（应用、窗口与屏幕上的文字），设备与版本信息，以及可用的处理耗时和错误分类，会随反馈一并提交。它们用于帮助我们提升转录质量，不会用于模型训练。',
  );
});

it('随附说明三语同义，旧的整行说明文案已移除', () => {
  expect(DESKTOP_CATALOGS['en-US']['feedback.attachments_hint']).toBe(
    "This transcript and its corresponding audio file, the context read when you dictated (app, window, and on-screen text), along with device and version information and any available timing and error categories, will be included with your feedback. This helps us improve transcription quality and won't be used for model training.",
  );
  for (const locale of ['en-US', 'zh-CN', 'zh-TW'] as const) {
    const catalog = DESKTOP_CATALOGS[locale] as Record<string, string>;
    expect(catalog).not.toHaveProperty('feedback.attachments_note');
    // In the instructions after the recording must be submitted, the term "check box" will no longer be used.
    expect(catalog['feedback.attachments_hint']).not.toMatch(/勾选|勾選|checked|box/u);
    for (const key of [
      'feedback.attachments_info',
      'feedback.attachments_hint',
      'feedback.attachments_hint_no_audio',
    ])
      expect(catalog[key]).toBeTruthy();
    expect(catalog['feedback.attachments_hint']!.length).toBeGreaterThan(
      catalog['feedback.attachments_hint_no_audio']!.length,
    );
  }

  expect(DESKTOP_CATALOGS['zh-TW']['feedback.attachments_info']).toBe('隨附內容說明');
});

it('文字框占位文案与移动端逐字一致', async () => {
  expect(DESKTOP_CATALOGS['en-US']['feedback.message_placeholder']).toBe(
    'What went wrong? Please provide details about your feedback.',
  );
  expect(DESKTOP_CATALOGS['zh-CN']['feedback.message_placeholder']).toBe(
    '哪里出了问题？请详细描述你的反馈。',
  );
  expect(DESKTOP_CATALOGS['zh-TW']['feedback.message_placeholder']).toBe(
    '哪裡出了問題？請詳細描述你的意見回饋。',
  );
  await mount();
  await click(feedbackButton(0));

  expect(textarea().getAttribute('placeholder')).toBe('哪里出了问题？请详细描述你的反馈。');
});

it('录音必传：有没有录音、服务端收不收录音，表单都没有复选框，请求里也不带录音开关', async () => {
  const noAudioChoice = (): void => {
    expect(dialog()!.querySelector('[data-testid="history-feedback-audio"]')).toBeNull();
    expect(dialog()!.querySelector('input[type="checkbox"]')).toBeNull();
    expect(dialog()!.querySelector('[role="checkbox"]')).toBeNull();
  };
  const KEYS = ['feedbackId', 'feedbackText', 'historyId', 'recordingId'];
  await mount();
  // Instruction line has no local recording: Only text will be sent as usual, no explanation for the absence.
  await click(feedbackButton(1));
  noAudioChoice();
  await type('结果不对');
  await click(dialogButton('发送')!);

  expect(sendFeedback.mock.calls[0]![0]).toMatchObject({ historyId: 'c' });
  expect(Object.keys(sendFeedback.mock.calls[0]![0]).sort()).toEqual(KEYS);
  await click(dialogButton('完成')!);

  // Line with replayable recordings: The user has no way to exit. Whether to upload is decided by the main process based on the recording and the server's capabilities (history-feedback.test.ts).
  await click(feedbackButton(0));
  noAudioChoice();
  await type('有录音就传');
  await click(dialogButton('发送')!);

  expect(sendFeedback.mock.calls[1]![0]).toMatchObject({
    historyId: 'a',
    feedbackText: '有录音就传',
  });
  expect(Object.keys(sendFeedback.mock.calls[1]![0]).sort()).toEqual(KEYS);
  await click(dialogButton('完成')!);

  // Server does not accept recording: The form shape remains unchanged, and text can still be sent as usual.
  await act(async () => {
    authListener!({
      ...authState(),
      feedbackCapabilities: { enabled: true, audio: false, maxAudioBytes: 1 },
    });
  });
  await click(feedbackButton(0));
  noAudioChoice();
  await type('只发文字');
  await click(dialogButton('发送')!);

  expect(sendFeedback).toHaveBeenCalledTimes(3);
  expect(Object.keys(sendFeedback.mock.calls[2]![0]).sort()).toEqual(KEYS);
});

it.each([
  { recording: SILENT, note: '音频无声。' },
  { recording: { ...SILENT, noSpeech: false, cancelled: true }, note: '转录已被取消。' },
  { recording: { ...SILENT, noSpeech: false }, note: '转录尚未完成。' },
])(
  '无正文的录音在历史行和反馈引用中均显示「$note」，提交时使用所选录音身份',
  async ({ recording, note }) => {
    await mount([], recording);
    expect(rows()[0]!.textContent).toContain(note);
    await click(feedbackButton(0));
    const entry = dialog()!.querySelector('[data-testid="history-feedback-entry"]')!;
    // The reference block contains the same status description as the title in the history.
    expect(entry.querySelector('.border-l-2')!.textContent).toBe(note);
    expect(entry.querySelector('[data-user-content]')).toBeNull();
    await type('明明说了话');
    await click(dialogButton('发送')!);

    expect(sendFeedback.mock.calls[0]![0]).toMatchObject({
      historyId: null,
      recordingId: orphanId,
    });
  },
);

it('发送中锁住发送与关闭；全部成功后弹窗就地换成成功态，完成后焦点回到触发按钮', async () => {
  await mount();
  let settle!: (result: HistoryFeedbackResult) => void;
  sendFeedback.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  const trigger = feedbackButton(0);
  await click(trigger);
  await type('识别错了');
  await click(dialogButton('发送')!);

  // React Aria reduces the submit button to a regular button during the pending phase to prevent duplicate submissions. Therefore, look for it by its text rather than its type.
  const submit = [...dialog()!.querySelectorAll('button')].find((item) =>
    item.textContent?.includes('正在发送…'),
  )!;

  expect(submit.getAttribute('data-pending')).toBe('true');

  await click(submit);

  expect(dialogButton('取消')!.disabled).toBe(true);
  expect(textarea().disabled).toBe(true);
  // Esc, closing the upper right corner, and repeated submission are ineffective.
  await act(async () => {
    await user.keyboard('{Escape}');
  });

  expect(dialog()).not.toBeNull();
  expect(dialog()!.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.disabled).toBe(
    true,
  );
  expect(sendFeedback).toHaveBeenCalledOnce();

  await act(async () => {
    settle({ status: 'sent', audio: 'attached' });
  });

  expect(dialog()!.querySelector('[data-testid="history-feedback-result"]')?.textContent).toBe(
    '反馈已发送',
  );
  expect(dialog()!.querySelector('textarea')).toBeNull();
  expect(dialogButton('重试')).toBeUndefined();
  await click(dialogButton('完成')!);
  await flush();

  expect(dialog()).toBeNull();
  // The focus is reclaimed by React Aria in the next frame (Return to the trigger button after closing).
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  expect(document.activeElement).toBe(trigger);
});

it('文字提交失败就地报错并保留草稿：429 说发送过于频繁，其余是通用失败；重发复用同一 feedbackId', async () => {
  await mount();
  await click(feedbackButton(0));
  await type('识别错了');
  sendFeedback.mockResolvedValueOnce({ status: 'failed', reason: 'rate_limited' });
  await click(dialogButton('发送')!);

  expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe('发送过于频繁，请稍后再试。');
  expect(textarea().value).toBe('识别错了');

  sendFeedback.mockRejectedValueOnce(new Error('ipc failed'));
  await click(dialogButton('发送')!);

  expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe('未能发送反馈，请重试。');
  expect(textarea().value).toBe('识别错了');

  await click(dialogButton('发送')!);

  expect(dialog()!.querySelector('[data-testid="history-feedback-result"]')?.textContent).toBe(
    '反馈已发送',
  );
  const ids = sendFeedback.mock.calls.map((call) => call[0].feedbackId);

  expect(new Set(ids).size).toBe(1);
});

it('文字成功但录音失败：显示「反馈已发送，录音未能上传」，重试只补传录音，完成即关闭', async () => {
  await mount();
  await click(feedbackButton(0));
  await type('识别错了');
  sendFeedback.mockResolvedValueOnce({ status: 'sent', audio: 'failed' });
  await click(dialogButton('发送')!);
  const result = () => dialog()!.querySelector('[data-testid="history-feedback-result"]')!;

  expect(result().textContent).toBe('反馈已发送，录音未能上传');
  expect(dialogButton('重试')).toBeDefined();
  expect(dialogButton('完成')).toBeDefined();

  // Retry still fails (even if this time it's the text interface being throttled): The feedback has already been delivered, and it stops at the same sentence.
  sendFeedback.mockResolvedValueOnce({ status: 'failed', reason: 'rate_limited' });
  await click(dialogButton('重试')!);

  expect(result().textContent).toBe('反馈已发送，录音未能上传');

  sendFeedback.mockResolvedValueOnce({ status: 'sent', audio: 'attached' });
  await click(dialogButton('重试')!);

  expect(result().textContent).toBe('反馈已发送');
  expect(dialogButton('重试')).toBeUndefined();
  const [first, second, third] = sendFeedback.mock.calls.map((call) => call[0]);

  expect(second).toEqual(first);
  expect(third).toEqual(first);
  // Retry without an additional switch: Submit the same request again, and the main process will supplement the recording.
  expect(first).not.toHaveProperty('includeAudio');
  await click(dialogButton('完成')!);
  await flush();

  expect(dialog()).toBeNull();
});

it('关闭表单即丢弃草稿与反馈 id：重新打开是空表单与新的 id', async () => {
  await mount();
  await click(feedbackButton(0));
  await type('第一次');
  sendFeedback.mockResolvedValueOnce({ status: 'failed', reason: 'failed' });
  await click(dialogButton('发送')!);
  await click(dialogButton('取消')!);
  await flush();

  expect(dialog()).toBeNull();

  await click(feedbackButton(0));

  expect(textarea().value).toBe('');
  await type('第二次');
  await click(dialogButton('发送')!);
  const [first, second] = sendFeedback.mock.calls.map((call) => call[0]);

  expect(second!.feedbackId).not.toBe(first!.feedbackId);
  expect(second!.feedbackText).toBe('第二次');
});

it('英文与繁中界面的入口和结果文案同义', () => {
  expect(DESKTOP_CATALOGS['en-US']['feedback.title']).toBe('Feedback');
  expect(DESKTOP_CATALOGS['en-US']['feedback.sent']).toBe('Feedback sent');
  // The text "Please attach this recording after submitting the recording" has been removed entirely.
  for (const locale of ['en-US', 'zh-CN', 'zh-TW'] as const)
    expect(DESKTOP_CATALOGS[locale]).not.toHaveProperty('feedback.attach_audio');
});

it('never offers upload retry when the initial submission had no file', async () => {
  await mount();
  await click(feedbackButton(0));
  await type('Unavailable file');
  sendFeedback.mockResolvedValueOnce({ status: 'sent', audio: 'unavailable' });
  await click(dialogButton('发送')!);
  expect(dialog()!.textContent).toContain('录音不可用');
  expect(dialog()!.textContent).not.toContain('重试');
  await click(dialogButton('完成')!);
  expect(sendFeedback).toHaveBeenCalledOnce();
});
