/**
 * HarmonyOS IME controller (counterpart of Android `PressayKeyboardService`). It only talks to the system:
 * writes to the host, persists the selection, orchestrates recording and delivery. All UI is drawn by the
 * keyboard RN surface from the `buildModel()` model (mobile-keyboard-runtime.md, "single surface" section).
 *
 * Ported: keyboard roster and switching, typing passthrough (fallback while the engine is not ready), return
 * semantics, initial capitalization, secure-input detection, tap-to-speak (dictation mode) and level meter,
 * final-text delivery with clipboard fallback, top read-once notices.
 * Not yet ported: pinyin engine, press-and-hold translation target picker, "Help me write", onboarding
 * tutorials, keyboard history and dictionary inspector, quota and version notices.
 */
import ConfigurationConstant from '@ohos.app.ability.ConfigurationConstant';
import display from '@ohos.display';
import hilog from '@ohos.hilog';
import i18n from '@ohos.i18n';
import inputMethodEngine from '@ohos.inputMethodEngine';
import pasteboard from '@ohos.pasteboard';
import vibrator from '@ohos.vibrator';
import bundleManager from '@ohos.bundle.bundleManager';
import type { InputMethodExtensionContext } from '@kit.IMEKit';
import { PressayStore } from '../pressay/PressayStore';
import { ImeVoiceSession, VoicePhase } from './ImeVoiceSession';
import { KeyboardActions, LEVEL_EVENT, MODEL_EVENT, keyboardBridge } from './KeyboardBridge';
import type { KeyboardRuntime } from './rnohContext';

/** HarmonyOS reports itself as the Android direct-APK group for now (version-policy.md; a HarmonyOS group
 * awaits a human decision). */
const CLIENT_KIND = 'pressay-android-direct';
/** Total keyboard height matches Android (android.md): 320 portrait, 300 landscape; all other geometry lives in
 * the RN surface. */
const KEYBOARD_HEIGHT_PORTRAIT_VP = 320;
const KEYBOARD_HEIGHT_LANDSCAPE_VP = 300;
const VOICE = 'voice';
const LEGACY_VOICE_IDS = ['voice-direct', 'voice-composer'];
const LAYOUT_QWERTY = 'qwerty';
const LAYOUT_PINYIN = 'pinyin-qwerty';
const IME_SCHEMA = 'zh_hans_pinyin';
const FALLBACK_TYPING_ID = 'ime:en-US:qwerty';
/** Typing keyboard ids implemented in the catalog (catalog.md); same table as Android `KNOWN_TYPING_IDS`. */
const KNOWN_TYPING_IDS = new Set<string>([
  'ime:en-US:qwerty',
  'ime:zh-CN:pinyin-qwerty',
  'ime:nl-NL:qwerty',
  'ime:es-ES:qwerty',
  'ime:es-MX:qwerty',
  'ime:id-ID:qwerty',
  'ime:pt-PT:qwerty',
  'ime:pt-BR:qwerty',
  'ime:fr-FR:azerty',
  'ime:fr-CA:qwerty',
  'ime:ru-RU:jcuken',
  'ime:de-DE:qwertz',
  'ime:hr:qwerty',
  'ime:hu:qwerty',
  'ime:et:qwerty',
  'ime:fi:qwerty',
  'ime:it:qwerty',
  'ime:lv-LV:qwerty',
  'ime:lt-LT:qwerty',
  'ime:ms-MY:qwerty',
  'ime:nb-NO:qwerty',
  'ime:pl-PL:qwerty',
  'ime:bg:standard',
  'ime:ca:qwerty',
  'ime:da:qwerty',
  'ime:ro-RO:qwerty',
  'ime:sk-SK:qwerty',
  'ime:sl-SI:qwerty',
  'ime:sr-RS:qwerty',
  'ime:sv-SE:qwerty',
  'ime:sw-KE:qwerty',
  'ime:tr-TR:qwerty',
  'ime:uk-UA:jcuken',
]);
const NOTICE_VISIBLE_MS = 5000;
const SUCCESS_VISIBLE_MS = 1200;
/** Level publish throttle, same value as Android (surface-runtime.md). */
const LEVEL_THROTTLE_MS = 50;

/** Capsule and notice copy: same sentences as Android strings.xml (values / zh-rCN / zh-rTW). */
const TEXT: Record<string, Record<string, string>> = {
  capsuleIdle: { 'en-US': 'Tap to speak', 'zh-CN': '点击说话', 'zh-TW': '點擊開始說話' },
  connecting: { 'en-US': 'Preparing to record…', 'zh-CN': '准备录音…', 'zh-TW': '準備錄音中…' },
  tapToFinish: {
    'en-US': 'Tap again to finish',
    'zh-CN': '再次点击以完成',
    'zh-TW': '再次點擊以完成',
  },
  refining: { 'en-US': 'Refining…', 'zh-CN': '正在整理…', 'zh-TW': '正在整理…' },
  copied: {
    'en-US': 'Not inserted · Copied',
    'zh-CN': '未写入，已复制',
    'zh-TW': '未寫入，已複製',
  },
  copyFailed: {
    'en-US': 'Not inserted · Copy failed',
    'zh-CN': '未写入，也没能复制',
    'zh-TW': '未寫入，也沒能複製',
  },
  unsupported: {
    'en-US': 'Not available on HarmonyOS yet',
    'zh-CN': '鸿蒙版暂未支持',
    'zh-TW': '鴻蒙版暫未支援',
  },
};

interface Notice {
  id: number;
  text: string;
  tone: 'info' | 'warning' | 'error';
}

interface TypingEntry {
  id: string;
  layout: string;
  locale: string;
}

export class ImeController implements KeyboardActions {
  readonly storage = new LocalStorage();
  private readonly ability = inputMethodEngine.getInputMethodAbility();
  private panel: inputMethodEngine.Panel | null = null;
  private client: inputMethodEngine.InputClient | null = null;
  private keyboard: inputMethodEngine.KeyboardController | null = null;
  private session: ImeVoiceSession | null = null;
  private readonly clientHeader: string;

  // Host session
  private hostGeneration = 0;
  private keyboardVisible = false;
  private secureInput = false;
  private enterKeyType: number = inputMethodEngine.ENTER_KEY_TYPE_UNSPECIFIED;
  private inputPattern: number = inputMethodEngine.PATTERN_TEXT;

  // Keyboard roster (the main app writes device.json, read-only here; the selection goes to our own
  // keyboard.json)
  private enabledKeyboardIds: string[] = [VOICE];
  private typingKeyboards: TypingEntry[] = [];
  private selectedKeyboardId: string | null = null;
  private lastTypingKeyboardId: string | null = null;
  private voiceKeyHintSeen = false;

  // Dictation
  private voicePhase: VoicePhase = 'idle';
  private starting = false;
  private succeededShowing = false;
  private succeededTimer: number | null = null;
  private lastLevelAt = 0;

  // Notices
  private notice: Notice | null = null;
  private noticeSeq = 0;
  private noticeTimer: number | null = null;

  private surfaceReady_ = false;

  constructor(
    private readonly context: InputMethodExtensionContext,
    private readonly store: PressayStore,
    private readonly rn: KeyboardRuntime | null = null,
  ) {
    hilog.info(
      0x5052,
      'PressayIme',
      'store root=%{public}s auth=%{public}s',
      store.root,
      String(store.authSnapshot().ownerId !== null),
    );
    const version = bundleManager.getBundleInfoForSelfSync(
      bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT,
    ).versionName;
    this.clientHeader = `${CLIENT_KIND}/${version}`;
    if (rn) {
      const core = rn.getRNOHCoreContext();
      this.storage.setOrCreate('RNOHCoreContext', core);
      // RNApp / RNSurface read the global AppStorage via @StorageLink; putting it only in LocalStorage makes
      // RNApp.init get undefined, throw, and leave the panel blank.
      AppStorage.setOrCreate('RNOHCoreContext', core);
    }
    keyboardBridge.actions = this;
    this.reloadKeyboardRoster();
    this.storage.setOrCreate('keyboard.initialModel', JSON.stringify(this.buildModel()));
  }

  /** inputStart / inputStop are subscribed by PressayInputMethod synchronously in onCreate (the system fires the
   * first inputStart right after binding, before the async data group lookup finishes) and forwarded here. */
  async create(): Promise<void> {
    this.ability.on('keyboardShow', () => {
      this.keyboardVisible = true;
      void this.panel?.show();
      this.publishModel();
    });
    this.ability.on('keyboardHide', () => {
      this.keyboardVisible = false;
      this.session?.cancel();
    });
    const panel = await this.ability.createPanel(this.context, {
      type: inputMethodEngine.PanelType.SOFT_KEYBOARD,
      flag: inputMethodEngine.PanelFlag.FLG_FIXED,
    });
    this.panel = panel;
    const screen = display.getDefaultDisplaySync();
    const height = Math.round(this.keyboardHeightVp() * screen.densityPixels);
    await panel.resize(screen.width, height);
    this.rn?.onWindowSizeChange({ width: screen.width, height });
    await panel.setUiContent('ime/KeyboardSurface', this.storage);
  }

  destroy(): void {
    this.session?.cancel();
    if (keyboardBridge.actions === this) keyboardBridge.actions = null;
    this.ability.off('keyboardShow');
    this.ability.off('keyboardHide');
    if (this.panel) void this.ability.destroyPanel(this.panel);
    this.panel = null;
  }

  // MARK: Host session

  onInputStart(
    keyboard: inputMethodEngine.KeyboardController,
    client: inputMethodEngine.InputClient,
  ): void {
    this.keyboard = keyboard;
    this.client = client;
    this.hostGeneration += 1;
    this.keyboardVisible = true;
    this.clearNotice();
    try {
      const attribute = client.getEditorAttributeSync();
      this.enterKeyType = attribute.enterKeyType;
      this.inputPattern = attribute.inputPattern;
    } catch {
      this.enterKeyType = inputMethodEngine.ENTER_KEY_TYPE_UNSPECIFIED;
      this.inputPattern = inputMethodEngine.PATTERN_TEXT;
    }
    this.secureInput =
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD ||
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD_NUMBER ||
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD_SCREEN_LOCK;
    // Secure-input context (security.md): an in-flight run is sealed locally, with no requests and nothing
    // inserted into the host.
    if (this.secureInput) this.session?.cancel();
    // Re-read the main app's files on every appearance; the new generation is sent to the surface together with
    // the initial capitalization, and the surface drops stale composition based on the generation.
    this.reloadKeyboardRoster();
    this.publishModel();
  }

  readonly handleInputStop = (): void => {
    this.session?.cancel();
    this.client = null;
    this.keyboard = null;
  };

  // MARK: Keyboard roster (manage.md, switching.md)

  private reloadKeyboardRoster(): void {
    let device: Record<string, unknown> = {};
    try {
      device = JSON.parse(this.store.readText(this.store.deviceFile) ?? '{}') as Record<
        string,
        unknown
      >;
    } catch {
      device = {};
    }
    const list = Array.isArray(device.keyboards)
      ? (device.keyboards as Record<string, unknown>[])
      : [];
    const ids: string[] = [];
    const typing: TypingEntry[] = [];
    for (const item of list) {
      if (item === null || typeof item !== 'object') continue;
      const raw = String(item.id ?? '');
      let id: string | null = null;
      if (item.type === 'voice' && (raw === VOICE || LEGACY_VOICE_IDS.includes(raw))) id = VOICE;
      if (item.type === 'ime' && KNOWN_TYPING_IDS.has(raw)) {
        id = raw;
        typing.push({
          id: raw,
          layout: String(item.layout ?? ''),
          locale: String(item.locale ?? ''),
        });
      }
      if (id !== null && !ids.includes(id)) ids.push(id);
    }
    this.enabledKeyboardIds = ids.length > 0 ? ids : [VOICE];
    this.typingKeyboards = typing.filter((entry) => this.enabledKeyboardIds.includes(entry.id));
    const keyboardFile = this.readKeyboardFile();
    this.voiceKeyHintSeen = keyboardFile.voiceKeyHintSeen === true;
    const stored =
      typeof keyboardFile.selectedKeyboardId === 'string' && keyboardFile.selectedKeyboardId
        ? keyboardFile.selectedKeyboardId
        : null;
    const migrated = stored !== null && LEGACY_VOICE_IDS.includes(stored) ? VOICE : stored;
    this.selectedKeyboardId = migrated;
    if (migrated !== null && migrated !== VOICE) this.lastTypingKeyboardId = migrated;
  }

  private activeKeyboardId(): string {
    const selected = this.selectedKeyboardId;
    return selected !== null && this.enabledKeyboardIds.includes(selected)
      ? selected
      : (this.enabledKeyboardIds[0] ?? VOICE);
  }

  /** The voice pane is unavailable in a secure-input context: fall back to the typing pane without rewriting
   * the persisted selection. */
  private activeVoicePaneId(): string | null {
    if (this.secureInput) return null;
    const active = this.activeKeyboardId();
    return active === VOICE ? active : null;
  }

  private selectedTypingKeyboard(): TypingEntry | null {
    const active = this.activeKeyboardId();
    const preferred = active === VOICE ? this.lastTypingKeyboardId : active;
    return (
      this.typingKeyboards.find((entry) => entry.id === preferred) ??
      this.typingKeyboards[0] ??
      null
    );
  }

  private readKeyboardFile(): Record<string, unknown> {
    try {
      const value: unknown = JSON.parse(this.store.readText(this.store.keyboardFile) ?? '{}');
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  private writeKeyboardFile(patch: Record<string, unknown>): void {
    const next: Record<string, unknown> = this.readKeyboardFile();
    Object.keys(patch).forEach((key) => {
      next[key] = patch[key];
    });
    this.store.writeAtomic(this.store.keyboardFile, JSON.stringify(next));
  }

  // MARK: Model (src/keyboard/model.ts `KeyboardModel`; fields match Android `buildModel` in name and meaning)

  private keyboardHeightVp(): number {
    const screen = display.getDefaultDisplaySync();
    return screen.width > screen.height
      ? KEYBOARD_HEIGHT_LANDSCAPE_VP
      : KEYBOARD_HEIGHT_PORTRAIT_VP;
  }

  private locale(): string {
    return this.store.displayLocale(i18n.System.getSystemLocale());
  }

  private tr(key: string): string {
    const table = TEXT[key];
    return table[this.locale()] ?? table['en-US'];
  }

  private typingGlyph(entry: TypingEntry | undefined): string {
    if (!entry) return 'EN';
    if (entry.layout.startsWith('pinyin')) return '拼';
    return entry.locale.substring(0, 2).toUpperCase();
  }

  /** `return` has only eight possible values (keys.md); reads the editor attributes, never the host's text. */
  private returnKeyType(): string {
    switch (this.enterKeyType) {
      case inputMethodEngine.ENTER_KEY_TYPE_GO:
        return 'go';
      case inputMethodEngine.ENTER_KEY_TYPE_NEXT:
        return 'next';
      case inputMethodEngine.ENTER_KEY_TYPE_SEARCH:
        return 'search';
      case inputMethodEngine.ENTER_KEY_TYPE_SEND:
        return 'send';
      case inputMethodEngine.ENTER_KEY_TYPE_DONE:
        return 'done';
      default:
        return 'return';
    }
  }

  /** Initial capitalization (keys.md): capitalize the first letter in plain text fields; email, URL, number,
   * password and similar fields always start lowercase. */
  private autoShift(layout: string): string {
    if (layout !== LAYOUT_QWERTY) return 'off';
    return this.inputPattern === inputMethodEngine.PATTERN_TEXT ? 'shifted' : 'off';
  }

  private darkChrome(): boolean {
    return this.context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  }

  private translationLanguages(): string[] {
    if (this.secureInput) return [];
    const saved = this.store.preferences(this.store.authSnapshot().ownerId).translationLanguages;
    if (!Array.isArray(saved)) return [];
    return (saved as unknown[])
      .filter((code): code is string => typeof code === 'string' && code.length > 0)
      .slice(0, 3);
  }

  private runActive(): boolean {
    return this.starting || this.voicePhase !== 'idle';
  }

  /** Capsule presentation (voice-keyboard.md, six states): the state machine and copy decisions live in native
   * code; the model only carries "what to draw". */
  private voicePresentation(): Record<string, unknown> {
    let state = 'idle';
    let text = this.tr('capsuleIdle');
    let showMic = false;
    if (this.voicePhase === 'refining') {
      state = 'refining';
      text = this.tr('refining');
    } else if (this.voicePhase === 'listening') {
      // Stop discipline is always "tap again to stop" (phases.md).
      state = 'listening';
      text = this.tr('tapToFinish');
    } else if (this.starting) {
      state = 'connecting';
      text = this.tr('connecting');
    } else if (this.succeededShowing) {
      state = 'success';
      showMic = true;
    } else {
      showMic = true;
    }
    return {
      state,
      text,
      contentTone: 'onOverlay',
      showMic,
      micFilled: true,
      waving: this.voicePhase === 'listening' || this.starting,
      runActive: this.runActive() && !this.secureInput && this.activeVoicePaneId() !== null,
    };
  }

  private buildModel(): Record<string, unknown> {
    const typing = this.selectedTypingKeyboard();
    const layout = typing?.layout.startsWith('pinyin') ? LAYOUT_PINYIN : LAYOUT_QWERTY;
    const current = this.notice;
    return {
      platform: 'android',
      height: this.keyboardHeightVp(),
      appearance: this.darkChrome() ? 'dark' : 'light',
      locale: this.locale(),
      hostGeneration: this.hostGeneration,
      keyboards: this.enabledKeyboardIds.map((id) => ({
        id,
        kind: id === VOICE ? 'voice' : 'ime',
        glyph:
          id === VOICE
            ? ''
            : this.typingGlyph(this.typingKeyboards.find((entry) => entry.id === id)),
      })),
      selectedId: this.activeKeyboardId(),
      face: this.activeVoicePaneId() !== null ? 'voice' : 'typing',
      typing: {
        id: typing?.id ?? FALLBACK_TYPING_ID,
        layout,
        schema: layout === LAYOUT_PINYIN ? IME_SCHEMA : null,
      },
      secureInput: this.secureInput,
      // Like Android, switching goes through the system entry point; the keyboard draws no globe key
      // (switching.md).
      needsGlobe: false,
      returnKey: this.returnKeyType(),
      autoShift: this.autoShift(layout),
      coach: null,
      switchTutorial: false,
      voiceHintPending: !this.secureInput && !this.voiceKeyHintSeen,
      voice: this.voicePresentation(),
      translationLanguages: this.translationLanguages(),
      notice:
        current === null
          ? null
          : {
              id: current.id,
              text: current.text,
              action: null,
              dismissLabel: null,
              tone: current.tone,
              icon: current.tone === 'info' ? 'none' : 'alert',
            },
    };
  }

  private publishModel(): void {
    const json = JSON.stringify(this.buildModel());
    this.storage.set('keyboard.initialModel', json);
    if (this.surfaceReady_) keyboardBridge.emit(MODEL_EVENT, { json });
  }

  // MARK: Notices (feedback.md: dismissed after 5 seconds, and only within the host session that showed it)

  private showNotice(text: string, tone: 'info' | 'warning' | 'error' = 'error'): void {
    this.noticeSeq += 1;
    this.notice = { id: this.noticeSeq, text, tone };
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    const id = this.noticeSeq;
    this.noticeTimer = setTimeout(() => {
      if (this.notice?.id === id) this.clearNotice();
    }, NOTICE_VISIBLE_MS);
    this.publishModel();
  }

  private clearNotice(): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    if (this.notice === null) return;
    this.notice = null;
    this.publishModel();
  }

  // MARK: Actions (KeyboardActions)

  surfaceReady(): void {
    this.surfaceReady_ = true;
    this.publishModel();
  }

  insertText(text: string): void {
    void this.client?.insertText(text);
  }

  /** Writes the composition inline into the host (candidates.md). Never called before the engine is wired up;
   * when the host does not support preview text, only the final commit is written. */
  setComposition(text: string): void {
    const client = this.client;
    if (!client) return;
    try {
      // Empty means "remove the composition" (iOS setMarkedText("") / Android setComposingText("")): the
      // composer then inserts the committed text. finishTextPreview alone would keep the preview as real
      // text ("ni hao你好"), so blank the preview first. Sync calls keep the order relative to insertText.
      client.setPreviewTextSync(text, { start: -1, end: -1 });
      if (!text) client.finishTextPreviewSync();
    } catch {
      // Host does not support preview text: composition stays in the surface's candidate bar and is committed
      // as a whole on confirmation.
    }
  }

  /** Backspace: InputClient.deleteForward deletes the character before the cursor. */
  deleteBackward(): void {
    void this.client?.deleteForward(1);
  }

  performReturn(): void {
    const client = this.client;
    if (!client) return;
    if (
      this.enterKeyType === inputMethodEngine.ENTER_KEY_TYPE_UNSPECIFIED ||
      this.enterKeyType === inputMethodEngine.ENTER_KEY_TYPE_NEWLINE
    ) {
      void client.insertText('\n');
    } else {
      void client.sendKeyFunction(this.enterKeyType);
    }
  }

  /** Switching only changes the pane, layout and engine (switching.md); an in-flight run is unaffected. */
  selectKeyboard(id: string): void {
    if (!this.enabledKeyboardIds.includes(id)) return;
    this.selectedKeyboardId = id;
    if (id !== VOICE) this.lastTypingKeyboardId = id;
    this.writeKeyboardFile({ selectedKeyboardId: id });
    this.publishModel();
  }

  /** Add entry on the switcher bar when the list has no typing pane: opens the main app's keyboards page
   * (manage.md). */
  openKeyboardSettings(): void {
    const want = {
      bundleName: this.context.applicationInfo.name,
      abilityName: 'EntryAbility',
      uri: 'pressay://keyboards',
    };
    try {
      this.context
        .startAbility(want)
        .catch(() => this.showNotice(this.tr('unsupported'), 'warning'));
    } catch {
      this.showNotice(this.tr('unsupported'), 'warning');
    }
  }

  /** Capsule press (gestures.md, single meaning): while a run is active, a tap means only one thing: stop. */
  voicePressIn(_timestampMs: number): void {}

  voicePressOut(_timestampMs: number, cancelled: boolean): void {
    if (cancelled) return;
    this.markVoiceKeyHintSeen();
    if (this.voicePhase === 'listening') {
      void this.session?.stop();
      return;
    }
    if (this.voicePhase === 'refining' || this.starting || this.session?.running) return;
    this.startDictation();
  }

  /** Translation target picking is not ported yet: the surface never enters the picker state, so this only
   * guards against unexpected calls. */
  voiceTranslate(_timestampMs: number, _language: string): void {
    this.showNotice(this.tr('unsupported'), 'warning');
  }

  commandPressIn(_timestampMs: number): void {}

  commandPressOut(_timestampMs: number, cancelled: boolean): void {
    if (!cancelled) this.showNotice(this.tr('unsupported'), 'warning');
  }

  /** Top bar ×: explicit abort (abort.md). */
  abortRun(): void {
    this.haptic();
    this.session?.cancel();
    this.starting = false;
    this.publishModel();
  }

  dismissVersionNotice(_id: number): void {}

  noticeAction(id: number): void {
    if (this.notice?.id === id) this.clearNotice();
  }

  haptic(): void {
    try {
      void vibrator
        .startVibration({ type: 'time', duration: 8 }, { id: 0, usage: 'touch' })
        .catch(() => {});
    } catch {
      // Device does not support it or the user turned off haptics: stay silent.
    }
  }

  log(message: string): void {
    hilog.warn(0x5052, 'PressayKeyboardSurface', '%{public}s', message);
  }

  private markVoiceKeyHintSeen(): void {
    if (this.voiceKeyHintSeen) return;
    this.voiceKeyHintSeen = true;
    this.writeKeyboardFile({ voiceKeyHintSeen: true });
  }

  // MARK: Dictation

  private startDictation(): void {
    if (this.secureInput) return;
    this.clearNotice();
    this.starting = true;
    this.succeededShowing = false;
    this.publishModel();
    const session = new ImeVoiceSession(
      this.store,
      this.clientHeader,
      i18n.System.getSystemLocale(),
      {
        onPhase: (phase) => {
          this.voicePhase = phase;
          if (phase !== 'idle') this.starting = false;
          if (phase === 'idle') this.starting = false;
          this.publishModel();
        },
        onLive: () => {},
        onLevel: (level) => {
          const now = Date.now();
          if (now - this.lastLevelAt < LEVEL_THROTTLE_MS) return;
          this.lastLevelAt = now;
          keyboardBridge.emit(LEVEL_EVENT, { level: Math.max(0, Math.min(1, level)) });
        },
        onDone: (text) => this.deliver(text),
        onFailed: (message) => {
          this.starting = false;
          this.showNotice(message, 'error');
        },
      },
    );
    this.session = session;
    void session.start();
  }

  /** Writes the final text into the current input field; if the editor is gone, copies it to the clipboard and
   * shows a notice (the "result delivery" fallback in the constitution). */
  private deliver(text: string): void {
    const client = this.client;
    const fallback = (): void => {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      pasteboard
        .getSystemPasteboard()
        .setData(data)
        .then(
          () => this.showNotice(this.tr('copied'), 'info'),
          () => this.showNotice(this.tr('copyFailed'), 'warning'),
        );
    };
    const succeed = (): void => {
      this.succeededShowing = true;
      if (this.succeededTimer !== null) clearTimeout(this.succeededTimer);
      this.succeededTimer = setTimeout(() => {
        this.succeededShowing = false;
        this.publishModel();
      }, SUCCESS_VISIBLE_MS);
      this.publishModel();
    };
    if (!client) {
      fallback();
      return;
    }
    client.insertText(text).then((ok) => {
      if (ok) succeed();
      else fallback();
    }, fallback);
  }
}
