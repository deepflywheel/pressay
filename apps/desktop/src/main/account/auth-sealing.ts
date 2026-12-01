import { safeStorage } from 'electron';
import { z } from 'zod';

/**
 * Seal of the credential file (auth desktop storage).
 *
 * macOS: Plaintext JSON, `0600` takes effect from the first byte. Does not use Keychain—Access rights of Keychain entries are bound to...
 * In the code signing, a login password box appears immediately after the signature changes, which is difficult for users to understand.
 *
 * Windows: No file permission bits, `0600` is a no-op. Switch to DPAPI (Electron `safeStorage`) as per current requirements.
 * Windows user lock, no windows pop up; no plaintext tokens appear in the files.
 *
 * Both shapes on the read side are acceptable: the shape is self-descriptive, and both the fixture and debug write plain text can be read; the write side only produces output for the platform.
 * One. `safeStorage` is only called in the win32 branch, and never in macOS.
 */

const SEALED_SCHEMA = z.object({ sealed: z.string().min(1) }).strict();

export type SealedAuthFile = z.infer<typeof SEALED_SCHEMA>;

export function sealsOnThisPlatform(): boolean {
  return process.platform === 'win32';
}

/** Convert plaintext JSON into storable bytes. Returns null if DPAPI is unavailable on Windows: not persistent, re-login next time. */
export function sealAuthPayload(plaintextJson: string): string | null {
  if (!sealsOnThisPlatform()) return plaintextJson;
  if (!safeStorage.isEncryptionAvailable()) return null;
  const sealed: SealedAuthFile = {
    sealed: safeStorage.encryptString(plaintextJson).toString('base64'),
  };
  return JSON.stringify(sealed);
}

/** Restore plaintext JSON values from the file content; return null if the seal cannot be broken. */
export function openAuthPayload(fileContents: string): unknown {
  const value: unknown = JSON.parse(fileContents);
  const sealed = SEALED_SCHEMA.safeParse(value);
  if (!sealed.success) return value;
  if (!sealsOnThisPlatform() || !safeStorage.isEncryptionAvailable()) return null;
  return JSON.parse(safeStorage.decryptString(Buffer.from(sealed.data.sealed, 'base64')));
}
