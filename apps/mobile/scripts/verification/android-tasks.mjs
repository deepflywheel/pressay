export const unitTasks = [':app:testDebugUnitTest', ':app:verifyReleaseSigningGuard'];

// A scoped PR or daily emulator run installs one architecture. Full CI and
// distribution keep the project's four-ABI default.
export function instrumentationArchitectures(abi, env) {
  if (
    env.DF_PRESSAY_FULL_CHECKS === '1' ||
    !(env.DF_PRESSAY_DAILY_MOBILE === '1' || (env.DF_PR_HEAD && env.DF_PRESSAY_PR_MOBILE_PLATFORMS))
  )
    return [];
  if (!['arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'].includes(abi))
    throw new Error('Unsupported emulator ABI');
  return ['-PreactNativeArchitectures=' + abi];
}
