export function timeBuildPhase<T>(phase: string, action: () => T): T;
export function timeBuildPhaseAsync<T>(phase: string, action: () => Promise<T>): Promise<T>;
