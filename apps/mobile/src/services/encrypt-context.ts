import type * as ReactNative from 'react-native';
import type QuickCrypto from 'react-native-quick-crypto';
import type { DictationContext, EncryptedContext } from '@pressay/contracts';

type IosSealer = { sealContext?(json: string, publicKey: string): string };

/** iOS uses the native PressayContextSealer (system Security and CryptoKit), with the envelope format matching the corresponding fields in the Android path below. */
function sealOnIos(
  NativeModules: typeof ReactNative.NativeModules,
  context: DictationContext,
  publicKey: string,
): EncryptedContext | null {
  const sealed = (NativeModules.PressayMobileRuntime as IosSealer | undefined)?.sealContext?.(
    JSON.stringify(context),
    publicKey,
  );
  if (!sealed) return null;
  const envelope = JSON.parse(sealed) as EncryptedContext;
  return envelope._encrypted === true && envelope._v === 1 && envelope._type === 'json'
    ? envelope
    : null;
}

/** The all-zero IV is only paired with the newly generated AES key this time; retrying encryption also requires re-seeding with a random key. */
type Runtime = Pick<typeof ReactNative, 'NativeModules' | 'Platform'>;

// React-Native also has delayed loading: This module was introduced without testing the service layer with a native environment.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- loading failed, treat as encryption failure
const loadRuntime = (): Runtime => require('react-native') as typeof ReactNative;

export function encryptContext(
  context: DictationContext,
  publicKey?: string,
  runtime: () => Runtime = loadRuntime,
): EncryptedContext | null {
  if (!publicKey) return null;
  try {
    const { NativeModules, Platform } = runtime();
    // HarmonyOS has no QuickCrypto; like iOS, the native sealContext seals the context (system
    // cryptoFramework) with a field-for-field identical envelope.
    if (Platform.OS === 'ios' || (Platform.OS as string) === 'harmony')
      return sealOnIos(NativeModules, context, publicKey);
    // Native module lazy loading allows continued oral interaction even when the required encryption modules are missing.
    const { Buffer, constants, createCipheriv, publicEncrypt, randomBytes } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- loading failure must also be processed for this branch where the encryption failure occurred
      require('react-native-quick-crypto') as typeof QuickCrypto;
    const key = randomBytes(32);
    const wrapped = publicEncrypt(
      { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      key,
    );
    if (wrapped.length !== 384) return null;
    const cipher = createCipheriv('aes-256-gcm', key, Buffer.alloc(12));
    const data = Buffer.concat([
      cipher.update(JSON.stringify(context), 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return {
      _encrypted: true,
      _v: 1,
      _type: 'json',
      _key: wrapped.toString('base64'),
      _data: data.toString('base64'),
    };
  } catch {
    return null;
  }
}
