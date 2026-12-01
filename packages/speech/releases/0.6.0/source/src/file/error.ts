export type SpeechFileCreateOutcome = 'not_submitted' | 'rejected' | 'unknown';
export type SpeechFileErrorCode =
  | 'invalid_config' | 'invalid_input' | 'unauthorized' | 'rate_limited'
  | 'unavailable' | 'create_unknown' | 'invalid_response';

/** 不带供应商正文或凭据；retryable 不表示可以重发付费请求。 */
export class SpeechFileError extends Error {
  constructor(
    readonly code: SpeechFileErrorCode,
    message: string,
    readonly retryable: boolean,
    /** 仅描述此次提交；缺失时不得推断未提交。 */
    readonly createOutcome?: SpeechFileCreateOutcome,
  ) {
    super(message);
    this.name = 'SpeechFileError';
  }
}
