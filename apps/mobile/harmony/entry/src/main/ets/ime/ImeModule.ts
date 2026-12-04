import { TurboModule } from '@rnoh/react-native-openharmony/ts';
import bundleManager from '@ohos.bundle.bundleManager';
import fs from '@ohos.file.fs';
import hilog from '@ohos.hilog';
import * as rime from 'libpressay_ime.so';

/**
 * IME engine session (Android `PressayImeModule` + `PressayRime`). Every judgment (buffer, candidates,
 * commit) lives in the shared C++ core apps/mobile/ime/cpp/PressayRime.cpp, reached through
 * cpp/pressay/ImeNapi.cpp; this module only converts types. The C++ method table is in
 * cpp/pressay/PressayPackage.h `PressayIme`.
 *
 * When the engine cannot start it degrades to "not ready": keystrokes pass the raw letters through and
 * are never silently swallowed (mobile-keyboard.md, "IME engine" section).
 */
const NOT_READY = '{"ready":false}';
/**
 * Compiled schema, packed as read-only rawfile and never deployed on device. Produced on macOS / Linux (the host
 * rime_deployer): `node scripts/build-rime-schema.mjs --copy-to harmony/entry/src/main/resources/rawfile/rime`.
 * Without it the engine stays "not ready" and the pinyin keyboard types raw letters.
 */
const RAWFILE_ROOT = 'rime/build';

export class ImeModule extends TurboModule {
  static readonly NAME = 'PressayIme';

  private handle: number | null = null;

  async open(schema: string): Promise<string> {
    this.closeSession();
    // If the session cannot be established, degrade to "not ready": letters go straight in, no composition.
    if (!this.initialize()) return NOT_READY;
    const handle = rime.open(schema);
    if (handle === null) {
      this.invalidateSchemaCopy();
      return NOT_READY;
    }
    const snapshot = rime.snapshot(handle);
    if (!snapshot || !(JSON.parse(snapshot) as { ready?: boolean }).ready) {
      rime.close(handle);
      this.invalidateSchemaCopy();
      return NOT_READY;
    }
    this.handle = handle;
    return snapshot;
  }
  async close(): Promise<void> {
    this.closeSession();
  }
  async type(letter: string): Promise<string> {
    if (!letter) return this.current((h) => rime.snapshot(h));
    return this.current((h) => rime.type(h, letter.charAt(0)));
  }
  async backspace(): Promise<string> {
    return this.current((h) => rime.backspace(h));
  }
  async confirm(): Promise<string> {
    return this.current((h) => rime.confirm(h));
  }
  async select(index: number): Promise<string> {
    return this.current((h) => rime.select(h, Math.trunc(index)));
  }
  async commitRaw(): Promise<string> {
    return this.current((h) => rime.commitRaw(h));
  }
  async changePage(backward: boolean): Promise<string> {
    return this.current((h) => rime.changePage(h, backward));
  }
  async clear(): Promise<string> {
    return this.current((h) => rime.clear(h));
  }

  __onDestroy__(): void {
    this.closeSession();
  }

  private current(call: (handle: number) => string | null): string {
    return this.handle === null ? NOT_READY : (call(this.handle) ?? NOT_READY);
  }

  private closeSession(): void {
    if (this.handle !== null) rime.close(this.handle);
    this.handle = null;
  }

  /**
   * Process-level engine setup (Android `PressayRime.initialize`). librime only reads real file paths, and
   * rawfile lives inside the HAP: copy the compiled schema into the cache directory once per installed
   * version (keyed by the bundle's update time), and copy again if the system cleared the cache. The
   * writable user directory holds only librime's runtime files; the schema keeps no user word frequency.
   */
  private schemaDirectory(): string {
    const installed = String(
      bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT)
        .updateTime,
    );
    return `${this.ctx.uiAbilityContext.cacheDir}/rime/${installed}`;
  }

  /**
   * The schema copy looked complete but no session opens on it (files lost or damaged under a surviving
   * marker): drop the marker so the next open copies the schema again. librime keeps the same paths, so the
   * fresh files are picked up without restarting the process.
   */
  private invalidateSchemaCopy(): void {
    try {
      const marker = `${this.schemaDirectory()}/.complete`;
      if (fs.accessSync(marker)) fs.unlinkSync(marker);
      hilog.warn(0x5052, 'PressayIme', 'engine session failed; schema will be copied again');
    } catch {
      /* the next open retries anyway */
    }
  }

  private initialize(): boolean {
    try {
      const context = this.ctx.uiAbilityContext;
      const shared = this.schemaDirectory();
      const installed = shared.substring(shared.lastIndexOf('/') + 1);
      const root = `${context.cacheDir}/rime`;
      const build = `${shared}/build`;
      const marker = `${shared}/.complete`;
      // The marker alone is not proof: the system may clear cache files one by one.
      if (!fs.accessSync(marker) || !this.schemaCopyIntact(build)) {
        if (fs.accessSync(root)) {
          for (const name of fs.listFileSync(root)) {
            if (name !== installed && name !== 'user') fs.rmdirSync(`${root}/${name}`);
          }
        }
        if (fs.accessSync(shared)) fs.rmdirSync(shared);
        fs.mkdirSync(build, true);
        const resources = context.resourceManager;
        const names = resources.getRawFileListSync(RAWFILE_ROOT);
        if (names.length === 0) return false;
        for (const name of names) {
          const bytes = resources.getRawFileContentSync(`${RAWFILE_ROOT}/${name}`);
          const file = fs.openSync(
            `${build}/${name}`,
            fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC,
          );
          try {
            fs.writeSync(
              file.fd,
              bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            );
          } finally {
            fs.closeSync(file);
          }
        }
        fs.closeSync(fs.openSync(marker, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY));
      }
      const user = `${root}/user`;
      // mkdirSync throws EEXIST even when recursive.
      if (!fs.accessSync(user)) fs.mkdirSync(user, true);
      return rime.initialize(shared, user);
    } catch (error) {
      hilog.error(
        0x5052,
        'PressayIme',
        'engine init failed: %{public}s',
        String((error as Error)?.message ?? error),
      );
      return false;
    }
  }

  /** Every packed schema file is present in the copy with its packed size. */
  private schemaCopyIntact(build: string): boolean {
    try {
      const resources = this.ctx.uiAbilityContext.resourceManager;
      const names = resources.getRawFileListSync(RAWFILE_ROOT);
      return (
        names.length > 0 &&
        names.every((name) => {
          const path = `${build}/${name}`;
          if (!fs.accessSync(path)) return false;
          const packed = resources.getRawFdSync(`${RAWFILE_ROOT}/${name}`);
          try {
            return fs.statSync(path).size === packed.length;
          } finally {
            resources.closeRawFdSync(`${RAWFILE_ROOT}/${name}`);
          }
        })
      );
    } catch {
      return false;
    }
  }
}
