export interface CodecSourceArchive {
  readonly url: string;
  readonly sha256: string;
}

export function codecArchiveDirectory(desktopRoot: string): string;

export function windowsCodecToolchain(options?: {
  execute?: (command: string, args: string[], options: { encoding: 'utf8' }) => string;
  environment?: Record<string, string | undefined>;
}): { cmake: string; generator: string; installationPath: string };

export function prepareCodecArchives(
  sources: Record<string, CodecSourceArchive>,
  directory: string,
  options?: { curl?: string; root?: string; legacyDirectories?: string[] },
): Promise<void>;
