import { expect } from 'vitest';

// Only Windows tests provide the Electron storage boundary. On other systems a
// safeStorage access must still fail. No actual credentials enter these tests.
export const mockStorage =
  process.platform === 'win32'
    ? {
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (value: string) => Buffer.from('fixture:' + value),
          decryptString: (bytes: Buffer) => {
            const text = bytes.toString();
            if (!text.startsWith('fixture:')) throw new Error('Invalid test envelope');
            return text.slice('fixture:'.length);
          },
        },
      }
    : {};

export function persistedAuth(text: string): unknown {
  const data = JSON.parse(text);
  if (process.platform !== 'win32') return data;
  expect(data).toEqual({ sealed: expect.any(String) });
  const bytes = Buffer.from(data.sealed, 'base64');
  return JSON.parse(mockStorage.safeStorage!.decryptString(bytes));
}
