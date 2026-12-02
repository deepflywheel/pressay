const legacyNames: Readonly<Record<string, string>> = {
  PRESSAY_AUTH_ADMIN_EMAIL_ALLOWLIST: 'AUTH_ADMIN_EMAIL_ALLOWLIST',
  PRESSAY_AUTH_SESSION_SIGNING_KEY: 'AUTH_SESSION_SIGNING_KEY',
  PRESSAY_AUTH_SESSION_TTL_SECONDS: 'AUTH_SESSION_TTL_SECONDS',
  PRESSAY_CORS_ALLOWED_ORIGINS: 'CORS_ALLOWED_ORIGINS',
  PRESSAY_REALM: 'DF_REALM',
  PRESSAY_CLOUDFRONT_ORIGIN_VERIFY_KEY: 'DF_CLOUDFRONT_ORIGIN_VERIFY_KEY',
  PRESSAY_STORE_BILLING_APPLE_ENABLED: 'PRESSAY_APPLE_IAP_ENABLED',
  PRESSAY_STORE_BILLING_GOOGLE_PLAY_ENABLED: 'PRESSAY_GOOGLE_PLAY_BILLING_ENABLED',
  PRESSAY_STORE_BILLING_GOOGLE_PLAY_PACKAGE_NAME: 'PRESSAY_GOOGLE_PLAY_PACKAGE_NAME',
  PRESSAY_STORE_REVIEW_IOS_EMAIL: 'PRESSAY_IOS_REVIEW_EMAIL',
  PRESSAY_STORE_REVIEW_IOS_OTP: 'PRESSAY_IOS_REVIEW_OTP',
  PRESSAY_STORE_REVIEW_GOOGLE_PLAY_EMAIL: 'PRESSAY_PLAY_REVIEW_EMAIL',
  PRESSAY_STORE_REVIEW_GOOGLE_PLAY_OTP: 'PRESSAY_PLAY_REVIEW_OTP',
};

const providerNamespace =
  /^(?:LLM_|MAIL_|FEEDBACK_|VENDOR_WATCH_|SPEECH_(?:FILE_|SONIOX_|BAILIAN_|TIMEOUT_))/u;
const oauthNamespace = /^(?:APPLE|GOOGLE)_/u;
const fixedBindingKeys = new Set([
  'DF_LLM_FULL_RACE_BAILIAN_PROVIDER',
  'DF_SPEECH_FILE_PROVIDER',
  'DF_SPEECH_FILE_MODEL',
  'DF_SPEECH_FILE_REGION',
]);

export function legacyServerEnvironmentName(name: string): string | undefined {
  if (Object.hasOwn(legacyNames, name)) return legacyNames[name];
  if (name === 'PRESSAY_LLM_FALLBACK_REGION') return undefined;
  if (name.startsWith('PRESSAY_AUTH_') && oauthNamespace.test(name.slice('PRESSAY_AUTH_'.length))) {
    return name.replace('PRESSAY_AUTH_', 'DF_');
  }
  if (name.startsWith('PRESSAY_') && providerNamespace.test(name.slice('PRESSAY_'.length))) {
    return name.replace('PRESSAY_', 'DF_');
  }
  return undefined;
}

export function canonicalServerEnvironmentName(name: string): string | undefined {
  const declared = Object.entries(legacyNames).find(([, legacy]) => name === legacy)?.[0];
  if (declared) return declared;
  if (!name.startsWith('DF_') || name === 'DF_LLM_FALLBACK_REGION') return undefined;
  const setting = name.slice('DF_'.length);
  if (oauthNamespace.test(setting)) return `PRESSAY_AUTH_${setting}`;
  if (providerNamespace.test(setting)) return `PRESSAY_${setting}`;
  return undefined;
}

/** Translate public settings into the keys used by existing parsers and provider packages. */
export function readServerEnvironment(input: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const environment = { ...input };
  for (const [name, value] of Object.entries(input)) {
    const legacy = legacyServerEnvironmentName(name);
    if (fixedBindingKeys.has(legacy ?? name)) {
      delete environment[name];
      continue;
    }
    if (value === undefined || !legacy) continue;
    if (input[legacy] !== undefined && input[legacy] !== value) {
      throw new Error(`Conflicting environment variables: ${name} and ${legacy}`);
    }
    environment[legacy] = value;
    delete environment[name];
  }
  return environment;
}
