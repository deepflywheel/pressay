// Create an email sender based on the DF_MAIL_* configuration of the product.
export { getMailSenderFromEnv } from './env.js';
export type { MailSenderFromEnvOptions } from './env.js';

// Delivery Contract and Errors
export { MailDeliveryError } from './runtime.js';
export type { MailSender, SendMailInput } from './runtime.js';
export type { AcceptedMailResponse } from './contract.js';
export type { CapturedMail } from './sink.js';

// Deliver unique key
export { deriveMailIdempotencyKey } from './idempotency.js';
