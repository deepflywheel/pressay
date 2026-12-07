let source;

export function registerAcceptanceSnapshotSource(readSnapshot) {
  source = readSnapshot;
}

export function acceptanceSnapshot(ref) {
  return source?.(ref) ?? null;
}
