export type EntitlementActivationAttentionReason =
  | 'financial_mismatch'
  | 'no_matching_purchase'
  | 'ambiguous_purchase'
  | 'identity_mismatch'
  | 'catalog_mismatch';

export interface EntitlementActivationEvidence<Candidate> {
  readonly waiting: boolean;
  readonly preconditionFailure?: EntitlementActivationAttentionReason;
  readonly candidates: readonly Candidate[];
}

export type EntitlementActivationDecision<Candidate> =
  | { readonly kind: 'wait' }
  | {
      readonly kind: 'attention';
      readonly reason: EntitlementActivationAttentionReason;
    }
  | { readonly kind: 'grant'; readonly candidate: Candidate };

export class EntitlementActivationError extends Error {
  constructor() {
    super('entitlement activation commit rejected');
    this.name = 'EntitlementActivationError';
  }
}

export function decideEntitlementActivation<Candidate>(
  evidence: EntitlementActivationEvidence<Candidate>,
): EntitlementActivationDecision<Candidate> {
  if (evidence.waiting) return { kind: 'wait' };
  if (evidence.preconditionFailure !== undefined) {
    return { kind: 'attention', reason: evidence.preconditionFailure };
  }
  if (evidence.candidates.length === 0) {
    return { kind: 'attention', reason: 'no_matching_purchase' };
  }
  if (evidence.candidates.length > 1) {
    return { kind: 'attention', reason: 'ambiguous_purchase' };
  }
  return { kind: 'grant', candidate: evidence.candidates[0]! };
}

export async function convergeEntitlementActivation<Candidate>(input: {
  readonly prepare?: () => Promise<void>;
  readonly observe: () => Promise<EntitlementActivationEvidence<Candidate>>;
  readonly markAttention: (
    reason: EntitlementActivationAttentionReason,
  ) => Promise<void>;
  readonly commit: (
    candidate: Candidate,
  ) => Promise<'processed' | 'duplicate' | 'rejected'>;
}): Promise<'complete' | 'retry'> {
  await input.prepare?.();
  const decision = decideEntitlementActivation(await input.observe());
  if (decision.kind === 'wait') return 'retry';
  if (decision.kind === 'attention') {
    await input.markAttention(decision.reason);
    return 'retry';
  }
  const result = await input.commit(decision.candidate);
  if (result === 'rejected') throw new EntitlementActivationError();
  return 'complete';
}
