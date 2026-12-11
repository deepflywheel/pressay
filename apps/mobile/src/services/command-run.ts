/**
 * The instruction a command run executes, with the same rule on every client: the client's stable transcript of
 * the run (the whole-file transcript when file recognition won), falling back to the server's final text only when
 * the client has none. An empty result means no instruction was heard.
 */
export function commandInstructionOf(result: {
  readonly transcript?: string;
  readonly refinedText: string;
}): string {
  return result.transcript?.trim() || result.refinedText.trim();
}

/**
 * The phase a keyboard run reports while its voice run moves on. A command run's voice run succeeds once the
 * instruction is transcribed, but the writing request is still running: keep reporting `refining` until the
 * command result or failure settles the run, so the keyboard and picture-in-picture stay in processing.
 */
export function keyboardRunReportedPhase<Phase extends string>(
  runMode: string,
  phase: Phase,
): Phase | 'refining' {
  return runMode === 'command' && phase === 'succeeded' ? 'refining' : phase;
}
