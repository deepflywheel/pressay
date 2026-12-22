// Full CI and PRs require a live Android target. Daily verification can
// still run the unit suite when instrumentation is unavailable.
export function mobileExecution(env = process.env) {
  const mandatory = Boolean(env.DF_PR_HEAD || env.DF_PRESSAY_FULL_CHECKS === '1');
  return { mandatory, parallel: mandatory || env.DF_PRESSAY_DAILY_MOBILE === '1' };
}
