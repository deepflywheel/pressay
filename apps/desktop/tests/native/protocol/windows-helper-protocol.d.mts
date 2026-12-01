import type { ChildProcess } from 'node:child_process';
import type { HelperProtocolSubject } from './helper-protocol-cases.mjs';

export declare function assertProbeTargetReady(context: unknown, pid: number): string;
export declare function assertProbeBusyPaste(trace: unknown, pid: number): void;
export declare function assertProbeBusyAcknowledgement(ack: unknown, pid: number): void;

export declare function probeBusyTrace(
  trace: unknown,
  pid: number,
):
  | { available: false }
  | {
      available: true;
      pid: number;
      entered: boolean | null;
      active: boolean | null;
      focused: boolean | null;
      resumed: boolean | null;
      elapsedMs: number | null;
      readCompletedMs: number | null;
      keys: Array<{
        key: string | null;
        control: boolean | null;
        alt: boolean | null;
        shift: boolean | null;
        resumed: boolean | null;
        elapsedMs: number | null;
        queuedMs: number | null;
      }>;
    };

export declare function protocolSubject(
  request: (command: string, payload?: Record<string, unknown>) => Promise<Record<string, unknown>>,
): HelperProtocolSubject;

export declare function waitForProbeTarget(
  target: ChildProcess,
  readyPath: string,
  label: string,
): Promise<void>;
