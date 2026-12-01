import type { DeliverMail } from './provider.js';

export interface CapturedMail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  readonly capturedAt: Date;
}

const SINK_CAPACITY = 100;

export function isProductionRuntime(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env['NODE_ENV']?.trim().toLowerCase() === 'production';
}

function isTestRuntime(env: Record<string, string | undefined> = process.env): boolean {
  return (
    env['NODE_ENV']?.trim().toLowerCase() === 'test' ||
    Boolean(env['VITEST']) ||
    Boolean(env['JEST_WORKER_ID'])
  );
}

export function createSinkDelivery(): {
  readonly deliver: DeliverMail;
  readonly captured: readonly CapturedMail[];
} {
  const captured: CapturedMail[] = [];
  const deliver: DeliverMail = (_binding, body) => {
    captured.push({
      to: body.to,
      subject: body.subject,
      text: body.text,
      ...(body.html ? { html: body.html } : {}),
      capturedAt: new Date(),
    });
    if (captured.length > SINK_CAPACITY) {
      captured.splice(0, captured.length - SINK_CAPACITY);
    }
    // The sink mode email never leaves the local machine, and the verification code is only valid for local instances; direct contact with the developer is required.
    // Eliminate any code extraction steps. Test run is silent, and the actual delivery path never passes through here.
    if (!isTestRuntime()) {
      console.log(`\n[DF MAIL SINK] to=${body.to}\nsubject: ${body.subject}\n${body.text}\n`);
    }
    return Promise.resolve();
  };
  return { deliver, captured };
}
