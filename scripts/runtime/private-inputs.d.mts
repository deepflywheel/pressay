type Environment = Record<string, string | undefined>;
export function privateInputRelativePath(relativePath: string, environment?: Environment): string;
export function privateInputLogicalPath(relativePath: string, environment?: Environment): string;
export function privateInput(relativePath: string, environment?: Environment): string | undefined;
export function privateEnvironmentFile(
  app: string,
  stage: string,
  environment?: Environment,
): string | undefined;
export function publicEnvironmentFile(app: string, stage: string): string;
