// Both PR and release checks require the selected Android target.
export function mobileExecution(env = process.env) {
  const mandatory = Boolean(env.DF_PR_HEAD || env.DF_PRESSAY_RELEASE_TESTS === '1');
  return { mandatory, parallel: mandatory };
}
