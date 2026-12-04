/**
 * HarmonyOS IME controller (counterpart of Android `PressayKeyboardService`). It only talks to the system:
 * writes to the host, persists the selection, orchestrates recording and delivery. All UI is drawn by the
 * keyboard RN surface from the `buildModel()` model (mobile-keyboard-runtime.md, "single surface" section).
 *
 * Ported: keyboard roster and switching, typing and the pinyin engine, return semantics, initial
 * capitalization, secure-input detection, tap-to-speak (dictation) and level meter, press-and-hold translation
 * target picker, "Help me write" (command mode), final-text delivery with clipboard fallback, top read-once
 * notices, keyboard history (`history.keyboard.jsonl`, merged by the main app).
 * Not yet ported: pre-recording before the press is confirmed, remembering the last translation target,
 * onboarding tutorials, dictionary inspector, quota and version notices.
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
import { canWriteBack, RewriteError, rewriteSelection } from './ImeRewriteClient';
import { ImeVoiceSession, RunMode, RunResult, VoicePhase } from './ImeVoiceSession';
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
  noHold: {
    'en-US': 'No need to hold — tap once to start dictating',
    'zh-CN': '无需长按，点按一下即可开始录音',
    'zh-TW': '無需長按，點按一下即可開始錄音',
  },
  addTranslationLanguages: {
    'en-US': 'Add translation languages in Pressay first',
    'zh-CN': '先在 Pressay 里添加翻译语言',
    'zh-TW': '先在 Pressay 裡加入翻譯語言',
  },
  commandListening: {
    'en-US': 'Say what you want · tap again to finish',
    'zh-CN': '说出要求 · 再次点击以完成',
    'zh-TW': '說出要求 · 再次點擊以完成',
  },
  // `{language}` is filled in by the surface with the same native language name as the picker pills.
  translationListening: {
    'en-US': 'Translating to {language} · tap again to finish',
    'zh-CN': '译为 {language} · 再次点击以完成',
    'zh-TW': '譯為 {language} · 再次點擊以完成',
  },
  selectionUnreadable: {
    'en-US': "This app won't share the selected text",
    'zh-CN': '这个应用不允许读取选中的文字',
    'zh-TW': '這個應用程式不允許讀取選取的文字',
  },
  keptOriginal: {
    'en-US': 'Operation failed · original text kept',
    'zh-CN': '操作失败，已保留原文',
    'zh-TW': '操作失敗，已保留原文',
  },
};

/** Hold on the capsule or "Help me write" past this to show the hint or the translation picker (Android
 * `HOLD_HINT_MS`). */
const HOLD_HINT_MS = 700;

interface Notice {
  id: number;
  text: string;
  tone: 'info' | 'warning' | 'error';
}

/** How the run's text ended up (contract history `status`). */
type HistoryStatus = 'inserted' | 'copied' | 'failed';

interface HistoryRow {
  runId: string;
  status: HistoryStatus;
  text: string;
  appName: string | null;
  mode: RunMode;
  wordCount: number;
  detectedLanguage: string | null;
  durationMs: number;
  transcript: string;
  /** Command only: the selection frozen at the press and the spoken instruction. */
  original?: string;
  instruction?: string;
}

interface TypingEntry {
  id: string;
  layout: string;
  locale: string;
}

export class ImeController implements KeyboardActions {
  readonly storage = new LocalStorage();
  private readonly ability = inputMethodEngine.getInputMethodAbility();
  private readonly delegate = inputMethodEngine.getKeyboardDelegate();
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
  /** Bundle of the app being typed into (history `appName`); null when the system does not say. */
  private hostBundle: string | null = null;
  /** Account and retention the keyboard history last had the retention applied for, in this process. */
  private compactedOwner: string | null = null;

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
  /** Mode of the current (or last) run, frozen at the press. */
  private runMode: RunMode = 'dictation';
  private translationLanguage: string | null = null;
  /** Press in progress on the capsule or on "Help me write", before any run starts. */
  private pressing: 'capsule' | 'command' | null = null;
  private holdTimer: number | null = null;
  /** Capsule held past the threshold with translation targets: the surface shows the language picker. */
  private choosing = false;
  /** Held past the threshold without anything to pick: a one-line hint, then back to idle on release. */
  private hintText: string | null = null;
  /** Selection frozen when "Help me write" was pressed ('' when nothing was selected). */
  private frozenSelection = '';
  /** Command run done listening, waiting for /api/v1/commands. */
  private rewriting = false;
  /** Host selection as the system last reported it (selectionChange); -1 while unknown. */
  private selectionBegin = -1;
  private selectionEnd = -1;
  private succeededShowing = false;
  private succeededTimer: number | null = null;
  private lastLevelAt = 0;

  // Notices
  private notice: Notice | null = null;
  private noticeSeq = 0;
  private noticeTimer: number | null = null;

  private surfaceReady_ = false;
  /** System light / dark mode, kept current by watchColorMode(). */
  private colorMode: number = ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
  private environmentCallbackId: number | null = null;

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
    this.colorMode = context.config.colorMode ?? ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
    this.watchColorMode();
    this.reloadKeyboardRoster();
    this.storage.setOrCreate('keyboard.initialModel', JSON.stringify(this.buildModel()));
  }

  /** inputStart / inputStop are subscribed by PressayInputMethod synchronously in onCreate (the system fires the
   * first inputStart right after binding, before the async data group lookup finishes) and forwarded here. */
  async create(): Promise<void> {
    this.delegate.on('selectionChange', this.handleSelectionChange);
    this.ability.on('keyboardShow', () => {
      this.keyboardVisible = true;
      void this.panel?.show();
      this.publishModel();
    });
    this.ability.on('keyboardHide', () => {
      this.keyboardVisible = false;
      this.session?.cancel();
      this.detachRewrite(false);
      // A press never reaches its release once the panel is gone: drop the picker / hint state with it.
      this.resetPress();
    });
    const panel = await this.ability.createPanel(this.context, {
      type: inputMethodEngine.PanelType.SOFT_KEYBOARD,
      flag: inputMethodEngine.PanelFlag.FLG_FIXED,
    });
    if (this.destroyed) {
      // destroy() ran while the panel was being created: nothing would ever release this one.
      void this.ability.destroyPanel(panel);
      return;
    }
    this.panel = panel;
    const screen = display.getDefaultDisplaySync();
    const height = Math.round(this.keyboardHeightVp() * screen.densityPixels);
    await panel.resize(screen.width, height);
    this.rn?.onWindowSizeChange({ width: screen.width, height });
    await panel.setUiContent('ime/KeyboardSurface', this.storage);
  }

  private destroyed = false;

  destroy(): void {
    this.destroyed = true;
    if (this.environmentCallbackId !== null) {
      try {
        this.context.getApplicationContext().off('environment', this.environmentCallbackId);
      } catch {
        /* already gone with the process */
      }
      this.environmentCallbackId = null;
    }
    this.session?.cancel();
    this.detachRewrite(true);
    if (keyboardBridge.actions === this) keyboardBridge.actions = null;
    this.delegate.off('selectionChange', this.handleSelectionChange);
    this.clearHold();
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
    this.selectionBegin = -1;
    this.selectionEnd = -1;
    this.hostGeneration += 1;
    this.keyboardVisible = true;
    this.clearNotice();
    try {
      const attribute = client.getEditorAttributeSync();
      this.enterKeyType = attribute.enterKeyType;
      this.inputPattern = attribute.inputPattern;
      this.hostBundle = attribute.bundleName ? attribute.bundleName : null;
    } catch {
      this.enterKeyType = inputMethodEngine.ENTER_KEY_TYPE_UNSPECIFIED;
      this.inputPattern = inputMethodEngine.PATTERN_TEXT;
      this.hostBundle = null;
    }
    this.compactHistoryOnce();
    this.secureInput =
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD ||
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD_NUMBER ||
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD_SCREEN_LOCK ||
      this.inputPattern === inputMethodEngine.PATTERN_NEW_PASSWORD;
    // Secure-input context (security.md): an in-flight run is sealed locally, with no requests and nothing
    // inserted into the host.
    if (this.secureInput) {
      this.session?.cancel();
      this.detachRewrite(true);
    }
    // Re-read the main app's files on every appearance; the new generation is sent to the surface together with
    // the initial capitalization, and the surface drops stale composition based on the generation.
    this.reloadKeyboardRoster();
    this.publishModel();
  }

  readonly handleInputStop = (): void => {
    this.session?.cancel();
    this.detachRewrite(false);
    this.resetPress();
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
   * password and similar fields always start lowercase. HarmonyOS has no "capitalize sentences" flag (Android
   * CAP_SENTENCES), and browser address / search boxes report plain text: their Search / Go return key is the
   * signal that the field takes queries and addresses, not sentences. */
  private autoShift(layout: string): string {
    if (layout !== LAYOUT_QWERTY) return 'off';
    if (
      this.enterKeyType === inputMethodEngine.ENTER_KEY_TYPE_SEARCH ||
      this.enterKeyType === inputMethodEngine.ENTER_KEY_TYPE_GO
    )
      return 'off';
    return this.inputPattern === inputMethodEngine.PATTERN_TEXT ? 'shifted' : 'off';
  }

  private darkChrome(): boolean {
    return this.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  }

  /**
   * The extension's `context.config` is a snapshot from when the input method process started: switching the
   * system to dark mode later left the keyboard light. Follow the system through the application's environment
   * callback instead.
   */
  private watchColorMode(): void {
    try {
      const application = this.context.getApplicationContext();
      this.environmentCallbackId = application.on('environment', {
        onConfigurationUpdated: (config) => {
          if (config.colorMode === undefined || config.colorMode === this.colorMode) return;
          this.colorMode = config.colorMode;
          this.publishModel();
        },
        onMemoryLevel: () => {},
      });
    } catch (error) {
      hilog.warn(0x5052, 'PressayIme', 'environment watch failed: %{public}s', String(error));
    }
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
    return this.starting || this.rewriting || this.voicePhase !== 'idle';
  }

  /** Capsule presentation (voice-keyboard.md, six states): the state machine and copy decisions live in native
   * code; the model only carries "what to draw". */
  private voicePresentation(): Record<string, unknown> {
    let state = 'idle';
    let text = this.tr('capsuleIdle');
    let showMic = false;
    let translationLanguage: string | null = null;
    if (this.voicePhase === 'refining' || this.rewriting) {
      // One line for every mode: a command's rewrite and a dictation's polish both read "refining".
      state = 'refining';
      text = this.tr('refining');
    } else if (this.voicePhase === 'listening') {
      // Stop discipline is always "tap again to stop" (phases.md); the line names the mode.
      state = 'listening';
      if (this.runMode === 'command') {
        text = this.tr('commandListening');
      } else if (this.runMode === 'translation') {
        text = this.tr('translationListening');
        translationLanguage = this.translationLanguage;
      } else {
        text = this.tr('tapToFinish');
      }
    } else if (this.starting) {
      state = 'connecting';
      text = this.tr('connecting');
    } else if (this.choosing) {
      // No run yet: no waveform and no abort ×; the surface draws the picker from `translationLanguages`.
      state = 'choosing';
      showMic = true;
    } else if (this.hintText !== null) {
      state = 'hinting';
      text = this.hintText;
      showMic = true;
    } else if (this.pressing !== null) {
      state = 'arming';
      showMic = true;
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
      translationLanguage,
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
      numericField:
        this.inputPattern === inputMethodEngine.PATTERN_NUMBER ||
        this.inputPattern === inputMethodEngine.PATTERN_PHONE ||
        this.inputPattern === inputMethodEngine.PATTERN_NUMBER_DECIMAL ||
        this.inputPattern === inputMethodEngine.PATTERN_PASSWORD_NUMBER ||
        this.inputPattern === inputMethodEngine.PATTERN_ONE_TIME_CODE,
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
    } catch {
      // Host does not support preview text: composition stays in the surface's candidate bar and is committed
      // as a whole on confirmation.
    }
    if (text) return;
    try {
      // Separate from the blanking above: even if the host refuses an empty preview, end the preview session.
      client.finishTextPreviewSync();
    } catch {
      /* no preview session */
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

  /**
   * Capsule press (gestures.md, single meaning): while a run is active, a tap means only one thing: stop. From
   * idle, a tap dictates; holding past HOLD_HINT_MS opens the translation picker when the account has
   * translation targets, and otherwise hints how to add them (Android `showHoldHint`).
   */
  voicePressIn(_timestampMs: number): void {
    if (this.pressing === 'command' || this.runActive() || this.session?.running) return;
    this.pressing = 'capsule';
    this.startHold(() => {
      if (this.translationLanguages().length > 0) this.choosing = true;
      else this.hintText = this.tr('addTranslationLanguages');
    });
    this.publishModel();
  }

  voicePressOut(_timestampMs: number, cancelled: boolean): void {
    // "Help me write" still held: a second finger on the capsule changes nothing.
    if (this.pressing === 'command') return;
    const held = this.pressing === 'capsule' && (this.choosing || this.hintText !== null);
    const pressed = this.pressing === 'capsule';
    this.resetPress();
    if (cancelled || held) {
      // Released past the threshold outside a language (or cancelled): back to idle, nothing started.
      this.publishModel();
      return;
    }
    this.markVoiceKeyHintSeen();
    if (this.voicePhase === 'listening') {
      void this.session?.stop();
      return;
    }
    if (!pressed || this.voicePhase === 'refining' || this.starting || this.rewriting) {
      this.publishModel();
      return;
    }
    if (this.session?.running) return;
    this.startRun('dictation');
  }

  /**
   * Released on a language in the picker: it must be one of the account's translation targets, or the press
   * counts as cancelled (Android `voiceTranslate`). The run is locked like a dictation: tap again to stop.
   */
  voiceTranslate(_timestampMs: number, language: string): void {
    const choosing = this.pressing === 'capsule' && this.choosing;
    this.resetPress();
    if (!choosing || !this.translationLanguages().includes(language)) {
      this.publishModel();
      return;
    }
    this.markVoiceKeyHintSeen();
    this.startRun('translation', language);
  }

  /**
   * "Help me write" pressed: the selection is read once, right now, as the material (empty when nothing is
   * selected) and stays frozen for the run. Holding only hints that a tap is enough.
   */
  commandPressIn(_timestampMs: number): void {
    if (this.pressing !== null || this.runActive() || this.session?.running || this.secureInput) return;
    const selection = this.readSelection();
    if (selection === null && this.hasSelectionRange()) {
      // Text is selected but the editor will not hand it over (or take edits): an instruction without its
      // material, or a reply typed over the selection, would both be wrong. Say so instead of recording.
      this.showNotice(this.tr('selectionUnreadable'), 'warning');
      return;
    }
    this.pressing = 'command';
    this.frozenSelection = selection ?? '';
    this.startHold(() => {
      this.hintText = this.tr('noHold');
    });
    this.publishModel();
  }

  commandPressOut(_timestampMs: number, cancelled: boolean): void {
    if (this.pressing !== 'command') return;
    const held = this.hintText !== null;
    this.resetPress();
    if (cancelled || held) {
      this.frozenSelection = '';
      this.publishModel();
      return;
    }
    this.startRun('command');
  }

  private startHold(onHold: () => void): void {
    this.clearHold();
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      if (this.pressing === null) return;
      onHold();
      this.publishModel();
    }, HOLD_HINT_MS);
  }

  private clearHold(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  private resetPress(): void {
    this.clearHold();
    this.pressing = null;
    this.choosing = false;
    this.hintText = null;
  }

  // MARK: Host selection

  private readonly handleSelectionChange = (
    _oldBegin: number,
    _oldEnd: number,
    newBegin: number,
    newEnd: number,
  ): void => {
    // Our own collapse-and-restore while reading the selection must not overwrite the user's range.
    if (this.readingSelection) return;
    this.selectionBegin = newBegin;
    this.selectionEnd = newEnd;
  };

  private readingSelection = false;

  private hasSelectionRange(): boolean {
    return this.selectionBegin >= 0 && this.selectionEnd >= 0 && this.selectionBegin !== this.selectionEnd;
  }

  /**
   * Selected host text, or '' when nothing is selected; null when it cannot be read. HarmonyOS has no "selected
   * text" call, and with a selection getForward reads before the selection's start, not the selection itself.
   * So: collapse the cursor to the selection end, read the selection's length before it, then select the same
   * range again. Editors that refuse IME edits while their selection menu is up (Notes) refuse this too: null.
   */
  private readSelection(): string | null {
    const client = this.client;
    if (!client) return null;
    const anchor = this.selectionBegin;
    const focus = this.selectionEnd;
    const begin = Math.min(anchor, focus);
    const end = Math.max(anchor, focus);
    if (begin < 0 || end === begin) return '';
    this.readingSelection = true;
    let text: string | null = null;
    try {
      client.selectByRangeSync({ start: end, end });
    } catch {
      this.readingSelection = false;
      return null;
    }
    try {
      const read = client.getForwardSync(end - begin);
      text = read.length === end - begin ? read : null;
    } catch {
      text = null;
    }
    try {
      // Restore as start <= end: a backwards range may be refused.
      client.selectByRangeSync({ start: begin, end });
    } catch {
      // The host now has a collapsed cursor where the selection was. Reporting the text would let a "replace"
      // insert next to the original instead of over it.
      hilog.warn(0x5052, 'PressayIme', 'selection restore failed');
      text = null;
    } finally {
      this.readingSelection = false;
    }
    return text;
  }

  /** Top bar ×: explicit abort (abort.md). */
  abortRun(): void {
    this.haptic();
    this.session?.cancel();
    this.starting = false;
    // A rewrite in flight is dropped: the reply will find a newer generation and keep the host untouched.
    this.rewriteGeneration += 1;
    this.rewriting = false;
    this.frozenSelection = '';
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

  private startRun(mode: RunMode, language: string | null = null): void {
    if (this.secureInput) return;
    this.clearNotice();
    this.runMode = mode;
    this.translationLanguage = mode === 'translation' ? language : null;
    if (mode !== 'command') this.frozenSelection = '';
    this.starting = true;
    this.succeededShowing = false;
    this.publishModel();
    const ownerId = this.store.authSnapshot().ownerId;
    const appName = this.hostBundle;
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
        onDone: (result) => this.finishRun(mode, result, ownerId, appName),
        onFailed: (message) => {
          this.starting = false;
          this.frozenSelection = '';
          this.showNotice(message, 'error');
        },
      },
      mode,
      language,
    );
    this.session = session;
    void session.start();
  }

  private finishRun(mode: RunMode, result: RunResult, ownerId: string | null, appName: string | null): void {
    if (mode === 'command') {
      this.runCommand(result, ownerId, appName);
      return;
    }
    const record = (status: HistoryStatus): void =>
      this.recordHistory(ownerId, {
        runId: result.runId,
        status,
        text: result.text,
        appName,
        mode,
        wordCount: result.wordCount,
        detectedLanguage: result.detectedLanguage,
        durationMs: result.durationMs,
        transcript: result.transcript,
      });
    // A translation whose model failed hard comes back as the untranslated transcript: never type that into
    // the host as if it were the translation (Android `PressayTranslationTargets.writesHost`).
    if (mode === 'translation' && result.quality === 'raw_recovery') {
      this.copyFallback(result.text, record);
      return;
    }
    this.deliver(result.text, record);
  }

  /** Same pass-once guard as the Android IME: apply the account's retention to the keyboard log once per account. */
  private compactHistoryOnce(): void {
    const owner = this.store.authSnapshot().ownerId;
    if (!owner) return;
    // Again whenever the account or its retention changes (e.g. switched to "do not save").
    const key = `${owner}\n${String(this.store.preferences(owner).historyRetention)}`;
    if (key === this.compactedOwner) return;
    this.compactedOwner = key;
    try {
      this.store.compactKeyboardHistory(owner);
    } catch (error) {
      hilog.warn(0x5052, 'PressayIme', 'history compact failed: %{public}s', String(error));
    }
  }

  /**
   * One history row per finished run (Android `historyEntry`): the delivered text plus metadata. Nothing is
   * written without a run id or a word count from the server, or when the account changed since the run started
   * (the store re-checks the owner and the retention).
   */
  private recordHistory(ownerId: string | null, row: HistoryRow): void {
    if (!ownerId || !row.runId || row.wordCount < 0 || !row.text) return;
    const entry: Record<string, unknown> = {
      id: row.runId,
      recordingId: row.runId,
      asrComplete: true,
      status: row.status,
      text: row.text,
      appName: row.appName,
      detectedLanguage: row.detectedLanguage,
      durationMs: Math.round(row.durationMs),
      wordCount: row.wordCount,
      createdAt: new Date().toISOString(),
    };
    if (row.transcript && row.transcript.trim()) entry.transcript = row.transcript;
    // PressayCommandModePolicy.historyFields
    if (row.mode === 'dictation') entry.mode = 'dictation';
    else if (row.mode === 'translation') {
      entry.mode = 'dictation';
      entry.inputMode = 'translation';
    } else {
      entry.mode = 'command';
      if (row.original && row.instruction)
        entry.command = { original: row.original, instruction: row.instruction };
    }
    try {
      if (!this.store.appendKeyboardHistory(ownerId, entry))
        hilog.info(0x5052, 'PressayIme', 'history row not saved');
    } catch (error) {
      hilog.warn(0x5052, 'PressayIme', 'history append failed: %{public}s', String(error));
    }
  }

  /** Generation of the pending rewrite: an abort or a new run makes a late reply land nowhere. */
  private rewriteGeneration = 0;

  /**
   * Command run finished listening: the instruction is the stable transcript (else the server's tidy text);
   * the frozen selection and the instruction go to /api/v1/commands, and the reply is written back only if the
   * host still has the same selection (Android `executeCommandMode` / `writeBackCommandModeResult`).
   */
  private runCommand(result: RunResult, ownerId: string | null, appName: string | null): void {
    const selection = this.frozenSelection;
    this.frozenSelection = '';
    const instruction = (result.transcript.trim() || result.text.trim()).slice(0, 500);
    if (!instruction) {
      this.showNotice(this.tr('keptOriginal'), 'warning');
      return;
    }
    const generation = ++this.rewriteGeneration;
    // The field the instruction was spoken into: a reply that arrives after the user moved to another field
    // (or app) must not be typed there (Android `writeBackCommandModeResult` sameApp / keyboardVisible).
    const host = this.hostGeneration;
    this.rewriting = true;
    this.publishModel();
    rewriteSelection(this.store, this.clientHeader, ownerId, selection, instruction)
      .then((reply) => {
        if (generation !== this.rewriteGeneration) return;
        this.rewriting = false;
        // Account switched meanwhile: the reply belongs to the other account, drop it.
        if (this.store.authSnapshot().ownerId !== ownerId) {
          this.publishModel();
          return;
        }
        // The spoken instruction is the row's transcript; the word count comes from the reply (Android).
        const record = (status: HistoryStatus): void =>
          this.recordHistory(ownerId, {
            runId: result.runId,
            status,
            text: reply.text,
            appName,
            mode: 'command',
            wordCount: reply.wordCount,
            detectedLanguage: result.detectedLanguage,
            durationMs: result.durationMs,
            transcript: instruction,
            original: selection,
            instruction,
          });
        if (host !== this.hostGeneration || !this.keyboardVisible) {
          hilog.info(0x5052, 'PressayIme', 'rewrite reply: field changed, copied');
          this.copyFallback(reply.text, record);
          return;
        }
        const current = this.readSelection();
        // Some editors refuse reads while their selection menu is up. An unreadable but non-empty selection
        // must not count as "nothing selected": inserting would silently replace it.
        const unreadable = current === null && this.hasSelectionRange();
        if (!this.client || unreadable || !canWriteBack(reply.delivery, selection, current)) {
          // Selection moved or the editor is gone: keep the host as it is and hand the text over.
          this.copyFallback(reply.text, record);
          return;
        }
        // With the same selection still selected, inserting replaces it; with none, it lands at the cursor.
        this.deliver(reply.text, record);
      })
      .catch((error: Error) => {
        if (generation !== this.rewriteGeneration) return;
        this.rewriting = false;
        const message = error instanceof RewriteError && error.message ? error.message : this.tr('keptOriginal');
        this.showNotice(message, 'error');
      });
  }

  /**
   * The input session or the panel went away while a rewrite is in flight. The request keeps going so its reply
   * can still be copied (the `.then` sees the new host generation), but the keyboard must not stay "refining" in
   * the next field. `drop` (secure field, teardown) discards the reply altogether.
   */
  private detachRewrite(drop: boolean): void {
    if (drop) this.rewriteGeneration += 1;
    this.rewriting = false;
    this.frozenSelection = '';
  }

  /** `onStatus` learns how the text ended up (history row status). */
  private copyFallback(text: string, onStatus?: (status: HistoryStatus) => void): void {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard
      .getSystemPasteboard()
      .setData(data)
      .then(
        () => {
          this.showNotice(this.tr('copied'), 'info');
          onStatus?.('copied');
        },
        () => {
          this.showNotice(this.tr('copyFailed'), 'warning');
          onStatus?.('failed');
        },
      );
  }

  /** Writes the final text into the current input field; if the editor is gone, copies it to the clipboard and
   * shows a notice (the "result delivery" fallback in the constitution). */
  private deliver(text: string, onStatus?: (status: HistoryStatus) => void): void {
    const client = this.client;
    const fallback = (): void => this.copyFallback(text, onStatus);
    const succeed = (): void => {
      onStatus?.('inserted');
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
