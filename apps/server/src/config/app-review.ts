// One pair per store. HarmonyOS has no legacy alias, so its public names are read directly.
const reviewAccounts = [
  ['PRESSAY_IOS_REVIEW_EMAIL', 'PRESSAY_IOS_REVIEW_OTP'],
  ['PRESSAY_PLAY_REVIEW_EMAIL', 'PRESSAY_PLAY_REVIEW_OTP'],
  ['PRESSAY_STORE_REVIEW_HARMONYOS_EMAIL', 'PRESSAY_STORE_REVIEW_HARMONYOS_OTP'],
] as const;

/** A single identity mapping for login, store accounting, and entitlement inquiries. */
export function loadReviewAccounts(input: NodeJS.ProcessEnv): ReadonlyMap<string, string> {
  const accounts = new Map<string, string>();
  const staging = [input.DF_ENVIRONMENT, input.RUN_MODE].some(
    (value) => value?.toLowerCase() === 'staging',
  );
  if (input.NODE_ENV !== 'production' || staging) return accounts;
  if (
    !reviewAccounts.some(([email, otp]) => input[email] !== undefined || input[otp] !== undefined)
  )
    return accounts;

  for (const [emailVariable, otpVariable] of reviewAccounts) {
    const email = input[emailVariable]?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email))
      throw new Error(`${emailVariable} 必须配置为有效邮箱地址`);
    if (accounts.has(email)) throw new Error('各商店审核邮箱必须互不相同');
    const otp = input[otpVariable];
    if (!otp || !/^\d{6}$/u.test(otp)) throw new Error(`${otpVariable} 必须配置为六位数字`);
    accounts.set(email, otp);
  }
  if (new Set(accounts.values()).size !== accounts.size)
    throw new Error('各商店审核验证码必须互不相同');
  return accounts;
}
