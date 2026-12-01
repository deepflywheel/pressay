export class BillingWorkflowError<Code extends string = string> extends Error {
  readonly code: Code;
  readonly retryable: boolean;

  constructor(
    code: Code,
    options: { readonly retryable?: boolean; readonly cause?: unknown } = {},
  ) {
    super(
      code,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'BillingWorkflowError';
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}
