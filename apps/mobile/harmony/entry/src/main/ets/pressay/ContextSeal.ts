/**
 * Dictation context sealing (encrypt-context.ts): the same envelope as iOS PressayContextSealer / Android
 * PressayContextEnvelope, shared by the main app bridge and the input method.
 *
 * Generate a fresh AES-256 key wrapped with RSA-OAEP(SHA-256); the body is AES-256-GCM with an all-zero 12-byte
 * IV (the key is new every time), and the ciphertext is followed by a 16-byte tag. Any failure returns an empty
 * string, which callers treat as an encryption failure for this request.
 */
import cryptoFramework from '@ohos.security.cryptoFramework';
import util from '@ohos.util';

export function sealContext(json: string, publicKeyPem: string): string {
  try {
    const rsa = cryptoFramework
      .createAsyKeyGenerator('RSA3072')
      .convertPemKeySync(publicKeyPem, null);
    const aesKey = cryptoFramework.createSymKeyGenerator('AES256').generateSymKeySync();
    const keyBytes = aesKey.getEncoded().data;
    const wrapper = cryptoFramework.createCipher('RSA3072|PKCS1_OAEP|SHA256|MGF1_SHA256');
    wrapper.initSync(cryptoFramework.CryptoMode.ENCRYPT_MODE, rsa.pubKey, null);
    const wrapped = wrapper.doFinalSync({ data: keyBytes }).data;
    if (wrapped.length !== 384) return '';
    const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
    const gcm: cryptoFramework.GcmParamsSpec = {
      algName: 'GcmParamsSpec',
      iv: { data: new Uint8Array(12) },
      aad: { data: new Uint8Array(0) },
      authTag: { data: new Uint8Array(16) },
    };
    cipher.initSync(cryptoFramework.CryptoMode.ENCRYPT_MODE, aesKey, gcm);
    const body = cipher.updateSync({ data: new util.TextEncoder().encodeInto(json) }).data;
    const tag = cipher.doFinalSync(null).data;
    const sealed = new Uint8Array(body.length + tag.length);
    sealed.set(body, 0);
    sealed.set(tag, body.length);
    const base64 = new util.Base64Helper();
    return JSON.stringify({
      _encrypted: true,
      _v: 1,
      _type: 'json',
      _key: base64.encodeToStringSync(wrapped),
      _data: base64.encodeToStringSync(sealed),
    });
  } catch {
    return '';
  }
}
