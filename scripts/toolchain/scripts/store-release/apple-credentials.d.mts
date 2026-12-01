export function resolveAppleReleaseCredentials(
  profileName: 'app-store' | 'notarization',
  options?: { readonly nodeId?: string | null },
): {
  source: string;
  env: Record<string, string>;
  notaryArgs: string[];
};
