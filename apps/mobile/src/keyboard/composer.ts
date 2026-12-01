import type { Ime } from './bridge';
import { IME_NOT_READY, type ImeSnapshot } from './model';

/** The group character routing only involves these four actions of the host. */
export interface ComposerHost {
  insertText(text: string): void;
  setComposition(text: string): void;
  deleteBackward(): void;
  performReturn(): void;
}

const ENGINE_KEY = /^[a-z']$/u;
/** Letters under Shift: Pinyin faces are displayed directly on the screen, without entering the engine (keys, same as Typeless). */
const UPPERCASE_LETTER = /^[A-Z]$/u;

/**
 * Routing from keys to engines and hosts: unique for both ends.
 *
 * Engine operation serially: When making rapid combos, the result of the previous key must be seen before the next key is pressed.
 * After each snapshot, synchronize the group strings in the host first (mark the text), and then display the text provided by the screen engine;
 * Bind the face letters to the engine, while other characters are displayed in the group characters first on the screen before being connected to the main character.
 * When the engine is not ready, press the button to directly enter the original characters, without silently swallowing them.
 */
export class Composer {
  private chain: Promise<void> = Promise.resolve();
  private state: ImeSnapshot = IME_NOT_READY;
  private schema: string | null = null;
  /** Written into the host's group string; rewritten only when it does not match the engine group string. */
  private shown = '';

  constructor(
    private readonly ime: Ime,
    private readonly host: ComposerHost,
    private readonly onChange: (state: ImeSnapshot) => void,
  ) {}

  get snapshot(): ImeSnapshot {
    return this.state;
  }

  get composing(): boolean {
    return this.state.input.length > 0;
  }

  /** Drain all queued operations. Used by tests and before switching surfaces. */
  settled(): Promise<void> {
    return this.chain;
  }

  /** Switch to another typing surface: First display the characters on the old surface, then switch the engine session; the same schema is not reopened. */
  useSchema(schema: string | null): Promise<void> {
    return this.enqueue(async () => {
      if (schema === this.schema) return;
      await this.confirmPending();
      this.schema = schema;
      this.apply(schema ? await this.ime.open(schema) : IME_NOT_READY);
      if (!schema) await this.ime.close();
    });
  }

  letter(letter: string): Promise<void> {
    return this.enqueue(async () => {
      if (!this.engineReady() || !ENGINE_KEY.test(letter)) {
        // The uppercase letters are displayed in the original encoding string according to the return rules, while the remaining characters are displayed in the preferred format.
        if (UPPERCASE_LETTER.test(letter)) await this.commitRawPending();
        else await this.confirmPending();
        this.host.insertText(letter);
        return;
      }
      this.apply(await this.ime.type(letter));
    });
  }

  /** Punctuation, numbers, symbols, and variants: In the group of characters, the first character is displayed on the screen, followed by the next character, in the same order as the keys. */
  text(text: string): Promise<void> {
    return this.enqueue(async () => {
      await this.confirmPending();
      this.host.insertText(text);
    });
  }

  backspace(): Promise<void> {
    return this.enqueue(async () => {
      if (this.composing) this.apply(await this.ime.backspace());
      else this.host.deleteBackward();
    });
  }

  space(): Promise<void> {
    return this.enqueue(async () => {
      if (this.composing) this.apply(await this.ime.confirm());
      else this.host.insertText(' ');
    });
  }

  /** In the group character generation, the original encoding string is displayed on the screen when returning, but the host's return action is not triggered. */
  enter(): Promise<void> {
    return this.enqueue(async () => {
      if (this.composing) this.apply(await this.ime.commitRaw());
      else this.host.performReturn();
    });
  }

  select(index: number): Promise<void> {
    return this.enqueue(async () => {
      if (this.composing) this.apply(await this.ime.select(index));
    });
  }

  page(backward: boolean): Promise<void> {
    return this.enqueue(async () => {
      if (this.composing) this.apply(await this.ime.changePage(backward));
    });
  }

  /** Ending before the keyboard and earth keys: Preferred option on the upper screen. */
  commitPending(): Promise<void> {
    return this.enqueue(() => this.confirmPending());
  }

  /** Before recording: Clear the group characters, and also remove the marked text in the host. */
  clear(): Promise<void> {
    return this.enqueue(async () => {
      if (this.composing) this.apply(await this.ime.clear());
    });
  }

  /** Host session or input field has changed: The old markers are no longer in the current host. Only the engine buffer is retained, and nothing is written to the new host. */
  abandon(): Promise<void> {
    return this.enqueue(async () => {
      this.shown = '';
      if (this.composing) this.apply(await this.ime.clear());
    });
  }

  private engineReady(): boolean {
    return this.schema !== null && this.state.ready;
  }

  private async commitRawPending(): Promise<void> {
    if (this.composing) this.apply(await this.ime.commitRaw());
  }

  private async confirmPending(): Promise<void> {
    if (!this.composing) return;
    this.apply(await this.ime.confirm());
    if (this.composing) this.apply(await this.ime.clear());
  }

  private apply(next: ImeSnapshot): void {
    this.state = next;
    const display = next.input ? next.preedit : '';
    if (display !== this.shown) {
      this.shown = display;
      this.host.setComposition(display);
    }
    if (next.commit) this.host.insertText(next.commit);
    this.onChange(next);
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task);
    // A failure of one key does not cause all subsequent keys to crash: the process continues even if an error occurs in the chain.
    this.chain = run.catch(() => undefined);
    return run;
  }
}
