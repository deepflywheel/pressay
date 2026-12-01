import type { ChildProcess } from 'node:child_process';

export interface InjectionTarget {
  process(): ChildProcess;
  close(): Promise<void>;
  diagnostics(): {
    pid: number | undefined;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    events: readonly { at: number; name: string }[];
    stderr: string;
  };
  windowState(): Promise<{
    hidden: boolean;
    visible: boolean;
    focused: boolean;
    inspectorActive: boolean;
    debuggingActive: boolean;
    spellcheckEnabled: boolean;
    suspensionBlocked: boolean;
  }>;
  showInactive(): Promise<void>;
  focus(): Promise<void>;
  focusEditor(): Promise<boolean>;
  readInput(): Promise<string>;
  resetInput(focusFlip: boolean): Promise<boolean>;
  setFocusFlip(value: boolean): Promise<void>;
  beginBusy(): Promise<{ entered: boolean; focused: boolean; enteredAt: number }>;
  readClipboard(): Promise<string>;
  writeClipboard(value: string): Promise<void>;
}
export function launchInjectionTarget(directory: string): Promise<InjectionTarget>;
