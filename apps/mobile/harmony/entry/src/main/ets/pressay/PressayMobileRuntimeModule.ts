/**
 * HarmonyOS PressayMobileRuntime: the same JS bridge interface as Android `PressayMobileRuntimeModule.kt`
 * (PressayNativeModule in apps/mobile/src/native/mobile-runtime.ts).
 *
 * Native code only talks to the system: raw local file transfer, permissions, audio capture, clipboard, sharing,
 * PKCE secrets and system-browser sign-in. All business decisions stay in JS. Whether each method is sync or
 * async is declared in the methodMap of the C++ PressayMobileRuntime; keep both places in sync.
 */
import { TurboModule } from '@rnoh/react-native-openharmony/ts';
import type { TurboModuleContext } from '@rnoh/react-native-openharmony/ts';
import abilityAccessCtrl, { Permissions } from '@ohos.abilityAccessCtrl';
import audio from '@ohos.multimedia.audio';
import bundleManager from '@ohos.bundle.bundleManager';
import cryptoFramework from '@ohos.security.cryptoFramework';
import emitter from '@ohos.events.emitter';
import i18n from '@ohos.i18n';
import inputMethod from '@ohos.inputMethod';
import pasteboard from '@ohos.pasteboard';
import util from '@ohos.util';
import { rcp } from '@kit.RemoteCommunicationKit';
import { fileIo as fs, fileUri } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { systemShare } from '@kit.ShareKit';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { PressayStore } from './PressayStore';
import { sealContext as sealContextEnvelope } from './ContextSeal';
import { appRecorders } from './PressayRecordingStoreModule';
import { RecordingStore } from './RecordingStore';
import { CLIENT_KIND, CLIENT_VERSION, ClientPolicy } from './ClientPolicy';
import { SPEECH_TIMING } from '../generated/PressayRunPhase.generated';
import commonEventManager from '@ohos.commonEventManager';
import { KEYBOARD_HISTORY_CHANGED_EVENT, KEYBOARD_RUN_INSERTED_EVENT } from './KeyboardEvents';

const MICROPHONE: Permissions = 'ohos.permission.MICROPHONE';
const SAMPLE_RATE = 16_000;
/**
 * Native hard limit: the JS timer only drives the UX; native independently guarantees capture stops at the
 * maximum recording duration (same value as Android PressayNativeHardStopPolicy).
 */
const CAPTURE_HARD_STOP_MS = SPEECH_TIMING.maxRunMs;
/** When EntryAbility receives a login redirect, it forwards it to this module via emitter. */
export const BROWSER_CALLBACK_EVENT = 'pressay.browserSignInCallback';
export const BROWSER_CALLBACK_EVENT_ID = 0x5052_4553;
/** EntryAbility reports going to the background (false) and coming back (true), for the website sign-in. */
export const APP_FOREGROUND_EVENT_ID = 0x5052_4554;
/** Back in the app with no redirect: the user closed the sign-in page (Android `RETURN_GRACE_MS`). The redirect
 * normally arrives (onNewWant) before or right after the app is shown again, so wait a moment first. */
const SIGN_IN_RETURN_GRACE_MS = 800;

/** Match a redirect to a live browser request. The shared login service still validates the entire callback. */
function browserFlow(url: string): string | undefined {
  const hash = url.indexOf('#');
  if (hash < 0) return undefined;
  return /(?:^|&)flow=([A-Za-z0-9_-]+)(?:&|$)/.exec(url.slice(hash + 1))?.[1];
}

export class PressayMobileRuntimeModule extends TurboModule {
  static readonly NAME = 'PressayMobileRuntime';

  /**
   * The data group directory is resolved asynchronously; every storage method awaits it first (safe even if JS
   * calls in before it is ready).
   */
  private store!: PressayStore;
  private readonly ready: Promise<void>;
  private capturer: audio.AudioCapturer | null = null;
  private emittedCaptureBytes = 0;
  private hardStop: number | null = null;
  private pendingSignIn: {
    returnUrl: string;
    flow: string | undefined;
    resolve: (value: string | null) => void;
  } | null = null;

  constructor(ctx: TurboModuleContext) {
    super(ctx);
    const context = ctx.uiAbilityContext;
    this.ready = PressayStore.open(context, context.filesDir).then((store) => {
      this.store = store;
      // JS may have read the (empty) policy before the store opened.
      this.emit('PressayClientPolicyChanged', {});
    });
    emitter.on({ eventId: BROWSER_CALLBACK_EVENT_ID }, (data) =>
      this.onBrowserCallback(String(data.data?.uri ?? '')),
    );
    emitter.on({ eventId: APP_FOREGROUND_EVENT_ID }, (data) =>
      this.onAppForeground(data.data?.foreground === true),
    );
    this.subscribeKeyboardRuns();
  }

  /**
   * The input method reports runs written into Pressay's own fields (onboarding practice) and rows appended to its
   * history log: see KeyboardEvents.
   */
  private runSubscriber: commonEventManager.CommonEventSubscriber | null = null;

  private subscribeKeyboardRuns(): void {
    const self = this.ctx.uiAbilityContext.abilityInfo.bundleName;
    commonEventManager
      .createSubscriber({
        events: [KEYBOARD_RUN_INSERTED_EVENT, KEYBOARD_HISTORY_CHANGED_EVENT],
        publisherBundleName: self,
      })
      .then((subscriber) => {
        this.runSubscriber = subscriber;
        commonEventManager.subscribe(subscriber, (error, event) => {
          if (error) return;
          if (event.event === KEYBOARD_HISTORY_CHANGED_EVENT) {
            this.emit('PressayKeyboardHistoryChanged', {});
            return;
          }
          const mode = event.data;
          if (mode === 'dictation' || mode === 'translation' || mode === 'command')
            this.emit('PressayKeyboardRunInserted', { mode });
        });
      })
      .catch(() => undefined);
  }

  /** The browser took the app to the background; returning without a redirect settles the sign-in as cancelled. */
  private signInLeftApp = false;
  private signInReturnTimer: number | null = null;

  private onAppForeground(foreground: boolean): void {
    const pending = this.pendingSignIn;
    if (!pending) return;
    if (!foreground) {
      this.resetSignInReturn();
      this.signInLeftApp = true;
      return;
    }
    if (!this.signInLeftApp) return;
    if (this.signInReturnTimer !== null) clearTimeout(this.signInReturnTimer);
    this.signInReturnTimer = setTimeout(() => {
      if (this.pendingSignIn === pending) this.settleSignIn(null);
    }, SIGN_IN_RETURN_GRACE_MS);
  }

  private resetSignInReturn(): void {
    if (this.signInReturnTimer !== null) clearTimeout(this.signInReturnTimer);
    this.signInReturnTimer = null;
    this.signInLeftApp = false;
  }

  private settleSignIn(uri: string | null): void {
    this.resetSignInReturn();
    const pending = this.pendingSignIn;
    this.pendingSignIn = null;
    pending?.resolve(uri);
  }

  __onDestroy__(): void {
    emitter.off(BROWSER_CALLBACK_EVENT_ID);
    emitter.off(APP_FOREGROUND_EVENT_ID);
    if (this.runSubscriber) commonEventManager.unsubscribe(this.runSubscriber, () => undefined);
    this.runSubscriber = null;
    this.settleSignIn(null);
    void this.stopCapture();
  }

  // MARK: Constants and version policy
  //
  // HarmonyOS is its own client group (`pressay-harmony`). The ruling is shared with the input method through
  // `client-policy.json` in the group directory (ClientPolicy.ts); JS drives it like Android's policy bridge.

  getConstants(): Record<string, string | boolean> {
    const info = bundleManager.getBundleInfoForSelfSync(
      bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION,
    );
    return {
      clientKind: CLIENT_KIND,
      clientVersion: CLIENT_VERSION,
      versionName: info.versionName,
      versionCode: String(info.versionCode),
      clientPolicyCache: '',
      // Debug HAPs are development builds (like Android developmentPlay): JS bundled into rawfile, such as the
      // input method's keyboard bundle, must still talk to the local development server, not production.
      bundledDevelopment: info.appInfo?.debug === true,
      // The HarmonyOS JS engine has no Intl: harmony/js-polyfills/intl.js uses this as the default locale.
      systemLocale: i18n.System.getSystemLocale(),
    };
  }

  writeClientPolicy(_json: string): void {}
  readClientPolicy(): string {
    // Synchronous for JS; before the store has opened there is nothing to read yet (ready emits a change).
    return this.store
      ? new ClientPolicy(this.store).cachedJson()
      : JSON.stringify({ blocked: false, policy: null, dismissedAt: null });
  }
  dismissClientPolicy(): string {
    if (!this.store) return this.readClientPolicy();
    const json = JSON.stringify(new ClientPolicy(this.store).dismiss());
    this.emit('PressayClientPolicyChanged', {});
    return json;
  }
  async checkClientPolicy(reason: string): Promise<string | null> {
    await this.ready;
    const valid =
      reason === 'auto' || reason === 'manual' || reason === 'rejected' ? reason : 'auto';
    const policy = new ClientPolicy(this.store).check(valid);
    // "rejected" has already written the block before the request goes out.
    if (valid === 'rejected') this.emit('PressayClientPolicyChanged', {});
    const result = await policy;
    this.emit('PressayClientPolicyChanged', {});
    return result ? JSON.stringify(result) : null;
  }

  async manageAppleSubscriptions(): Promise<void> {
    throw new Error('unsupported_on_harmony');
  }
  async hasPlaySubscription(_productId: string): Promise<boolean> {
    throw new Error('play_query_unavailable');
  }
  async getPurchaseInstallation(): Promise<Record<string, string | boolean | null>> {
    return {
      platform: 'harmony',
      channel: 'direct',
      installer: null,
      development: this.ctx.isDebugModeEnabled,
    };
  }

  // MARK: Local storage (storage.md): the main app is the sole writer of device / auth / account / dictionary /
  // vocabulary / history.app.

  async readStore(ownerId: string | null): Promise<Record<string, string | boolean | null>> {
    await this.ready;
    const owner = ownerId || this.store.storedOwnerId();
    const confirmedDeletion = owner !== null && this.store.hasPendingDeletion(owner);
    const result: Record<string, string | boolean | null> = {
      device: this.store.readText(this.store.deviceFile),
      auth: this.store.statePending(this.store.authFile)
        ? null
        : this.store.readText(this.store.authFile),
      keyboard: this.store.readText(this.store.keyboardFile),
      account: null,
      dictionary: null,
      historyApp: null,
      historyKeyboard: null,
      dictionaryKeyboard: null,
    };
    if (confirmedDeletion) result.confirmedDeletion = true;
    if (owner !== null && !confirmedDeletion) {
      const account = this.store.accountFile(owner);
      result.account = this.store.statePending(account) ? null : this.store.readText(account);
      result.dictionary = this.store.readText(this.store.dictionaryFile(owner));
      try {
        result.historyApp = this.store.history(owner);
      } catch {
        result.historyReadFailed = true;
      }
      try {
        result.historyKeyboard = this.store.keyboardHistory(owner);
      } catch {
        result.historyReadFailed = true;
      }
      result.dictionaryKeyboard = this.store.readText(this.store.keyboardDictionaryLogFile(owner));
    }
    return result;
  }

  async writeDevice(json: string): Promise<void> {
    await this.ready;
    this.mustWrite(this.store.deviceFile, json);
  }

  async writeAuth(json: string | null): Promise<void> {
    await this.ready;
    this.store.writeState(this.store.authFile, json || null);
  }

  async writeAccount(ownerId: string, json: string): Promise<void> {
    await this.ready;
    this.store.writeState(this.store.accountFile(ownerId), json);
    const recordings = new RecordingStore(this.store);
    if (recordings.retention(ownerId) === 'none') {
      for (const recorder of appRecorders.values()) {
        if (recorder.ownerId === ownerId && !recorder.memoryOnly) recorder.discard();
      }
      recordings.list(ownerId);
    }
  }

  async writeDictionary(ownerId: string, fileJson: string, vocabularyJson: string): Promise<void> {
    await this.ready;
    // Write the derived vocabulary first and commit the authoritative dictionary last; if any step fails, no
    // success is reported.
    this.mustWrite(this.store.vocabularyFile(ownerId), vocabularyJson);
    this.mustWrite(this.store.dictionaryFile(ownerId), fileJson);
  }

  async appendHistory(ownerId: string, lineJson: string): Promise<void> {
    await this.ready;
    this.store.writeHistory(ownerId, lineJson);
  }
  async replaceHistoryEntry(ownerId: string, lineJson: string): Promise<void> {
    await this.ready;
    this.store.writeHistory(ownerId, lineJson);
  }
  async pruneHistory(ownerId: string, retention: string): Promise<void> {
    await this.ready;
    this.store.pruneHistory(ownerId, retention);
  }

  async quarantineFile(name: string, ownerId: string | null): Promise<boolean> {
    await this.ready;
    const path = this.store.mainAppOwnedFile(name, ownerId || null);
    if (path === null) throw new Error(`quarantine_not_allowed: ${name}`);
    return this.store.quarantine(path);
  }

  async deleteAccountData(ownerId: string): Promise<void> {
    await this.ready;
    this.store.deleteConfirmedAccountData(ownerId);
  }
  async markAccountPendingDeletion(ownerId: string): Promise<void> {
    await this.ready;
    this.mustWrite(this.store.pendingDeletionFile(ownerId), '{}');
  }
  async listPendingAccountDeletions(): Promise<string[]> {
    await this.ready;
    return this.store.pendingDeletionOwnerIds();
  }
  async clearTransient(): Promise<void> {}

  private mustWrite(path: string, text: string): void {
    if (!this.store.writeAtomic(path, text)) throw new Error('state_write_failed');
  }

  // MARK: Platform state and system settings

  async getPlatformInfo(): Promise<Record<string, string | boolean | number>> {
    await this.ready;
    const bundleName = this.ctx.uiAbilityContext.abilityInfo.bundleName;
    // HarmonyOS input methods have three states: disabled, basic mode and full experience mode. In basic mode the
    // system denies the input method network access, so dictation cannot work; "full access" therefore maps to
    // full experience mode (same meaning as iOS full access: without it the keyboard can only type).
    let keyboardEnabled = false;
    let keyboardFullAccess = false;
    let keyboardSelected = false;
    try {
      const self = (await inputMethod.getSetting().getAllInputMethods()).find(
        (method) => method.name === bundleName,
      );
      keyboardEnabled =
        self?.enabledState !== undefined && self.enabledState !== inputMethod.EnabledState.DISABLED;
      keyboardFullAccess = self?.enabledState === inputMethod.EnabledState.FULL_EXPERIENCE_MODE;
      keyboardSelected = inputMethod.getCurrentInputMethod()?.name === bundleName;
    } catch {
      // A failed query is shown as disabled; the onboarding page will guide the user to settings again.
    }
    let keyboard: { lastSeenAt?: unknown } = {};
    try {
      keyboard = JSON.parse(this.store.readText(this.store.keyboardFile) ?? '{}');
    } catch {
      keyboard = {};
    }
    const lastSeenAt =
      typeof keyboard.lastSeenAt === 'string' ? Date.parse(keyboard.lastSeenAt) : NaN;
    return {
      keyboardEnabled,
      keyboardSelected,
      keyboardFullAccess,
      keyboardLastSeenAt: Number.isFinite(lastSeenAt) ? lastSeenAt : 0,
      microphone: this.microphoneState(),
      voiceStandbyRecoveryRequestedAt: 0,
    };
  }

  /**
   * HarmonyOS Settings exposes no public deep link to the input method page (its registered schemes have no input
   * method entry; an unknown uri opens a blank page), so we can only open the Settings home page and let the
   * onboarding copy describe the path: Settings -> System -> Input method -> Pressay -> Full experience mode.
   */
  async openKeyboardSettings(): Promise<void> {
    await this.ctx.uiAbilityContext.startAbility({
      bundleName: 'com.huawei.hmos.settings',
      abilityName: 'com.huawei.hmos.settings.MainAbility',
    });
  }

  async showKeyboardPicker(): Promise<void> {
    await inputMethod
      .getSetting()
      .showOptionalInputMethods()
      .catch(() => undefined);
  }

  async currentKeyboard(): Promise<string> {
    try {
      const current = inputMethod.getCurrentInputMethod();
      if (!current?.name) return 'unknown';
      return current.name === this.ctx.uiAbilityContext.abilityInfo.bundleName
        ? 'pressay'
        : 'other';
    } catch {
      return 'unknown';
    }
  }

  async setOnboardingCoach(mode: string): Promise<void> {
    // The input method is a separate process: hand the practice page over through the shared group directory.
    await this.ready;
    this.store.writeOnboardingCoach(mode || null);
  }

  // MARK: Microphone and audio capture

  private microphoneState(): string {
    const manager = abilityAccessCtrl.createAtManager();
    const token = this.ctx.uiAbilityContext.applicationInfo.accessTokenId;
    const status = manager.checkAccessTokenSync(token, MICROPHONE);
    return status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED ? 'granted' : 'denied';
  }

  async requestMicrophonePermission(): Promise<boolean> {
    if (this.microphoneState() === 'granted') return true;
    const manager = abilityAccessCtrl.createAtManager();
    const result = await manager.requestPermissionsFromUser(this.ctx.uiAbilityContext, [
      MICROPHONE,
    ]);
    return result.authResults[0] === 0;
  }

  async startAudioCapture(): Promise<void> {
    if (this.capturer) return;
    if (this.microphoneState() !== 'granted') throw new Error('permission_required');
    const capturer = await audio.createAudioCapturer({
      streamInfo: {
        samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
        channels: audio.AudioChannel.CHANNEL_1,
        sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
        encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
      },
      capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION, capturerFlags: 0 },
    });
    this.emittedCaptureBytes = 0;
    capturer.on('readData', (buffer: ArrayBuffer) => {
      if (this.capturer !== capturer || buffer.byteLength === 0) return;
      const bytes = new Uint8Array(buffer, 0, buffer.byteLength - (buffer.byteLength % 2));
      this.emittedCaptureBytes += bytes.byteLength;
      // The safety recording of the app's own run (begun by JS through PressayRecordingStore) gets the same audio.
      for (const recorder of appRecorders.values()) recorder.append(bytes);
      this.emit('PressayAudioChunk', { base64: new util.Base64Helper().encodeToStringSync(bytes) });
    });
    capturer.on('audioInterrupt', (event: audio.InterruptEvent) => {
      if (
        event.forceType === audio.InterruptForceType.INTERRUPT_FORCE &&
        (event.hintType === audio.InterruptHint.INTERRUPT_HINT_PAUSE ||
          event.hintType === audio.InterruptHint.INTERRUPT_HINT_STOP)
      ) {
        void this.stopCapture().then(() =>
          this.emit('PressayAudioCaptureTerminal', { reason: 'microphone_busy' }),
        );
      }
    });
    this.capturer = capturer;
    try {
      await capturer.start();
    } catch (error) {
      this.capturer = null;
      await capturer.release().catch(() => undefined);
      throw error;
    }
  }

  async confirmAudioCapture(_confirmedAtTicks: string | null): Promise<void> {
    if (this.hardStop !== null) clearTimeout(this.hardStop);
    this.hardStop = setTimeout(() => {
      void this.stopCapture().then(() =>
        this.emit('PressayAudioCaptureTerminal', { reason: 'user_stopped' }),
      );
    }, CAPTURE_HARD_STOP_MS);
  }

  /**
   * Returns the number of samples handed to JS in this capture (16-bit mono: bytes / 2), which JS uses to
   * reconcile in-flight events.
   */
  async stopAudioCapture(): Promise<number> {
    await this.stopCapture();
    return this.emittedCaptureBytes / 2;
  }

  async finishAudioCapture(): Promise<void> {
    await this.stopCapture();
  }

  private async stopCapture(): Promise<void> {
    if (this.hardStop !== null) {
      clearTimeout(this.hardStop);
      this.hardStop = null;
    }
    const capturer = this.capturer;
    this.capturer = null;
    if (!capturer) return;
    try {
      await capturer.stop();
    } catch {
      /* already stopped */
    }
    await capturer.release().catch(() => undefined);
  }

  // MARK: Keyboard relay: like the Android IME, the HarmonyOS input method owns its voice channel; these entry
  // points exist only to keep the bridge interface the same shape.

  async completeKeyboardVoiceRequest(
    _requestId: string,
    _text: string,
    _error: string | null,
    _metadata: string | null,
  ): Promise<void> {}
  async presentKeyboardQuotaNotice(_commandJson: string): Promise<void> {}
  async completeKeyboardQuotaNoticeAck(_commandId: string): Promise<void> {}
  async updateKeyboardVoiceRequest(
    _requestId: string,
    _phase: string,
    _serverRunId: string | null,
  ): Promise<void> {}
  async updateKeyboardVoiceTiming(_requestId: string, _remainingMs: number): Promise<void> {}
  async updateKeyboardVoiceLive(_requestId: string, _payloadJson: string): Promise<void> {}
  keyboardVersionRejection(): string {
    return '';
  }
  acknowledgeKeyboardVersionRejection(_token: string): void {}

  // MARK: Text

  /** Same rule as Android PressayWordCount: each CJK character counts as one word; the rest split on whitespace. */
  async countWords(text: string): Promise<number> {
    const cjk = text.match(/[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g)?.length ?? 0;
    const rest = text.replace(/[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g, ' ').trim();
    return cjk + (rest ? rest.split(/\s+/).length : 0);
  }

  async saveCommunityCode(png: string): Promise<void> {
    const context = this.ctx.uiAbilityContext;
    const path = context.cacheDir + '/pressay-wechat.png';
    const bytes = new util.Base64Helper().decodeSync(png);
    const source = fs.openSync(
      path,
      fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC,
    );
    try {
      fs.writeSync(source.fd, bytes.buffer);
    } finally {
      fs.closeSync(source);
    }
    const helper = photoAccessHelper.getPhotoAccessHelper(context);
    try {
      const targets = await helper.showAssetsCreationDialog(
        [fileUri.getUriFromPath(path)],
        [
          {
            title: 'Pressay-WeChat',
            fileNameExtension: 'png',
            photoType: photoAccessHelper.PhotoType.IMAGE,
          },
        ],
      );
      if (!targets[0]) throw new Error('Photo creation cancelled');
      const target = fs.openSync(targets[0], fs.OpenMode.WRITE_ONLY);
      try {
        fs.writeSync(target.fd, bytes.buffer);
      } finally {
        fs.closeSync(target);
      }
    } finally {
      fs.unlinkSync(path);
      await helper.release();
    }
  }

  async copyText(text: string): Promise<void> {
    await pasteboard
      .getSystemPasteboard()
      .setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text));
  }

  async shareText(title: string, text: string): Promise<void> {
    const data = new systemShare.SharedData({
      utd: uniformTypeDescriptor.UniformDataType.TEXT,
      content: text,
      title,
    });
    await new systemShare.ShareController(data).show(this.ctx.uiAbilityContext, {
      previewMode: systemShare.SharePreviewMode.DEFAULT,
      selectionMode: systemShare.SelectionMode.SINGLE,
    });
  }

  // MARK: HTTP methods the RN fetch bridge cannot send
  //
  // RNOH's fetch goes through @ohos.net.http, whose RequestMethod only gains PATCH at API 26; on older systems
  // every PATCH fails as "Network request failed". Remote Communication Kit (API 12+) takes any method string,
  // so api-client.ts sends those requests here. Transport errors reject; any HTTP status resolves, and JS turns
  // the result into a standard Response.

  async httpRequest(
    method: string,
    url: string,
    headersJson: string,
    body: string | null,
    timeoutMs: number,
  ): Promise<Record<string, string | number>> {
    const timeout = Math.max(1, Math.round(timeoutMs));
    const session = rcp.createSession({
      requestConfiguration: { transfer: { timeout: { connectMs: timeout, transferMs: timeout } } },
    });
    try {
      const headers = JSON.parse(headersJson) as Record<string, string>;
      const response = await session.fetch(
        new rcp.Request(url, method, headers, body === null ? undefined : body),
      );
      const responseHeaders: Record<string, string> = {};
      for (const [name, value] of Object.entries(response.headers ?? {})) {
        if (value !== undefined)
          responseHeaders[name] = Array.isArray(value) ? value.join(', ') : String(value);
      }
      return {
        status: response.statusCode,
        headers: JSON.stringify(responseHeaders),
        body: response.body
          ? new util.TextDecoder('utf-8').decodeToString(new Uint8Array(response.body))
          : '',
      };
    } finally {
      session.close();
    }
  }

  // MARK: Dictation context sealing (encrypt-context.ts), shared with the input method: see ContextSeal.ts.

  sealContext(json: string, publicKeyPem: string): string {
    return sealContextEnvelope(json, publicKeyPem);
  }

  // MARK: Website sign-in (account.md, "Mobile entry"): native only generates PKCE secrets, opens the system
  // browser and hands back the raw redirect URI.

  async createOAuthSecrets(): Promise<Record<string, string>> {
    const random = cryptoFramework.createRandom();
    const verifier = base64Url(random.generateRandomSync(32).data);
    const md = cryptoFramework.createMd('SHA256');
    md.updateSync({ data: new util.TextEncoder().encodeInto(verifier) });
    return {
      verifier,
      challenge: base64Url(md.digestSync().data),
      flowId: base64Url(random.generateRandomSync(32).data),
    };
  }

  async openBrowserSignIn(url: string, callbackScheme: string): Promise<string | null> {
    // Only one session at a time: opening a new one resolves the old one with null.
    this.settleSignIn(null);
    return new Promise<string | null>((resolve, reject) => {
      const pending = {
        returnUrl: `${callbackScheme}://auth/browser`,
        flow: browserFlow(url),
        resolve,
      };
      this.pendingSignIn = pending;
      const fail = (error: Error): void => {
        if (this.pendingSignIn !== pending) return;
        this.resetSignInReturn();
        this.pendingSignIn = null;
        reject(error);
      };
      try {
        this.ctx.uiAbilityContext.openLink(url, { appLinkingOnly: false }).catch(fail);
      } catch (error) {
        fail(error as Error);
      }
    });
  }

  private onBrowserCallback(uri: string): void {
    const pending = this.pendingSignIn;
    if (!pending) return;
    // EntryAbility delivers every deep link. A late redirect can foreground us before or after
    // onNewWant, so it must also disarm the close-without-redirect timer.
    this.resetSignInReturn();
    if (uri.split(/[?#]/, 1)[0] !== pending.returnUrl) return;
    const flow = browserFlow(uri);
    if (flow && pending.flow && flow !== pending.flow) return;
    this.settleSignIn(uri);
  }

  // MARK: Events

  addListener(_eventName: string): void {}
  removeListeners(_count: number): void {}

  private emit(name: string, payload: object): void {
    this.ctx.rnInstance.emitDeviceEvent(name, payload);
  }
}

function base64Url(bytes: Uint8Array): string {
  return new util.Base64Helper()
    .encodeToStringSync(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
