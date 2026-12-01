export interface WindowsHostSessionLike {
  readonly label: string;
  run(
    script: string,
    options?: {
      readonly label?: string;
      readonly timeoutMs?: number;
      readonly marker?: string | null;
    },
  ): Promise<{ readonly stdout: string; readonly stderr: string; readonly output: string }>;
}

export interface BundledSignTool {
  readonly signTool: string;
  readonly directory: string;
}

export interface SelectedSignTool {
  readonly source: 'host' | 'bundled';
  readonly hostSignTool: string | null;
  readonly bundledDirectory: string | null;
  setupLines(stagedToolDirectory: string): readonly string[];
}

export function hostSignToolDiscoveryScript(): string;
export function parseHostSignTool(output: string): string | null;
export function discoverHostSignTool(session: WindowsHostSessionLike): Promise<string | null>;
export function resolveBundledSignTool(packager?: unknown): Promise<BundledSignTool>;
export function selectWindowsSignTool(
  session: WindowsHostSessionLike,
  packager?: unknown,
): Promise<SelectedSignTool>;
