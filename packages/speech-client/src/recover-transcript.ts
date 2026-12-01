interface RecoverySnapshot {
  readonly formattedText: string;
  readonly acceptedRawChars: number;
  readonly rest?: string;
}

/** Only complete the snapshot with the missing stable tail on the local machine, while retaining the still valid ASR temporary results. */
export function recoverTranscript(
  stableText: string,
  pendingText: string,
  snapshot?: RecoverySnapshot,
): string {
  if (!snapshot) return stableText + pendingText;
  const stableTail = stableText.slice(snapshot.acceptedRawChars);
  const tail = snapshot.rest?.startsWith(stableTail) ? snapshot.rest : stableTail;
  return snapshot.formattedText + tail + pendingText;
}
