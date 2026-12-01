/**
 * stdio pipe protection.
 *
 * The production Main does not output to stdio, but its stdout/stderr may inherit from the parent process that started it.
 * Scripts, launcher, terminal pipes. These pipes are terminated as soon as the parent process exits; any subsequent console writes by any library
 * The EPIPE will fail. The error of the stream has no listener, resulting in a Main uncaught exception: error dialog box appears, main process freezes.
 * Shortcut keys are malfunctioning. If the writing fails, it must be discarded—there is no other place to report it, and it is not worth stopping the product for this reason.
 */
const guarded = new WeakSet<NodeJS.EventEmitter>();

function discard(): void {
  // Pipe broken, handle invalid: stdio is unwriteable, discard it.
}

export function guardStdio(
  streams: readonly NodeJS.EventEmitter[] = [process.stdout, process.stderr],
): void {
  for (const stream of streams) {
    if (guarded.has(stream)) continue;
    stream.on('error', discard);
    guarded.add(stream);
  }
}
