import { describe, expect, it } from 'vitest';

import { decodePcmBase64 } from './audio-codec';

describe('PCM bridge codec', () => {
  it('无损恢复原生层发送的全部字节', () => {
    const source = Uint8Array.from([0, 1, 127, 128, 254, 255]);
    const base64 = Buffer.from(source).toString('base64');

    expect([...new Uint8Array(decodePcmBase64(base64))]).toEqual([...source]);
  });
});
