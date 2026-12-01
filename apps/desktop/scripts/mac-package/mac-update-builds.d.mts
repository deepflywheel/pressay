export interface MacUpdateBuildCommand {
  phase: string;
  command: string;
  args: string[];
  options?: { cwd?: string; env?: NodeJS.ProcessEnv };
}
export function runMacUpdateBuilds(
  commands: MacUpdateBuildCommand[],
  options?: { concurrency?: 1 | 2 },
): Promise<void>;
