export function copyElectronAppBundle(source: string, target: string): void;
export function configureShellActivation(
  plistPath: string,
  profileName: 'development' | 'e2e',
): void;
export function prepareElectronShell(profileName: string): string;
