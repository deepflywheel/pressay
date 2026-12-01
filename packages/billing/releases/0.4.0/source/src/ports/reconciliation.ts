export interface LeasedBillingClaim {
  readonly leaseToken: string;
}

export interface ReconciliationClaimInput {
  readonly leaseToken: string;
  readonly now: Date;
  readonly leaseExpiresAt: Date;
  readonly limit: number;
}

export interface ReconciliationClaimPort<Claim extends LeasedBillingClaim> {
  claim(input: ReconciliationClaimInput): Promise<readonly Claim[]>;
  release(claim: Claim): Promise<void>;
}

export interface ReconciliationProcessorPort<Claim> {
  reconcile(
    claim: Claim,
    now: Date,
  ): Promise<'complete' | 'retry'>;
}

export interface ReconciliationRunner {
  isHealthy(): boolean;
  stop(): Promise<void>;
}
