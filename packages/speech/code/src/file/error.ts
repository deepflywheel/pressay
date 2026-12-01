export type SpeechFileCreateOutcome = 'not_submitted' | 'rejected' | 'unknown';
export type SpeechFileErrorCode =
  | 'invalid_config'
  | 'invalid_input'
  | 'unauthorized'
  | 'rate_limited'
  | 'unavailable'
  | 'create_unknown'
  | 'invalid_response';

/** Without vendor text or credentials; retryable does not indicate that a payment request can be resubmitted. */
export class SpeechFileError extends Error {
  constructor(
    readonly code: SpeechFileErrorCode,
    message: string,
    readonly retryable: boolean,
    /** This submission describes only this instance; if it is missing, it cannot be inferred as not submitted. */
    readonly createOutcome?: SpeechFileCreateOutcome,
  ) {
    super(message);
    this.name = 'SpeechFileError';
  }
}
