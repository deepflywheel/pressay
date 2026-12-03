/** Real-time Ogg/Opus encoding (cpp/pressay/CodecNapi.cpp): 16kHz mono s16le in, Ogg pages out; null on failure. */
export const open: () => number | null;
export const write: (handle: number, pcm: ArrayBuffer) => ArrayBuffer | null;
export const finish: (handle: number) => ArrayBuffer | null;
export const free: (handle: number) => boolean;
