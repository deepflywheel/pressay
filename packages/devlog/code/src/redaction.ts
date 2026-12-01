/**
 * The fact that the Allowlist syntax is owned by @deepflywheel/diagnostics; here, the compatible name is re-exported.
 * The regex tool below the file is a legacy aid for the old free text product logs, and serves only within the DevLog trust domain.
 * Common product logs (such as Pino) do not belong to the kernel and are not any canonical security proofs.
 */
import { summarizeDiagnosticsUrl } from '@deepflywheel/diagnostics';

export {
  isControlledDiagnosticsString as isControlledDevlogString,
  isSafeDiagnosticsAttributes as isSafeDevlogAttributes,
  isSensitiveDiagnosticsKey as isSensitiveDevlogKey,
  sanitizeDiagnosticsAttribute as sanitizeDevlogAttribute,
  sanitizeDiagnosticsAttributes as sanitizeDevlogAttributes,
  sanitizeDiagnosticsValue as sanitizeDevlogValue,
  summarizeDiagnosticsUrl as summarizeDevlogUrl,
} from '@deepflywheel/diagnostics';

/** Kept for product-log adapters; canonical attributes omit unsafe values. */
export const DEVLOG_REDACTED_VALUE = '[REDACTED]';

/** Product-log utility only; canonical msg/attributes never depend on regex redaction. */
export function redactInlineSensitiveText(value: string): string {
  return value
    .replace(
      /\bhttps?:\/\/[^\s"'<>]+/gi,
      (rawUrl) => summarizeDiagnosticsUrl(rawUrl) ?? '[redacted-url]',
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/\b1[3-9]\d{9}\b/g, '[redacted-phone]')
    .replace(
      /\b(authorization|token|secret|password|passcode|api[_-]?key)=?[:\s]*[^\s,;]+/gi,
      '$1=[REDACTED]',
    )
    .replace(
      /\b(verification[_\s.-]*code|sms[_\s.-]*code|auth[_\s.-]*code|otp)\b\s*[:=]\s*[^\s,;]+/gi,
      '$1=[REDACTED]',
    );
}

/** Defense in depth for Pino; canonical records are already fail-closed. */
export const DEVLOG_REDACT_PATHS = [
  '*.authorization',
  '*.cookie',
  '*.token',
  '*.secret',
  '*.password',
  '*.passcode',
  '*.otp',
  '*.api_key',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers.set-cookie',
  'attributes.authorization',
  'attributes.cookie',
  'attributes.token',
  'attributes.password',
  'attributes.secret',
];
