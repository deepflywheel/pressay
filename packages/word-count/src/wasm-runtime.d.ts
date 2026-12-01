declare const runtime: {
  readonly HEAPU16: Uint16Array;
  _malloc(bytes: number): number;
  _free(address: number): void;
  _pressay_count_words(address: number, length: number): number;
};

export default runtime;
