export type FinancialSettlementCommitResult =
  | 'processed'
  | 'duplicate'
  | 'rejected';

export class FinancialSettlementError extends Error {
  readonly reason: 'reference_mismatch' | 'commit_rejected';

  constructor(reason: 'reference_mismatch' | 'commit_rejected') {
    super(`financial settlement ${reason}`);
    this.name = 'FinancialSettlementError';
    this.reason = reason;
  }
}

export async function settleFinancialObservation<Context, Observation>(input: {
  readonly context: Context;
  readonly observation: Observation;
  readonly referenceOfContext: (context: Context) => string;
  readonly referenceOfObservation: (observation: Observation) => string;
  readonly commit: (
    context: Context,
    observation: Observation,
  ) => Promise<FinancialSettlementCommitResult>;
}): Promise<Exclude<FinancialSettlementCommitResult, 'rejected'>> {
  const contextReference = input.referenceOfContext(input.context);
  const observationReference = input.referenceOfObservation(input.observation);
  if (
    contextReference.length === 0 ||
    observationReference.length === 0 ||
    contextReference !== observationReference
  ) {
    throw new FinancialSettlementError('reference_mismatch');
  }
  const result = await input.commit(input.context, input.observation);
  if (result === 'rejected') {
    throw new FinancialSettlementError('commit_rejected');
  }
  return result;
}
