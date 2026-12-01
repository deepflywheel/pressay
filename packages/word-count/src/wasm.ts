import runtime from './wasm-runtime.js';

export function countWords(text: string): number {
  if (text.length === 0) return 0;

  const address = runtime._malloc(text.length * 2);
  if (!address) throw new Error('@pressay/word-count: 无法分配输入内存');
  try {
    const start = address / 2;
    const input = runtime.HEAPU16;
    for (let i = 0; i < text.length; ++i) input[start + i] = text.charCodeAt(i);
    const count = runtime._pressay_count_words(address, text.length);
    if (count < 0) throw new Error('@pressay/word-count: 字数计量核心失败');
    return count;
  } finally {
    runtime._free(address);
  }
}
