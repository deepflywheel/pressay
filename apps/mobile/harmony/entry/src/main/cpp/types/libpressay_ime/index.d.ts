/** librime session core (cpp/pressay/ImeNapi.cpp → apps/mobile/ime/cpp/PressayRime.h). Snapshots are JSON lines. */
export const initialize: (sharedDir: string, userDir: string) => boolean;
export const open: (schemaId: string) => number | null;
export const close: (handle: number) => boolean;
export const snapshot: (handle: number) => string | null;
export const type: (handle: number, letter: string) => string | null;
export const backspace: (handle: number) => string | null;
export const confirm: (handle: number) => string | null;
export const select: (handle: number, index: number) => string | null;
export const commitRaw: (handle: number) => string | null;
export const changePage: (handle: number, backward: boolean) => string | null;
export const clear: (handle: number) => string | null;
