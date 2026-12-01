import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const injectorSource = readFileSync(
  path.join(appRoot, 'native/mac-helper/Sources/TextInjector.swift'),
  'utf8',
);

/**
 * Source-level invariant of the delivery path.
 *
 * These behaviors cannot be covered by the host contract testing: they require a real-time successful injection for validation.
 * And the real injection will put the words into the human current front-end application. Therefore, contract testing will only proceed.
 * The security boundary of "reject if not matching the target" can only be enforced through clipboard semantics.
 */
/** Extract the source code between a Swift function's declaration and the next equivalent declaration. */
function functionBody(signature: string): string {
  const start = injectorSource.indexOf(signature);
  expect(start).toBeGreaterThan(-1);
  const next = injectorSource.indexOf('\n  private static func ', start + signature.length);
  return injectorSource.slice(start, next === -1 ? undefined : next);
}

describe('文本交付', () => {
  it('剪贴板归档可继承：连续两次交付不得顶掉用户的真实剪贴板', () => {
    // Tested failure: In the second delivery, the intermediate text left in the clipboard was archived as user content.
    // After two rounds of disordered landings, the content that the user was about to paste was permanently replaced with the previous spoken sentence.
    expect(injectorSource).toContain('pendingRestore');
    expect(injectorSource).toContain('inherited?.workItem.cancel()');
    expect(injectorSource).toContain('if let inherited { return inherited.archived }');
    // The restoration must be a cancelable work item; otherwise, the new delivery cannot take over the previous archive.
    expect(injectorSource).toContain('DispatchWorkItem');
    expect(injectorSource).toContain('execute: restoreWork');
  });

  it('还原前校验 changeCount，第三方改过剪贴板就让用户的新内容优先', () => {
    expect(injectorSource).toContain('guard pasteboard.changeCount == changeCount else { return }');
  });

  /*
   * The target reading and intermediate text are considered to be pasted and received.
   * Fixed delay restoration will display the original clipboard when the target is busy, indicating success: The stress test showed "page lag" for 10 out of 12 rounds.
   */
  it('中转正文延迟提供，还原只排在目标读取之后', () => {
    expect(injectorSource).toContain('item.setDataProvider(paste, forTypes: [.string])');
    const readHandler = functionBody('private static func deferredRead(');

    expect(readHandler).toContain('execute: restoreWork');
    const insertion = functionBody('private static func insertViaPasteboard(');

    expect(insertion).not.toContain('restoreWork');
    expect(insertion).not.toContain('paste.settle(.inserted)');
  });

  it('先记已读再交出正文：交出最后一种类型时系统会同步回调「不再需要」', () => {
    // Test results: The internal synchronization of setString triggers pasteboardFinishedWithDataProvider one step later, marking it as "read" later.
    // Every transaction will fail the delivery if it is changed before reading.
    const provide = injectorSource.slice(injectorSource.indexOf('provideDataForType type'));

    expect(provide.indexOf('TextInjector.deferredRead(self)')).toBeGreaterThan(-1);
    expect(provide.indexOf('TextInjector.deferredRead(self)')).toBeLessThan(
      provide.indexOf('item.setString(text, forType: type)'),
    );
  });

  it('等目标取正文期间焦点观察不查目标，读取之后异步补做', () => {
    // Testing: Claude Desktop sends a focus notification when ⌘V is reached; the target is currently waiting for the text from the helper.
    // The three AX queries from Focus Observation are each fully loaded for 0.25 seconds, with text appearing on the screen 0.5 to 1.3 seconds later.
    const observer = readFileSync(
      path.join(appRoot, 'native/mac-helper/Sources/HostInputFocusObserver.swift'),
      'utf8',
    );
    const refresh = observer.slice(observer.indexOf('fileprivate func refreshFocusedElement()'));

    expect(refresh.indexOf('if TextInjector.isAwaitingRead')).toBeGreaterThan(-1);
    expect(refresh.indexOf('if TextInjector.isAwaitingRead')).toBeLessThan(
      refresh.indexOf('FocusContext.focusedEvidence()'),
    );
    const pointer = observer.slice(observer.indexOf('private func resolvePointerDown('));

    expect(pointer.indexOf('if TextInjector.isAwaitingRead')).toBeLessThan(
      pointer.indexOf('FocusContext.hitTestEvidence('),
    );
    // Required asynchronous processing: The text in the read callback has not been sent yet, and synchronous queries result in waiting for each other.
    expect(injectorSource).toContain(
      'DispatchQueue.main.async { HostInputFocusObserver.shared.resumeAfterPaste() }',
    );
  });

  it('等待读取超时即判投递失败，且不还原原剪贴板：正文留在剪贴板给用户手动粘贴', () => {
    const timedOut = functionBody('private static func deferredTimedOut(');

    expect(timedOut).toContain('paste.settle(.failed("paste_not_consumed"))');
    expect(timedOut).not.toContain('restore(');
  });

  it('中转内容标记为瞬态，剪贴板历史工具应当忽略它', () => {
    expect(injectorSource).toContain('org.nspasteboard.TransientType');
  });

  it('AX 插入不得回到默认链路：它在 Chromium 目标上会「返回成功但不写入」', () => {
    expect(injectorSource).not.toContain('kAXSelectedTextAttribute');
    expect(injectorSource).toContain('insertViaPasteboard');
  });

  it('安全输入框判定尽力而为：看不到聚焦元素不构成拒绝理由', () => {
    // Claude Desktop does not expose any focus to the system-level AX; 'invisible' is considered a blocking condition.
    // It will reject a whole category of target applications, while the secure input fields must be exposed through AX.
    expect(injectorSource).toContain(
      'if let element = FocusContext.focusedElement(), FocusContext.isSecureField(element)',
    );
  });
});
