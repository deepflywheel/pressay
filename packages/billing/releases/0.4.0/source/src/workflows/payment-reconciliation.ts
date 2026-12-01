export type PaymentObservationStatus =
  | 'succeeded'
  | 'not_found'
  | 'not_paid'
  | 'user_paying'
  | 'closed'
  | 'revoked'
  | 'failed';

export class PaymentReconciliationError extends Error {
  constructor(options: { readonly cause?: unknown } = {}) {
    super(
      'payment reconciliation failed',
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'PaymentReconciliationError';
  }
}

export async function reconcilePendingPayment<Context, Observation>(input: {
  readonly context: Context;
  readonly now: Date;
  readonly isPending: (context: Context) => boolean;
  readonly expiresAt: (context: Context) => Date;
  readonly referenceOfContext: (context: Context) => string;
  readonly query: (reference: string) => Promise<Observation>;
  readonly close: (reference: string) => Promise<void>;
  readonly statusOf: (observation: Observation) => PaymentObservationStatus;
  readonly referenceOfObservation: (observation: Observation) => string;
  readonly settle: (
    context: Context,
    observation: Observation,
    now: Date,
  ) => Promise<void>;
  readonly expire: (context: Context, now: Date) => Promise<void>;
}): Promise<'complete' | 'retry'> {
  if (!input.isPending(input.context)) return 'complete';
  const expired = input.expiresAt(input.context).getTime() <= input.now.getTime();
  const reference = input.referenceOfContext(input.context);
  const query = async (): Promise<Observation> => {
    try {
      const observation = await input.query(reference);
      if (input.referenceOfObservation(observation) !== reference) {
        throw new PaymentReconciliationError();
      }
      return observation;
    } catch (error) {
      if (error instanceof PaymentReconciliationError) throw error;
      throw new PaymentReconciliationError({ cause: error });
    }
  };
  let observation = await query();
  let status = input.statusOf(observation);
  if (status === 'succeeded') {
    await input.settle(input.context, observation, input.now);
    return 'complete';
  }
  if (status === 'failed') throw new PaymentReconciliationError();
  if (
    !expired &&
    (status === 'user_paying' ||
      status === 'not_paid' ||
      status === 'not_found')
  ) {
    return 'retry';
  }
  if (
    status === 'user_paying' ||
    status === 'not_paid' ||
    status === 'not_found'
  ) {
    try {
      await input.close(reference);
    } catch {
      observation = await query();
      status = input.statusOf(observation);
      if (status === 'succeeded') {
        await input.settle(input.context, observation, input.now);
        return 'complete';
      }
      if (status !== 'closed' && status !== 'revoked') {
        throw new PaymentReconciliationError();
      }
    }
  }
  await input.expire(input.context, input.now);
  return 'complete';
}
