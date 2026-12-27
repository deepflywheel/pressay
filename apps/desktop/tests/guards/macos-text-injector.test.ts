import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const injectorSource = readFileSync(
  path.join(appRoot, 'native/mac-helper/Sources/TextInjector.swift'),
  'utf8',
);
const archiveSource = readFileSync(
  path.join(appRoot, 'native/mac-helper/Sources/PasteboardArchive.swift'),
  'utf8',
);
const remoteSource = readFileSync(
  path.join(appRoot, 'native/mac-helper/Sources/RemoteClipboardInsertion.swift'),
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
    expect(injectorSource).toContain(
      'if let inherited, inherited.changeCount == pasteboard.changeCount { return inherited.archived }',
    );
    // The restoration must be a cancelable work item; otherwise, the new delivery cannot take over the previous archive.
    expect(injectorSource).toContain('DispatchWorkItem');
    expect(injectorSource).toContain('execute: restoreWork');
  });

  it('后一次交付被拒前保留上次手动粘贴提供者与待恢复归档', () => {
    const archive = functionBody('private static func takeUserArchive(');
    expect(archive).toContain('guard previous.state == .abandoned else { return nil }');
    expect(archive).not.toContain('deferred = nil');
    const insert = functionBody('private static func insertViaPasteboard(');
    expect(insert.indexOf('guard prepared > generation')).toBeGreaterThan(-1);
    expect(insert.indexOf('cancelPendingRestore()')).toBeGreaterThan(
      insert.indexOf('guard prepared > generation'),
    );
  });

  it('还原前校验 changeCount，第三方改过剪贴板就让用户的新内容优先', () => {
    expect(injectorSource).toContain('guard pasteboard.changeCount == changeCount else { return }');
    expect(archiveSource).toContain('guard pasteboard.changeCount == generation else { return }');
  });

  it('备份和设置中转之间有新复制时不得继续清空，目标取走前易主也不得再自动复制', () => {
    const insertion = functionBody('private static func insertViaPasteboard(');
    const recheck = insertion.lastIndexOf('pasteboard.changeCount == generation');
    expect(recheck).toBeGreaterThan(insertion.indexOf('takeUserArchive('));
    expect(recheck).toBeLessThan(insertion.indexOf('pasteboard.prepareForNewContents('));
    expect(functionBody('private static func deferredReleased(')).toContain('clipboard_protected');
  });

  it('自动中转、原内容还原和退出时补交正文都只写本机剪贴板', () => {
    for (const source of [
      functionBody('private static func insertViaPasteboard('),
      archiveSource,
    ]) {
      expect(source).toContain('prepareForNewContents(with: [.currentHostOnly])');
      expect(source).not.toContain('.clearContents()');
    }
    expect(functionBody('static func materializeBeforeExit(')).toContain(
      'materialize(paste, options: [.currentHostOnly])',
    );
  });

  it('读取任何剪贴板数据前识别远端类型，仅原生文本框可走直写且不能只凭接口成功判定', () => {
    const insert = functionBody('static func insert(');
    expect(insert.indexOf('RemoteClipboardInsertion.insertIfSupported(')).toBeGreaterThan(-1);
    expect(insert.indexOf('RemoteClipboardInsertion.insertIfSupported(')).toBeLessThan(
      insert.indexOf('insertViaPasteboard('),
    );
    expect(remoteSource).toContain('com.apple.is-remote-clipboard');
    expect(remoteSource).not.toContain('.data(forType:');
    expect(remoteSource).not.toContain('kAXValueAttribute');
    expect(insert).toMatch(
      /pasteboard\.types\?\.contains\(RemoteClipboardInsertion\.marker\)[\s\S]*!CGPreflightPostEventAccess\(\)[\s\S]*if preferDirect \{\s*switch RemoteClipboardInsertion/,
    );
    expect(remoteSource).toMatch(
      /isNativeTextView\(element\)[\s\S]*AXUIElementSetAttributeValue[\s\S]*before\.matchesReplacement/,
    );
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

  it('中转正文交出期间同步释放不误判，提供失败保留手动复制入口，仅成功提供后报告读取', () => {
    const provide = injectorSource.slice(injectorSource.indexOf('provideDataForType type'));
    const supply = provide.indexOf('let supplied = item.setString(text, forType: type)');
    const failure = provide.indexOf('guard supplied else');
    const read = provide.indexOf('TextInjector.deferredRead(self)');
    expect(provide.indexOf('rendering = true')).toBeGreaterThan(-1);
    expect(supply).toBeGreaterThan(provide.indexOf('rendering = true'));
    expect(provide.indexOf('rendering = false')).toBeGreaterThan(supply);
    expect(failure).toBeGreaterThan(provide.indexOf('rendering = false'));
    expect(read).toBeGreaterThan(failure);
    expect(provide.slice(failure, read)).toContain('TextInjector.deferredReleased(self)');
    expect(provide.slice(failure, read)).toContain(
      'archived.restore(.general, ifUnchanged: generation)',
    );
    expect(provide.slice(failure, read)).toContain('return');
    expect(provide).toMatch(
      /func pasteboardFinishedWithDataProvider[\s\S]*?guard !rendering else \{ return \}/,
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

  it('修饰键未释放或超时未读时，仅在仍持有中转项时发布已核验的普通文本', () => {
    const timedOut = functionBody('private static func finishUnconsumed(');
    expect(timedOut).toContain('guard paste.state == .waiting else { return }');
    expect(timedOut).toContain('DispatchTime.now() >= deadline');
    expect(timedOut).toContain('materialize(paste, options: [])');
    const copy = functionBody('private static func materialize(');
    const check = copy.indexOf('pasteboard.changeCount == paste.changeCount');
    const prepare = copy.indexOf('prepareForNewContents(with: options)');
    const verify = copy.indexOf('utf16.elementsEqual(paste.text.utf16)');
    expect(check).toBeGreaterThan(-1);
    expect(prepare).toBeGreaterThan(check);
    expect(verify).toBeGreaterThan(prepare);
    expect(copy.indexOf('paste.settle(.copied)')).toBeGreaterThan(verify);
    expect(copy).not.toContain('transientType');
    const insertion = functionBody('private static func insertViaPasteboard(');
    expect(insertion).toContain('let posted = pasteChord.postIfIdle()');
    expect(insertion).toContain('DispatchTime.now() + (posted ? readTimeout : 0)');
    expect(insertion).toContain('DispatchWorkItem { finishUnconsumed(paste, deadline: deadline) }');
    expect(insertion).toContain('deadline: min(limit, deadline ?? limit)');
  });

  it('归档阻塞期间收到的取消在发出原生粘贴和超时复制之前都被核对', () => {
    const main = readFileSync(path.join(appRoot, 'native/mac-helper/Sources/main.swift'), 'utf8');
    const record = main.indexOf('InsertionCancellations.shared.record(id)');
    expect(record).toBeGreaterThan(-1);
    expect(record).toBeLessThan(main.indexOf('DispatchQueue.main.async { dispatch(command:'));
    const insertion = functionBody('private static func insertViaPasteboard(');
    const check = insertion.indexOf('!InsertionCancellations.shared.contains(requestId)');
    expect(check).toBeGreaterThan(insertion.indexOf('takeUserArchive('));
    expect(check).toBeLessThan(insertion.indexOf('pasteChord.postIfIdle()'));
    expect(functionBody('private static func finishUnconsumed(')).toContain(
      'InsertionCancellations.shared.contains(paste.requestId)',
    );
  });

  it('defers only bare Fn before clipboard ownership and rechecks the editable target after waiting', () => {
    const insert = functionBody('static func insert(');
    expect(insert).toContain(
      '!preferDirect && CommandChord.hasOnlyFn() && !IsSecureEventInputEnabled()',
    );
    expect(insert).toContain(
      'focused.map(FocusContext.isEditableTextElement) == true || windowGuard != nil',
    );
    expect(insert).toContain(
      'if waited, let focused, current.map({ CFEqual(focused, $0) }) != true',
    );
    expect(insert).toContain(
      'if waited, let current, !FocusContext.isEditableTextElement(current)',
    );
    expect(insert).toContain('if let windowGuard, windowGuard != WindowGuard() || current != nil');
    expect(injectorSource).toContain('CGEventSource.counterForEventType');
    expect(insert).toMatch(/if waited, let reason = validate\(\)[\s\S]*insertViaPasteboard\(/);
    const paste = functionBody('private static func insertViaPasteboard(');
    expect(paste.match(/pasteChord\.postIfIdle\(\)/g)).toHaveLength(1);
    expect(paste).toMatch(
      /pasteboard.changeCount == prepared, paste.state == \.waiting[\s\S]*postIfIdle/,
    );
  });

  it('cancelling during Fn release removes the scheduled delivery before the reader retires cancellation', () => {
    expect(functionBody('static func cancelInsertion(')).toContain(
      'if let cancel = waitingForFn.removeValue(forKey: requestId) { return cancel() }',
    );
    expect(functionBody('static func insert(')).toMatch(
      /next <= waitLimit && CommandChord\.hasOnlyFn\(\)[\s\S]*asyncAfter\(deadline: next\)[\s\S]*guard waitingForFn.removeValue\(forKey: requestId\) != nil else \{ return \}\s+deliver\(\)/,
    );
  });

  it('取消只影响同一在途请求，未发键时才安全还原旧剪贴板', () => {
    const cancel = functionBody('static func cancelInsertion(');
    expect(cancel).toContain('paste.requestId == requestId, paste.state == .waiting');
    expect(cancel).toContain('abandon(paste)');
    const abandon = functionBody('private static func abandon(');
    expect(abandon).toContain('paste.state = .abandoned');
    expect(abandon).toMatch(
      /if paste.keyPostedAt == nil \{\s+paste.archived.restore\(\.general, ifUnchanged: paste.changeCount\)/,
    );
    expect(abandon).toContain('paste.settle(.failed("clipboard_protected"))');
  });

  it('在慢速备份之后再次校验指令目标和选区，过期请求不得接管剪贴板', () => {
    const insert = functionBody('static func insert(');
    expect(insert).toContain('let matches = targetMatches()');
    expect(insert).toContain('DispatchTime.now() >= deadline');
    const insertion = functionBody('private static func insertViaPasteboard(');
    expect(insertion.indexOf('validate()')).toBeGreaterThan(insertion.indexOf('takeUserArchive('));
    expect(insertion.indexOf('validate()')).toBeLessThan(
      insertion.indexOf('prepareForNewContents'),
    );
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
      'if let element = focused, FocusContext.isSecureField(element)',
    );
    expect(injectorSource).toContain('let focused = FocusContext.focusedElement()');
  });
});
