/**
 * Type declaration of `helper-protocol-cases.mjs`.
 * The test case ontology must be runnable in JS: The Windows client does not have a repository, nor does it have Vitest or TypeScript.
 */

/** Three-sided implementation of a helper operation surface that satisfies all conditions; the actual NativeHelper directly conforms to it. */
export interface HelperProtocolSubject {
  permissions(): Promise<
    Record<string, unknown> & {
      accessibility: unknown;
      microphone: unknown;
      keyMonitorRunning: unknown;
    }
  >;
  startKeyMonitor(): Promise<boolean>;
  stopKeyMonitor(): Promise<void>;
  configureKeyMonitor(capturedBindings: readonly (readonly string[])[]): Promise<void>;
  setKeyCaptureMode(enabled: boolean): Promise<void>;
  resetKeys(): Promise<void>;
  dictationContext(
    phase: 'input' | 'visible' | 'related',
    expectedTargetId: string,
  ): Promise<unknown>;
  focusContext(): Promise<Record<string, unknown>>;
  selectedText(): Promise<string | null>;
  fieldContext(expectedTargetId: string): Promise<{
    readable: boolean;
    reason: string | null;
    fullFieldContent: string;
    cursorOffset: number | null;
  } | null>;
  setReturnObservation(enabled: boolean): Promise<void>;
  anchorBounds(query: {
    pid?: number;
    excludePid?: number;
  }): Promise<{ found: true; bounds: Record<string, number> } | { found: false }>;
  watchSystemBar(display: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): Promise<{ occupied: boolean; top: number | null } | null>;
  insertText(
    text: string,
    options?: { expectedTargetId?: string; requireEmptySelection?: boolean },
  ): Promise<{ inserted: boolean; reason: string | null }>;
}

export interface HelperProtocolCase {
  readonly name: string;
  run(helper: HelperProtocolSubject): Promise<void>;
}

export declare const IMPOSSIBLE_TARGET_ID: string;
export declare const HELPER_PROTOCOL_CASES: readonly HelperProtocolCase[];
