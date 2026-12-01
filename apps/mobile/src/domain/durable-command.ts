/** Multiple typed commands share one projection; the entire persist/rollback/completion process must be executed serially. */
export class SerialCommandQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const current = this.tail.then(operation);
    this.tail = current.then(
      () => undefined,
      () => undefined,
    );
    return current;
  }
}
