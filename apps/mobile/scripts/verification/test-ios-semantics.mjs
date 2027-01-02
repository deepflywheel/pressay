#!/usr/bin/env node

import { rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMobileBuildDirectory } from '../mobile-artifacts.mjs';

if (process.platform !== 'darwin')
  throw new Error('iOS 语义测试只能在 macOS + Swift 工具链上执行。');

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pods = spawnSync(
  'pod',
  ['ipc', 'podfile', path.join(mobileRoot, 'tests/fixtures/pod-paths.rb')],
  {
    stdio: 'inherit',
    timeout: 30_000,
  },
);
if (pods.error) throw pods.error;
if (pods.status !== 0)
  throw new Error(`CocoaPods 路径行为回归失败（exit=${String(pods.status ?? 'signal')}）`);
const temporary = createMobileBuildDirectory('ios-semantics-');
const main = path.join(temporary, 'main.swift');
const executable = path.join(temporary, 'test-ios-semantics');

writeFileSync(
  main,
  `
import Foundation

final class PictureInPictureControlsProbe: NSObject {
  @objc dynamic var controlsStyle = 0
}

@objc(PressayPictureInPictureAdapterProbe)
final class PictureInPictureAdapterProbe: NSObject {
  @objc dynamic func _proxyControlsStyle() -> Int { 1 }
  @objc dynamic func _proxyControlsStyleName() -> NSString { "Playback" }
  @objc dynamic func existingContentType(_ proxy: AnyObject?) -> Int { 0 }
}

func pictureInPictureContentType(of adapter: NSObject, selectorName: String) -> Int? {
  let selector = NSSelectorFromString(selectorName)
  guard adapter.responds(to: selector), let implementation = adapter.method(for: selector) else { return nil }
  typealias Callback = @convention(c) (AnyObject, Selector, AnyObject?) -> Int
  return unsafeBitCast(implementation, to: Callback.self)(adapter, selector, nil)
}

func require(_ condition: @autoclosure () -> Bool, _ message: String) {
  if !condition() { fatalError(message) }
}

func checkWordCountFixtures() throws {
  guard let path = ProcessInfo.processInfo.environment["PRESSAY_WORD_COUNT_FIXTURES"] else {
    fatalError("缺少字数夹具路径")
  }
  let failures = try WordCountFixtures.mismatches(in: URL(fileURLWithPath: path))
  require(failures.isEmpty, failures.joined(separator: "\\n"))
}

/// Official login handover PKCE: S256 vector from Appendix B of RFC 7636 and server-side secret format.
func checkBrowserLoginSecrets() {
  require(BrowserSignInSecrets.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", "PKCE S256 vector failed")
  guard let first = try? BrowserSignInSecrets.make(), let second = try? BrowserSignInSecrets.make() else { fatalError("secure random unavailable") }
  for secret in [first.verifier, first.flowId, first.challenge] {
    require(secret.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil, "OAuth secret shape violated")
  }
  require(first.challenge == BrowserSignInSecrets.challenge(for: first.verifier), "challenge not derived from verifier")
  require(first.verifier != first.flowId && first != second, "OAuth secrets repeated")
}

/// The default keyboard corresponding to the system language: Swift and JS run the same fixture, with each item being equal.
func checkDefaultKeyboardFixtures() {
  guard let path = ProcessInfo.processInfo.environment["PRESSAY_DEFAULT_KEYBOARD_FIXTURES"],
        let data = FileManager.default.contents(atPath: path),
        let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
        let cases = root["cases"] as? [[String: Any]], cases.count > 20 else {
    fatalError("missing default keyboard fixtures")
  }
  var failures: [String] = []
  for item in cases {
    guard let locale = item["locale"] as? String, let expected = item["expected"] as? [String] else {
      fatalError("malformed default keyboard fixture")
    }
    let actual = KeyboardEntry.recommendedTypingIds(systemLocale: locale)
    if actual != expected { failures.append("\\(locale): expected \\(expected), got \\(actual)") }
  }
  require(failures.isEmpty, "default keyboard fixtures failed:\\n" + failures.joined(separator: "\\n"))
  // Table of Contents id Restore Entry: locale and layout are taken from the id itself. There are no entries for ids that are not part of the table of contents.
  require(KeyboardEntry.catalogTypingIds.count == KeyboardEntry.catalogTypingOrder.count, "catalog order repeats an id")
  for id in KeyboardEntry.catalogTypingOrder {
    guard let entry = KeyboardEntry.catalogTyping(id: id) else { fatalError("catalog id \\(id) has no entry") }
    require(entry.isTyping && "ime:\\(entry.locale):\\(entry.layout)" == id, "catalog entry drifted from its id: \\(id)")
  }
  require(KeyboardEntry.catalogTyping(id: "ime:zh-CN:pinyin-qwerty")?.engineSchema == "zh_hans_pinyin", "derived pinyin entry lost its engine")
  require(KeyboardEntry.catalogTyping(id: "ime:zh-CN:t9") == nil, "id outside the catalog produced an entry")
}

/// Ruling on lists and selected items, switching「Selected and restored」).
func checkKeyboardRosterResolution() {
  func json(_ entry: KeyboardEntry) -> [String: Any] {
    ["type": entry.isVoice ? "voice" : "ime", "id": entry.id, "locale": entry.locale, "layout": entry.layout]
  }
  let english = KeyboardEntry.catalogTyping(id: "ime:en-US:qwerty")!
  let pinyin = KeyboardEntry.catalogTyping(id: "ime:zh-CN:pinyin-qwerty")!
  let german = KeyboardEntry.catalogTyping(id: "ime:de-DE:qwertz")!
  let full = [json(.voice), json(english), json(pinyin)]
  func resolve(_ keyboards: [[String: Any]]?, saved: String? = nil, remembered: String? = nil, fullAccess: Bool, locale: String = "zh-Hans-CN") -> KeyboardRoster.Resolution {
    KeyboardRoster.resolve(keyboards: keyboards, savedSelectedId: saved, rememberedTypingId: remembered, fullAccess: fullAccess, systemLocale: locale)
  }

  // Full access starts on voice if enabled, without changing the order or adding a removed pane.
  require(resolve(full, saved: "voice", fullAccess: true) == .init(entries: [.voice, english, pinyin], selected: .voice), "full access lost the saved voice selection")
  require(resolve(full, saved: pinyin.id, fullAccess: true).selected == .voice, "typing leaked across editors")
  require(resolve([json(english), json(.voice)], saved: english.id, fullAccess: true).selected == .voice, "voice must be found by identity")
  require(resolve([json(english), json(pinyin)], saved: pinyin.id, fullAccess: true).selected == pinyin, "removed voice must stay removed")
  require(resolve(full, saved: "ime:fr-FR:azerty", fullAccess: true).selected == .voice, "removed selection must fall back to the first entry")
  require(resolve(full, saved: "voice-composer", fullAccess: true).selected == .voice, "legacy voice selection was not migrated")
  require(resolve(full, remembered: pinyin.id, fullAccess: true).selected == .voice, "in-process memory leaked into full access resolution")
  require(resolve(nil, fullAccess: true) == .init(entries: [], selected: .voice), "full access must not derive a local default list")
  require(resolve([], fullAccess: true) == .init(entries: [], selected: .voice), "empty list changed under full access")

  // Unfully enabled access, list readable: Use the list, the current face is always the typing face, four levels of values.
  require(resolve(full, saved: pinyin.id, fullAccess: false) == .init(entries: [.voice, english, pinyin], selected: pinyin), "saved typing face was not kept")
  require(resolve(full, saved: "voice", fullAccess: false).selected == english, "voice selection must fall to the first typing face")
  require(resolve(full, saved: "voice", remembered: pinyin.id, fullAccess: false).selected == pinyin, "last typing face of this process was forgotten")
  require(resolve(full, saved: english.id, remembered: pinyin.id, fullAccess: false).selected == english, "saved typing face must outrank in-process memory")
  require(resolve(full, remembered: german.id, fullAccess: false).selected == english, "remembered face outside the list was used")
  require(resolve(full, fullAccess: false).selected == english, "missing selection must fall to the first typing face")
  // List readable but not typed: The built-in English text takes the typing responsibility, it does not appear in the list.
  let voiceOnly = resolve([json(.voice)], saved: "voice", fullAccess: false)
  require(voiceOnly == .init(entries: [.voice], selected: .fallbackTyping), "list without typing face must use the built-in fallback")
  require(!voiceOnly.entries.contains(.fallbackTyping), "fallback typing face leaked into the list")
  require(resolve([], fullAccess: false) == .init(entries: [], selected: .fallbackTyping), "empty list must still type")
  // Rows outside of the table only, historical voice surface convergence remains unchanged.
  let dirty = resolve([["type": "voice", "id": "voice-direct"], ["type": "ime", "id": "ime:zh-CN:t9", "locale": "zh-CN", "layout": "t9"], json(pinyin)], fullAccess: false)
  require(dirty == .init(entries: [.voice, pinyin], selected: pinyin), "bad rows must be dropped one by one")

  // Unfully accessible, device files cannot be read: locally derived "voice + English + system language corresponding keyboard" is used as the first typing surface.
  require(resolve(nil, fullAccess: false, locale: "zh-Hans-CN") == .init(entries: [.voice, english, pinyin], selected: english), "derived default list for zh-Hans drifted")
  require(resolve(nil, fullAccess: false, locale: "de-AT") == .init(entries: [.voice, english, german], selected: english), "derived default list for de drifted")
  require(resolve(nil, fullAccess: false, locale: "en-GB") == .init(entries: [.voice, english], selected: english), "english system must derive english only")
  require(resolve(nil, fullAccess: false, locale: "zh-Hant-TW") == .init(entries: [.voice, english], selected: english), "traditional system must not derive pinyin")
  require(resolve(nil, remembered: pinyin.id, fullAccess: false, locale: "zh-CN").selected == pinyin, "derived list ignored the last typing face of this process")
  require(resolve(nil, fullAccess: false, locale: "zh-CN").entries.count >= 2, "derived list must stay switchable")

  // Roster: Changes take effect in memory first; if writing fails, no rollback is performed; reappears back to the typing surface; does not save to disk except for one read.
  var writes: [String] = []
  var keyboards: [[String: Any]]? = nil
  let roster = KeyboardRoster(
    storage: .init(readKeyboards: { keyboards }, readSelectedId: { nil }, writeSelectedId: { id in writes.append(id); return false }),
    fullAccess: false,
    systemLocale: "zh-Hans-CN"
  )
  require(writes.isEmpty, "resolution wrote to storage")
  require(roster.entries == [.voice, english, pinyin] && roster.selected == english, "roster did not derive the default list")
  require(roster.select(id: pinyin.id) && roster.selected == pinyin, "failed write rolled the switch back")
  require(roster.select(id: "voice") && roster.selected == .voice, "voice face must stay reachable without full access")
  require(writes == [pinyin.id, "voice"], "selection was not offered to storage")
  require(!roster.select(id: german.id) && roster.selected == .voice, "face outside the list was selected")
  roster.reload(fullAccess: false, systemLocale: "zh-Hans-CN")
  require(roster.selected == pinyin, "reappearing keyboard must return to the last typing face")
  require(writes.count == 2, "reload wrote to storage")
  // After full access is enabled, all deductions become ineffective: the list cannot be read, indicating an empty table and no voice interface.
  roster.reload(fullAccess: true, systemLocale: "zh-Hans-CN")
  require(roster.entries.isEmpty && roster.selected == .voice, "local default list survived full access")
  keyboards = full
  roster.reload(fullAccess: true, systemLocale: "zh-Hans-CN")
  require(roster.select(id: pinyin.id) && roster.selected == pinyin, "manual selection must stick while open")
  roster.reload(fullAccess: true, systemLocale: "zh-Hans-CN")
  require(roster.typingEntry == pinyin && writes.count == 3, "reopening must retain secure typing without a write")
  roster.reload(fullAccess: true, systemLocale: "zh-Hans-CN")
  require(roster.entries == [.voice, english, pinyin] && roster.selected == .voice, "full access roster drifted")
}

/// The criterion for the emergence of switched teaching: It only occurs when all five conditions are met simultaneously.
func checkSwitchTutorialPolicy() {
  func show(secure: Bool = false, run: Bool = false, coach: Bool = false, faces: Int = 2, seen: Bool = false) -> Bool {
    PressayKeyboardSwitchTutorialPolicy.shouldShow(secureInput: secure, runActive: run, coachActive: coach, switchableFaces: faces, seen: seen)
  }
  require(show(), "tutorial hidden although every condition holds")
  require(show(faces: 5), "tutorial hidden with more than two faces")
  require(!show(secure: true), "tutorial shown in secure input")
  require(!show(run: true), "tutorial shown over an active run")
  require(!show(coach: true), "tutorial shown over the onboarding coach")
  require(!show(faces: 1) && !show(faces: 0), "tutorial shown with nothing to switch to")
  require(!show(seen: true), "tutorial shown twice on one device")
}

@main struct PressayMobileSemanticsTests {
  static func main() async throws {
    try! checkNotificationSchedulerScenarios(ProcessInfo.processInfo.environment["PRESSAY_NOTIFICATION_FIXTURES"]!)
    try checkWordCountFixtures()
    let rewrite = PressayRewriteRange(head: "旧", selected: "", tail: "正文")
    func atEnd(_ before: String, _ selected: String, _ after: String, scope: PressayRewriteScope = .all) -> Bool {
      PressayRewriteRangePolicy.atMaterialEnd(range: rewrite, scope: scope, before: before, selected: selected, after: after)
    }
    require(atEnd("旧正文", "", ""), "光标停在原文末尾时允许替换")
    require(!atEnd("旧正", "", "文"), "等待期间光标前移时必须保留原文")
    require(!atEnd("新正文", "", ""), "等待期间原文被修改时禁止删除")
    require(!atEnd("旧正文", "选区", ""), "等待期间产生选区时禁止删除")
    require(!atEnd("", "", ""), "无法读取素材时禁止删除")
    require(atEnd("旧正文", "", "\\n下一段", scope: .paragraph), "段落改写允许段落末尾保留下段")
    checkBrowserLoginSecrets()
    let suite = "practice-" + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(100.0, forKey: "onboarding_coach_at")
    for mode in ["dictation", "translation", "command"] {
      defaults.set(mode, forKey: "onboarding_coach")
      require(PressayPractice.current(defaults, now: 104.9) == mode, "引导练习标记有效时只用临时录音")
      require(PressayPractice.current(defaults, now: 105) == nil, "引导练习标记过期后恢复历史偏好")
    }
    defaults.removeObject(forKey: "onboarding_coach")
    require(PressayPractice.current(defaults, now: 101) == nil, "退出练习后立即停止使用练习标记")
    checkDefaultKeyboardFixtures()
    checkKeyboardRosterResolution()
    checkSwitchTutorialPolicy()
    let serverId = "00112233-4455-4677-8899-aabbccddeeff"
    for name in ["run_editable_inserted", "run_failed", "run_cancelled", "run_empty"] {
      let event = PressayWirePayloads.runTerminal(
        eventId: "local", name: name, clientVersion: "1", mode: "dictation", serverRunId: serverId
      )
      require(event["serverRunId"] as? String == serverId, "终态必须保留服务端身份")
      require(event["eventId"] as? String == "local", "服务端身份不得替换客户端幂等键")
    }
    for reason in ["command_failed", "timeout", "network_unavailable", "quota_exhausted", "audio_encoding_failed", "authentication_failed", "service_unavailable"] {
      let failure = PressayWirePayloads.runTerminal(eventId: "local", name: "run_failed", clientVersion: "1", mode: "command", reason: reason)
      require(failure["reason"] as? String == reason, "lost failure reason")
    }
    let invalid = PressayWirePayloads.runTerminal(eventId: "local", name: "run_failed", clientVersion: "1", mode: "command", reason: "private text")
    require(invalid["reason"] as? String == "unknown", "unrecognized metadata leaked")
    let cancelled = PressayWirePayloads.runTerminal(eventId: "local", name: "run_cancelled", clientVersion: "1", mode: "command", reason: "timeout")
    require(cancelled["reason"] == nil, "cancellation inherited failure reason")
    for outcome in ["unmodified", "modified"] {
      let confirmed = PressayWirePayloads.runTerminal(
        eventId: "local", name: "run_editable_inserted", clientVersion: "1", mode: "dictation", dictationObservation: outcome
      )
      require(confirmed["dictationObservation"] as? String == outcome, "观察确认枚举必须保留")
      require(confirmed["eventId"] as? String == "local", "观察补报复用原口述幂等键")
    }
    let noTicket = PressayWirePayloads.runTerminal(
      eventId: "local", name: "run_failed", clientVersion: "1", mode: "dictation"
    )
    require(noTicket["serverRunId"] is NSNull, "未领票必须显式上传 null")
    // swiftc does not define DEBUG: The release path must be actually executed; it is not enough to only check the existence of setters in the source code.
    let pipControls = PictureInPictureControlsProbe()
    require(PictureInPictureAppearance.applyControlsStyle(on: pipControls, carrierInstalled: true), "PiP appearance was skipped outside DEBUG")
    require(pipControls.controlsStyle == 3, "AVKit would overwrite the carrier content type after start")
    require(PictureInPictureAppearance.applyControlsStyle(on: pipControls, carrierInstalled: false), "PiP fallback appearance was skipped")
    require(pipControls.controlsStyle == 2, "PiP controls remain visible in the fallback")
    require(!PictureInPictureAppearance.applyControlsStyle(on: NSObject(), carrierInstalled: true), "missing PiP selector must be skipped safely")

    // Content type carried: If the adapter does not have this callback, it will be added; if there is a callback with the same signature, it will be replaced. Always return QNBacklink.
    let pipContentAdapter = PictureInPictureAdapterProbe()
    require(
      pictureInPictureContentType(of: pipContentAdapter, selectorName: "pictureInPictureProxyContentType:") == nil,
      "PiP adapter probe must start without the content type callback"
    )
    require(
      PictureInPictureAppearance.installCarrierContentType(onClassNamed: "PressayPictureInPictureAdapterProbe", selectorName: "pictureInPictureProxyContentType:"),
      "PiP carrier content type was skipped outside DEBUG"
    )
    require(
      pictureInPictureContentType(of: pipContentAdapter, selectorName: "pictureInPictureProxyContentType:") == 6,
      "PiP carrier still evicts other apps' PiP"
    )
    require(
      PictureInPictureAppearance.installCarrierContentType(onClassNamed: "PressayPictureInPictureAdapterProbe", selectorName: "existingContentType:"),
      "an existing PiP content type callback must be replaced"
    )
    require(pipContentAdapter.existingContentType(nil) == 6, "replaced PiP content type callback must return the carrier type")
    require(
      !PictureInPictureAppearance.installCarrierContentType(onClassNamed: "PressayMissingPictureInPictureAdapter", selectorName: "pictureInPictureProxyContentType:"),
      "missing PiP adapter class must be skipped safely"
    )
    require(
      !PictureInPictureAppearance.installCarrierContentType(onClassNamed: "PressayPictureInPictureAdapterProbe", selectorName: "_proxyControlsStyleName"),
      "PiP content type callback with a foreign signature must be skipped safely"
    )

    // Carrier Style: After replacement, the adapter always returns SelfView. Skips cases where there is no class, no selector, or the signature does not match.
    let pipAdapter = PictureInPictureAdapterProbe()
    require(pipAdapter._proxyControlsStyle() == 1, "PiP adapter probe must start from the system style")
    require(
      PictureInPictureAppearance.installCarrierStyle(onClassNamed: "PressayPictureInPictureAdapterProbe", selectorName: "_proxyControlsStyle"),
      "PiP carrier style was skipped outside DEBUG"
    )
    require(pipAdapter._proxyControlsStyle() == 5, "PiP carrier still evicts other apps' PiP")
    require(
      !PictureInPictureAppearance.installCarrierStyle(onClassNamed: "PressayMissingPictureInPictureAdapter", selectorName: "_proxyControlsStyle"),
      "missing PiP adapter class must be skipped safely"
    )
    require(
      !PictureInPictureAppearance.installCarrierStyle(onClassNamed: "PressayPictureInPictureAdapterProbe", selectorName: "_missingProxyControlsStyle"),
      "missing PiP adapter selector must be skipped safely"
    )
    require(
      !PictureInPictureAppearance.installCarrierStyle(onClassNamed: "PressayPictureInPictureAdapterProbe", selectorName: "_proxyControlsStyleName"),
      "PiP adapter selector with a foreign signature must be skipped safely"
    )

    // Directly written observation window pure logic.
    require(PressayDictionaryObservation.snapshot(before: String(repeating: "前", count: 25000), selected: "选", after: String(repeating: "后", count: 25000)) == String(repeating: "前", count: 5000) + "选" + String(repeating: "后", count: 5000), "large fields must yield bounded local snapshots")
    require(PressayDictionaryObservation.snapshot(before: "", selected: String(repeating: "选", count: 5001), after: "") == nil, "oversized selection must discard snapshot")
    require(PressayDictionaryObservation.snapshot(before: "", selected: String(repeating: "选", count: 5000), after: "")?.utf16.count == 5000, "selection limit is inclusive")
    require(PressayDictionaryObservation.snapshot(before: "😀" + String(repeating: "字", count: 4999), selected: "", after: String(repeating: "字", count: 4999) + "😀") == String(repeating: "字", count: 9998), "context clipping must preserve surrogate pairs")
    let inserted = "今天中国人民共和过成立了"
    require(PressayDictionaryObservation.open(insertedText: inserted, fullField: "别的内容", now: 0) == nil, "field without inserted text must not open")
    guard let observation = PressayDictionaryObservation.open(insertedText: inserted, fullField: "记录：" + inserted, now: 0) else {
      fatalError("field containing inserted text must open")
    }
    require(observation.outcome() == .notModified, "unchanged field must not upload")
    require(!observation.observe(content: "记录：今天中国人民共和国成立了", now: 14.5), "edit resets idle timer")
    require(observation.observe(content: "记录：今天中国人民共和国成立了", now: 29.5), "idle timer ends after 15s without edits")
    require(observation.outcome() == .upload, "single-word correction uploads")
    require(PressayDictionaryObservation.analyze(original: "记录：今天中国人民共和过成立了，我们讨论了定位。", current: "记录：").isLargeModify, "shrinking below 20% is a large modify")
    let now = Date(timeIntervalSince1970: 1_000)

    require(PressayHostSessionPolicy.accepts(expectedGeneration: 4, currentGeneration: 4, visible: true), "same visible host rejected")
    require(!PressayHostSessionPolicy.accepts(expectedGeneration: 4, currentGeneration: 5, visible: true), "old host generation accepted")
    require(!PressayHostSessionPolicy.accepts(expectedGeneration: 4, currentGeneration: 4, visible: false), "hidden host accepted")
    require(PressayQuotaNoticeTargetPolicy.expiresAt(runActive: true, terminalAt: now.addingTimeInterval(60)) == nil, "long run target expired from T_press")
    require(PressayQuotaNoticeTargetPolicy.expiresAt(runActive: false, terminalAt: now) == now.addingTimeInterval(45), "terminal quota enhancement window drifted")
    var quotaGate = PressayQuotaNoticeDeferralGate()
    require(
      quotaGate.receive(requestId: "run-1", activeRequestId: "run-1", generation: 8, validEnvelope: true) == .deferUntilTerminal,
      "notice arriving before result was not deferred"
    )
    require(quotaGate.consumeAfterTerminal(requestId: "run-1", generation: 8), "matching terminal did not release deferred notice")
    require(!quotaGate.consumeAfterTerminal(requestId: "run-1", generation: 8), "deferred notice displayed more than once")
    require(
      quotaGate.receive(requestId: "run-old", activeRequestId: "run-new", generation: 9, validEnvelope: true) == .drop,
      "notice crossed request boundary"
    )
    require(
      quotaGate.receive(requestId: "run-2", activeRequestId: nil, generation: 9, validEnvelope: true) == .presentNow,
      "terminal notice was not immediately presentable"
    )
    require(PressayKeyboardRunCompletionPolicy.decision(cancelMarkerExists: true) == .discardCancelled, "cancelled secure run would persist result")
    require(PressayKeyboardRunCompletionPolicy.decision(cancelMarkerExists: false) == .writeResult, "live run result rejected")
    // Empty final state: Write the JSON in the same format as the host app's result.json, where null is represented as NSNull.
    let emptyResultJson = try! JSONSerialization.data(withJSONObject: ["text": "", "error": NSNull(), "metadata": NSNull()])
    let emptyResult = (try! JSONSerialization.jsonObject(with: emptyResultJson)) as! [String: Any]
    require(PressayHistoryFormat.fallbackStatus(copied: true) == "copied", "clipboard success status")
    require(PressayHistoryFormat.fallbackStatus(copied: false) == "failed", "clipboard failure status")
    require(PressayKeyboardRunResultPolicy.waitDelay(elapsedMs: 0) == 2, "delivery wait deadline")
    require(PressayKeyboardRunResultPolicy.isEmptyTerminal(text: emptyResult["text"], error: emptyResult["error"]), "JSON null error turned an empty result into a failure")
    require(!PressayKeyboardRunResultPolicy.isEmptyTerminal(text: "", error: "语音服务暂时不可用，请重试"), "failure message swallowed as an empty result")
    require(!PressayKeyboardRunResultPolicy.isEmptyTerminal(text: "你好", error: nil), "delivered text treated as an empty result")
    require(!PressayKeyboardRunResultPolicy.isEmptyTerminal(text: nil, error: nil), "result without text treated as an empty result")
    // After the point, a supplementary jump occurs (true device verification): After stopping, the host app writes that it is in the process of organizing or has reached any final state, and only if it has not progressed will a supplementary jump occur.
    require(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .idle), "empty terminal idle pulled the user out of the host")
    require(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .refining), "refining did not count as stop acknowledged")
    require(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .succeeded), "succeeded did not count as stop acknowledged")
    require(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .failed), "failed did not count as stop acknowledged")
    require(!PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .sustained), "stop wake skipped while the main app still listened")
    require(!PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .preparing), "stop wake skipped before the main app advanced")
    require(!PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: nil), "stop wake skipped although the main app never answered")
    let dictationFields = PressayCommandModePolicy.historyFields(.dictation, instruction: "ignored")
    require(dictationFields["mode"] as? String == "dictation" && dictationFields["command"] == nil, "dictation history line lost its mode or gained command detail")
    let commandFields = PressayCommandModePolicy.historyFields(.command(selection: "明天开会"), instruction: "翻译成英文")
    require(commandFields["mode"] as? String == "command", "command history line lost its mode")
    require((commandFields["command"] as? [String: String]) == ["original": "明天开会", "instruction": "翻译成英文"], "command history detail drifted")
    // Historical oral context: The oral narration and translation are carried out as they were initiated; the command lines and various items are left blank.
    let historyContext: [String: Any] = ["appId": "com.example.notes", "input": ["before": "前文"]]
    require((PressayDictationContext.historyContext(historyContext, mode: .dictation)?["input"] as? [String: String]) == ["before": "前文"]
      && PressayDictationContext.historyContext(historyContext, mode: .translation)?["appId"] as? String == "com.example.notes"
      && PressayDictationContext.historyContext(historyContext, mode: .command(selection: "选区")) == nil
      && PressayDictationContext.historyContext(nil, mode: .dictation) == nil
      && PressayDictationContext.historyContext(["input": ["before": "", "after": ""]], mode: .dictation) == nil,
      "history line context follows the run's dictation context")
    let partialFields = PressayCommandModePolicy.historyFields(.command(selection: nil), instruction: "翻译成英文")
    require(partialFields["mode"] as? String == "command" && partialFields["command"] == nil, "half-known command detail must drop the detail, not the line")
    require(
      PressayKeyboardRunCompletionPolicy.clearsEmittedControls(.writeResult),
      "run that left the active set kept its emitted control marks"
    )
    require(
      !PressayKeyboardRunCompletionPolicy.clearsEmittedControls(.discardCancelled),
      "cancel tombstone lost its emitted marks and would be re-cancelled every second"
    )
    require(
      PressayKeyboardStartEmissionPolicy.mayEmitStart(alreadyEmitted: false, completed: false, tombstoned: false),
      "fresh keyboard run was never started"
    )
    require(
      !PressayKeyboardStartEmissionPolicy.mayEmitStart(alreadyEmitted: false, completed: false, tombstoned: true),
      "cancelled or aborted run was restarted"
    )
    require(
      !PressayKeyboardStartEmissionPolicy.mayEmitStart(alreadyEmitted: true, completed: false, tombstoned: false),
      "start emitted twice in one process"
    )
    require(
      !PressayKeyboardStartEmissionPolicy.mayEmitStart(alreadyEmitted: false, completed: true, tombstoned: false),
      "completed run replayed as a new start"
    )
    require(!PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: "owner-a", currentOwnerId: "owner-a"), "same owner forced a rebind")
    require(PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: "owner-a", currentOwnerId: "owner-b"), "account switch kept old account memory")
    require(PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: "owner-a", currentOwnerId: nil), "logout kept account memory")
    require(PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: nil, currentOwnerId: "owner-a"), "login kept logged-out memory")
    // Saving the history will trigger account rebinding; the old results cannot be copied to a new account just because the binding has been updated.
    require(PressayAccountOwnerPolicy.ownsResult(resultOwnerId: "a", stashedOwnerId: "a", currentOwnerId: "a"), "current result rejected")
    require(!PressayAccountOwnerPolicy.ownsResult(resultOwnerId: "a", stashedOwnerId: "a", currentOwnerId: "b"), "copy crossed pending account switch")
    require(!PressayAccountOwnerPolicy.ownsResult(resultOwnerId: "a", stashedOwnerId: "b", currentOwnerId: "b"), "history rebind reassigned old result")
    require(!PressayAccountOwnerPolicy.ownsResult(resultOwnerId: "a", stashedOwnerId: nil, currentOwnerId: nil), "copy survived logout")
    require(!PressayAccountOwnerPolicy.ownsResult(resultOwnerId: nil, stashedOwnerId: nil, currentOwnerId: nil), "ownerless result accepted")
    let stalePreferences: [String: Any] = ["historyRetention": "forever", "spokenLanguages": ["ja"]]
    var preferenceLoads = 0
    let rebuiltPreferences = PressayPreferencesSnapshotPolicy.snapshotAtRendezvous(
      stashedOwnerId: "owner-a",
      currentOwnerId: "owner-b",
      stashedSnapshot: stalePreferences,
      freshlyLoadedForCurrentOwner: { preferenceLoads += 1; return [:] }
    )
    require(preferenceLoads == 1, "account switch did not reload preferences for the new owner")
    require(rebuiltPreferences.isEmpty, "old owner preferences leaked across account switch")
    let keptPreferences = PressayPreferencesSnapshotPolicy.snapshotAtRendezvous(
      stashedOwnerId: "owner-a",
      currentOwnerId: "owner-a",
      stashedSnapshot: stalePreferences,
      freshlyLoadedForCurrentOwner: { preferenceLoads += 1; return [:] }
    )
    require(preferenceLoads == 1, "unchanged owner re-read preferences at rendezvous")
    require(keptPreferences["historyRetention"] as? String == "forever", "unchanged owner lost stashed preferences")
    require(PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: "owner-a", currentOwnerId: "owner-a"), "same-owner quota ack rejected")
    require(!PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: "owner-a", currentOwnerId: "owner-b"), "quota ack crossed account boundary")
    require(!PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: "owner-a", currentOwnerId: nil), "quota ack survived logout")
    require(!PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: nil, currentOwnerId: "owner-a"), "ownerless quota ack accepted")
    require(PressayKeyboardLiveWritePolicy.allowsWrite(resultExists: false, cancelExists: false, abortExists: false), "live write blocked for active run")
    require(!PressayKeyboardLiveWritePolicy.allowsWrite(resultExists: true, cancelExists: false, abortExists: false), "live revived after result")
    require(!PressayKeyboardLiveWritePolicy.allowsWrite(resultExists: false, cancelExists: true, abortExists: false), "live persisted after cancel")
    require(!PressayKeyboardLiveWritePolicy.allowsWrite(resultExists: false, cancelExists: false, abortExists: true), "live persisted after abort")
    let maximum = TimeInterval(PressaySpeechTiming.maxRunMs) / 1_000
    require(PressayCaptureHardStopPolicy.remainingSeconds(elapsedSinceConfirm: 0, maximum: maximum) == maximum, "native hard stop did not arm from confirm")
    require(PressayCaptureHardStopPolicy.remainingSeconds(elapsedSinceConfirm: maximum + 1, maximum: maximum) == 0, "native hard stop exceeded the generated duration limit")

    let context = PressayDictationContext.input(before: String(repeating: "😀", count: 600), after: nil, selected: nil)
    require(context["before"]?.utf16.count == 1000, "context before budget violated")
    require(context["after"] == nil, "missing context invented")
  }
}
`,
);

const sources = [
  path.join(mobileRoot, 'ios/Shared/Keyboard/PressayNotificationScheduler.swift'),
  path.join(mobileRoot, 'ios/Tests/NotificationSchedulerScenarios.swift'),
  path.join(mobileRoot, 'ios', 'PressayMobile', 'PictureInPictureAppearance.swift'),
  path.join(mobileRoot, 'ios', 'PressayMobile', 'BrowserSignInSecrets.swift'),
  path.join(mobileRoot, 'ios', 'Shared', 'PressayHistoryFormat.generated.swift'),
  path.join(mobileRoot, 'ios', 'Shared', 'PressayKeyboardCatalog.generated.swift'),
  path.join(mobileRoot, 'ios', 'Shared', 'PressayRunPhase.generated.swift'),
  path.join(mobileRoot, 'ios', 'Shared', 'PressayMobileSemantics.swift'),
  path.join(mobileRoot, 'ios', 'Shared', 'PressayWirePayloads.swift'),
  path.join(mobileRoot, 'ios', 'Shared', 'Dictionary', 'PressayDictionaryObservation.swift'),
  path.join(mobileRoot, 'ios', 'PressayKeyboard', 'PressayWordCount.swift'),
  path.join(mobileRoot, 'ios', 'Tests', 'WordCountFixtures.swift'),
  path.join(mobileRoot, 'ios', 'PressayKeyboard', 'KeyboardSurface.swift'),
  main,
];
const defaultKeyboardFixtures = path.join(
  mobileRoot,
  'src',
  'keyboard',
  'default-keyboards.fixtures.json',
);
const wordCountFixtures = path.resolve(
  mobileRoot,
  '..',
  '..',
  'packages',
  'word-count',
  'fixtures',
  'cases.json',
);

try {
  const wordCount = path.resolve(mobileRoot, '../../packages/word-count');
  const library = path.resolve(
    mobileRoot,
    '../../artifacts/shared/packages/word-count/native/host',
  );
  const build = spawnSync(
    process.execPath,
    [path.join(wordCount, 'scripts/build-native.mjs'), 'host', library],
    {
      stdio: 'inherit',
      timeout: 180_000,
    },
  );
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
  const compile = spawnSync(
    'xcrun',
    [
      'swiftc',
      '-parse-as-library',
      '-I',
      path.join(wordCount, 'native/include'),
      ...sources,
      path.join(library, 'libpressay_word_count_core.a'),
      '-lc++',
      '-o',
      executable,
    ],
    {
      stdio: 'inherit',
      timeout: 30_000,
    },
  );
  if (compile.error) throw compile.error;
  if (compile.status !== 0) process.exit(compile.status ?? 1);
  const run = spawnSync(executable, [], {
    stdio: 'inherit',
    timeout: 10_000,
    env: {
      ...process.env,
      PRESSAY_WORD_COUNT_FIXTURES: wordCountFixtures,
      PRESSAY_NOTIFICATION_FIXTURES: path.resolve(
        mobileRoot,
        '../../packages/notifications/fixtures/scenarios.json',
      ),
      PRESSAY_DEFAULT_KEYBOARD_FIXTURES: defaultKeyboardFixtures,
    },
  });
  if (run.error) throw run.error;
  process.exit(run.status ?? 1);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
