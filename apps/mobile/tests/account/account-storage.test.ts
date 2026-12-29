import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  expectAppearsBefore,
  code,
  keyboardSources,
} from '../support/mobile-source';

describe('移动端账户存储与历史', () => {
  it('原生历史落地回执使用统一停留时长与宿主代次；入典回执随自动学习退役', () => {
    const keyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');
    const android = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );

    expect(keyboard).toContain('readVisibleSeconds: TimeInterval = 5');
    expect(keyboard).not.toContain('dictionaryReceiptVisibleSeconds');
    expect(android).toContain('LANDING_RECEIPT_VISIBLE_MS = 5_000L');
    expect(android).not.toContain('DICTIONARY_RECEIPT_VISIBLE_MS');
    expect(keyboard).toContain('self.hostSessionGeneration == generation');
    expect(android).toContain('val generation = quota.hostSessionGeneration');
    expect(keyboard).toContain('hostSessionGeneration &+= 1');
    expect(android).toContain('hostSessionGeneration += 1');
  });

  it('键盘账户汇合点接线：偏好快照重建与 ack 展示时 owner', () => {
    const keyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');

    // The judgment ontology is covered by XCTest/semantics in Shared/PressayMobileSemantics.swift;
    // Here, the connection must be strictly maintained: the controller must indeed connect the three decision points to the corresponding convergence points.
    const rebind = keyboard.slice(
      keyboard.indexOf('func rebindOwnerIfNeeded()'),
      keyboard.indexOf('private func refreshSecureInputState()'),
    );
    // rebind: Clears the scope including account preferences snapshots. Rebuilds using the old/new owner's policy, and occurs before the owner's binding is changed.
    expectAppearsBefore(
      rebind,
      'preferencesSnapshot = PressayPreferencesSnapshotPolicy.snapshotAtRendezvous(',
      'stashedAuth = auth',
    );

    expect(rebind).toContain(
      'freshlyLoadedForCurrentOwner: { PressayStore.preferences(ownerId: owner) }',
    );
    expect(rebind).toContain('let auth = PressayStore.authSnapshot()');
    expect(rebind).toContain('guard stashedAuth != auth else { return true }');
    expect(rebind).toContain('sessionChanged: stashedAuth?.accessToken != auth?.accessToken');
    expect(keyboard).toContain('guard let auth, rebindOwnerIfNeeded(), auth == stashedAuth');
    expect(keyboard).toContain('self.copyResult(text, auth: auth)');
    expect(keyboard).toContain('self.hostSessionGeneration == generation, self.ownsResult(auth)');
    const polling = keyboard.split('private func startPolling(')[1]!.split('\n  }\n')[0]!;
    expectAppearsBefore(polling, 'self.rebindOwnerIfNeeded()', 'self.updateLiveComposition(');
    expectAppearsBefore(
      polling,
      'guard self.rebindOwnerIfNeeded()',
      'self.textDocumentProxy.insertText(text)',
    );

    // The quota notice carries no action on iOS (App Review 4.4); it is shown only for the account and host
    // generation it was scheduled for.
    const quotaAction =
      keyboard
        .split('private func showQuotaNotice(')[1]
        ?.split('private func openAppFromNotice')[0] ?? '';
    const quotaSchedule =
      keyboard.split('self.showQuotaNotice(notice, generation: generation)')[0]?.slice(-400) ?? '';

    expect(quotaAction).toContain('action: nil');
    expect(quotaSchedule).toContain('self.ownerId() == notice.ownerId');
    expect(quotaSchedule).toContain('self.hostSessionGeneration == generation');

    // Draft has been retired with the editing area: The keyboard no longer persists any pending text.
    expect(keyboard).not.toContain('writeDraft(');
    expect(keyboard).not.toContain('persistComposerPending');
  });

  it('主 App 与键盘使用同一个账户 SQLite 写入口', () => {
    const keyboard = keyboardSources();
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const database = read('ios/Shared/PressayAccountDatabase.swift');
    const store = read('ios/Shared/PressayStore.swift');
    const history = read('src/app/features/history/useAccountHistory.ts');
    const merge = read('src/domain/mobile-store.ts');

    // Both the host app and the keyboard are updated through the account database transaction history.
    expect(keyboard).toContain(
      'PressayAccountDatabase.appendKeyboardHistory(directory, expectedAuth: auth, entry: entry)',
    );
    expect(database).toContain('return try access(directory) { db in');
    expect(database).toContain('try db.write(entry, policy: "append")');
    expect(keyboard).not.toContain('appHistoryURL');
    expect(keyboard).not.toContain('writeAtomic(');
    expectSourceToContain(runtime, 'try $0.write(entry,policy:policy)');
    expect(runtime).not.toContain('keyboardHistoryURL(ownerId: ownerId), shape');
    expect(runtime).not.toContain('mergeHistory');
    // JSON cache isolation and historical list projection maintain the existing contract.
    expect(store).toContain('.corrupt-');
    expect(history).toContain('mergeHistoryLogs([');
    expect(history).toContain('compactHistoryLog(store.historyApp');
    expect(history).toContain('mobileRuntime.pruneHistory(ownerId, effectiveRetention)');
    expect(history).toContain('mobileRuntime.replaceHistoryEntry(owner, JSON.stringify(entry))');
    expect(history).not.toContain('compactHistory(');
    expect(merge).not.toContain('function mergeHistoryLogs');
    expect(merge).not.toContain('function compactHistoryLog');
    expect(keyboard).not.toContain('mobile_state');
    expect(runtime).not.toContain('mobile_state');
  });

  it('键盘侧账户 SQLite 只在后台串行队列访问，库未迁移时不压缩', () => {
    /** Remove parameters and trailing closures from the queue call: What remains is the code executed directly on the keyboard thread. */
    const withoutQueued = (source: string, queue: RegExp): string => {
      const skip = (text: string, start: number): number => {
        const closer = text[start] === '(' ? ')' : '}';
        let depth = 0;
        for (let index = start; index < text.length; index += 1) {
          if (text[index] === text[start]) depth += 1;
          else if (text[index] === closer && --depth === 0) return index + 1;
        }
        throw new Error('队列调用括号未闭合');
      };
      let rest = source;
      for (let match = queue.exec(rest); match; match = queue.exec(rest)) {
        let end = skip(rest, match.index + match[0].length - 1);
        const trailing = /^\s*\{/u.exec(rest.slice(end));
        if (trailing) end = skip(rest, end + trailing[0].length - 1);
        rest = rest.slice(0, match.index) + rest.slice(end);
      }
      return rest;
    };
    const android = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    );
    const ios = code(keyboardSources());
    const androidDatabase = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayAccountDatabase.kt',
    );
    const iosDatabase = read('ios/Shared/PressayAccountDatabase.swift');

    // Both addition and compression are performed through a queue; there is no access to any account libraries outside of the queue (including the isCurrent determination).
    expect(android).toContain(
      'PressayAccountQueue.keyboard.submit({ PressayAccountDatabase.appendKeyboardHistory(context, store, auth, entry) })',
    );
    expect(android).toContain('PressayAccountQueue.keyboard.run {');
    expect(
      withoutQueued(android, /PressayAccountQueue\.keyboard\.(?:submit\(|run \{)/u),
    ).not.toContain('PressayAccountDatabase.');
    expect(ios.match(/Self\.accountQueue\.async \{/gu)).toHaveLength(2);
    expect(withoutQueued(ios, /Self\.accountQueue\.async \{/u)).not.toContain(
      'PressayAccountDatabase.',
    );
    // The result of the warehouse cutover is returned to the main thread by the caller, and the delivery event is reported according to the actual landing point.
    expect(ios).toContain('DispatchQueue.main.async { completion?(saved) }');
    expect(android).toContain('{ copied, saved -> reportLanding(copied, saved, target) }');
    // Migration and old log import are not executed first when the keyboard is not present: no compression for the entire round if not migrated.
    expect(android).toContain(
      'PressayAccountDatabase.compactKeyboardHistory(context, store, auth)',
    );
    expect(ios).toContain(
      'PressayAccountDatabase.compactKeyboardHistory(directory, expectedAuth: auth)',
    );
    const androidCompact =
      androidDatabase.split('fun compactKeyboardHistory(')[1]?.split('fun isCurrent(')[0] ?? '';
    const iosCompact =
      iosDatabase
        .split('static func compactKeyboardHistory(')[1]
        ?.split('private static func keyboardRetention(')[0] ?? '';
    expectAppearsBefore(
      androidCompact,
      'if (!isCurrent(context, directory)) return',
      'access(context, directory)',
    );
    expectAppearsBefore(
      iosCompact,
      'readAuth() == expectedAuth, isCurrent(directory) else { return }',
      'try access(directory)',
    );

    expect(androidCompact).toContain(
      'store.authSnapshot() == expectedAuth) db.applyRetention(retention)',
    );
    expectAppearsBefore(
      iosCompact,
      'readAuth() == expectedAuth else { return }',
      'try db.applyRetention(retention)',
    );
    // isCurrent Read-Only: Does not create a library, does not migrate, does not write transactions, and does not clean up the old source.
    const androidCheck =
      androidDatabase.split('fun isCurrent(')[1]?.split('.getOrDefault(false)')[0] ?? '';
    const iosCheck = iosDatabase.split('static func isCurrent(')[1]?.split('\n  }\n')[0] ?? '';
    for (const check of [androidCheck, iosCheck]) {
      expect(check).toContain('SELECT count(*) FROM schema_migrations');
      for (const write of [
        'migrate(',
        'transaction',
        'BEGIN',
        'cleanSources',
        'importLegacy',
        'SQLITE_OPEN_CREATE',
        'mkdirs',
        'createDirectory',
      ]) {
        expect(check).not.toContain(write);
      }
    }

    expect(androidCheck).toContain('if (!file.isFile) return false');
    expect(iosCheck).toContain('FileManager.default.fileExists(atPath: url.path)');
  });

  it('Android 录音仓不让键盘主线程与采音线程等账户库，定时清理不做首次迁移（storage 录音存储与 account.sqlite）', () => {
    /** Extract the content within the paired right curly braces, starting from the left curly braces in `opener`. */
    const blocks = (source: string, opener: string): string[] => {
      const found: string[] = [];
      for (let from = source.indexOf(opener); from >= 0; from = source.indexOf(opener, from + 1)) {
        const start = from + opener.length - 1;
        let depth = 0;
        for (let index = start; index < source.length; index += 1) {
          if (source[index] === '{') depth += 1;
          else if (source[index] === '}' && --depth === 0) {
            found.push(source.slice(start + 1, index));
            break;
          }
        }
      }
      return found;
    };
    const body = (source: string, signature: string): string => {
      const [block] = blocks(source, `${signature} {`);
      if (block === undefined) throw new Error(`找不到 ${signature}`);
      return block;
    };
    const store = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayRecordingStore.kt'),
    );
    const voice = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayVoiceClient.kt'),
    );
    const database = /PressayAccountDatabase\.|\b(?:write|load|revise|prune)\(/u;

    // The lock only protects the memory table: there is no method-level or object-level synchronization. The locked block does not access the account library, does not queue, and does not touch files.
    expect(store).not.toContain('@Synchronized');
    expect(store.match(/synchronized\(this\)/gu)).toHaveLength(1);
    expect(store).toContain(
      'fun forContext(context: Context): PressayRecordingStore = instance ?: synchronized(this) {',
    );
    const locked = blocks(store, 'synchronized(lock) {');

    expect(locked.length).toBeGreaterThan(8);
    for (const block of locked) {
      expect(block).not.toMatch(database);
      expect(block).not.toMatch(/accounts\.|queue\.|File\(|RecordingCodec\./u);
    }

    // Entry point for the keyboard main thread: Account library access only occurs in tasks assigned to the account queue.
    const begin = body(
      store,
      'fun begin(id: String, mode: String, expected: PressayAuthSnapshot? = null, allowTransient: Boolean = false, awaitManifest: Boolean = false, practice: Boolean = false): Boolean',
    );
    let beginOnCaller = begin;
    for (const queued of [...blocks(begin, 'accounts.await {'), ...blocks(begin, 'accounts.run {')])
      beginOnCaller = beginOnCaller.replace(queued, '');

    expect(beginOnCaller).not.toMatch(database);
    expect(beginOnCaller).not.toContain('walkTopDown');
    expect(begin).toContain('accounts.run {');
    const finish = body(store, 'fun finish(id: String, complete: Boolean = true): JSONObject?');

    expect(finish).toContain('accounts.run { runCatching(settle)');
    expect(finish).not.toMatch(/accounts\.await|manifest\(id\)|PressayAccountDatabase\./u);
    // The encoder waits only in the encoding queue; any pending disk flushing, summaries, and storage operations are handled in the settle, with the decision to queue or wait made by the caller.
    const close = body(store, 'private fun close(id: String, complete: Boolean): Closing?');

    expect(close).not.toContain('accounts.');
    let closeOnQueue = close;
    for (const settle of blocks(close, 'Closing(JSONObject(capture.manifest.toString())) {'))
      closeOnQueue = closeOnQueue.replace(settle, '');
    for (const settle of blocks(close, 'Closing(null) {'))
      closeOnQueue = closeOnQueue.replace(settle, '');

    expect(closeOnQueue).not.toMatch(database);
    expect(closeOnQueue).not.toMatch(/fd\.sync\(\)|digest\(file\)/u);
    for (const entry of [
      'fun append(id: String, bytes: ByteArray, count: Int)',
      'fun discardTransient(id: String)',
      'fun removeLater(id: String)',
      'fun invalidate()',
    ]) {
      expect(body(store, entry)).not.toMatch(/accounts\.await|PressayAccountDatabase\.|\.get\(\)/u);
    }
    const updateLater = body(store, 'fun updateLater(id: String, patch: JSONObject)');

    expect(updateLater).toContain('accounts.run { runCatching { revise(id, patch) }');
    expect(updateLater).not.toContain('accounts.await');

    // The voice client for the keyboard only uses the entrance of the unequal account library.
    expect(voice).not.toMatch(/recordings\.(?:seal|update|manifest|list|audio|remove)\(/u);
    // Stop, completion and silence seal normally. Cancellation and failure retain incomplete audio.
    expect(voice.match(/recordings\.finish\(runId\)/gu)).toHaveLength(3);
    expect(voice.match(/recordings\.finish\(runId, false\)/gu)).toHaveLength(2);
    expect(voice.match(/recordings\.finish\(/gu)).toHaveLength(5);
    expect(body(voice, 'private fun truncate(): Unit = synchronized(asrRace)')).toContain(
      'rejectIncomplete()',
    );
    expect(body(voice, 'private fun rejectIncomplete()')).toContain(
      'fail(serviceFailureMessage())',
    );
    // A cancellation marker and a bounded diagnostic snapshot both use the nonblocking queue.
    expect(voice.match(/recordings\.updateLater\(/gu)).toHaveLength(2);
    expect(voice).toContain('recordings.updateLater(runId, JSONObject().put("cancelled", true))');
    expect(voice).toContain('recordings.updateLater(runId, JSONObject().put("diagnostics",');
    expect(voice).toContain(
      'localRecording && snapshot.runDiagnostics != null && runAuthSnapshot == store.authSnapshot()',
    );
    expect(store).toMatch(/private val patchable = setOf\([^)]*"diagnostics"/u);
    // A run confirmed silent leaves no history: its recording is removed through the queued entrance.
    expect(body(voice, 'private fun discardSilentRecording()')).toContain(
      'recordings.removeLater(id)',
    );
    expect(body(store, 'fun removeLater(id: String)')).toContain(
      'accounts.run { runCatching { removeStored(owner, id) }',
    );
    expect(voice).toContain('config.optString("outputLanguage", "auto") != "auto"');
    expect(store).toContain(
      '.put("mode", if (mode == "translation") "dictation" else mode).put("inputMode", mode)',
    );
    expect(voice).toContain(
      'localRecording = recordings.begin(runId, inputMode, runAuthSnapshot, allowTransient = true, practice = practice)',
    );

    // Scheduled cleanup is queued in the account queue; accounts not migrated to the current version of the account database will be skipped this round. The host app will migrate them during the read list process.
    const sweep = body(store, 'internal fun sweep()');

    expect(sweep).toContain('accounts.run { prune(importing = false) }');
    expect(body(store, 'private fun prune(importing: Boolean)')).toContain(
      'if (!importing && !PressayAccountDatabase.isCurrent(context, account)) continue',
    );
    expect(body(store, 'fun list(): List<JSONObject> = accounts.await')).toContain(
      'prune(importing = true)',
    );
    expect(store).toContain('private val accounts = PressayAccountQueue.keyboard');
    // The original module list of the host app is recorded in the database. If there is a failure, it will be revoked (the same as before the change).
    const module = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayRecordingsModule.kt'),
    );

    expect(module.match(/recordings\.begin\([^\n]*awaitManifest = true\)/gu)).toHaveLength(2);
  });

  it('历史不提供假反馈发送，并确认所有不可恢复删除', () => {
    const history = read('src/app/features/history/HistoryScreen.tsx');
    const dictionary = read('src/app/features/dictionary/DictionaryScreen.tsx');

    expect(history).not.toContain('发送反馈');
    expect(history).toContain('mobile.history.shorten_keep_title');
    expect(history).toContain('删除这条记录？');
    // A record is a string; the clearing is handled by the retention duration, and there is no separate clearing button.
    // Evidence of row interactions (tap to copy, swipe left actions, command details) is found in HistoryScreen.test.tsx.
    expect(history).toContain('copy(entry.text)');
    expect(history).not.toContain('refinedText');
    expect(history).not.toContain('删除所有历史记录');
    expect(history).not.toContain('onLongPress');
    expect(history).not.toContain('所有听写结果都会出现在这里');
    expect(history).toContain('mobile.history.keep_enabled_body');
    expect(dictionary).toContain(
      "translate(locale, 'mobile.dictionary.delete_title', { word: entry.word })",
    );
    expect(dictionary).toContain('const closeEditing = () => {');
    expect(dictionary).toContain("setWord('');");
  });
});
