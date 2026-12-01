import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { androidEnv as resolveAndroidEnvironment } from '../../../scripts/toolchain/scripts/platform-testing/android-toolchain.mjs';

export const androidProjectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const androidRequirements = () => ({
  sourceAvd: process.env.PRESSAY_ANDROID_AVD?.trim() || 'Pressay_API_35',
  supportedJavaMajors: [17, 21],
});
export const androidEnv = () => resolveAndroidEnvironment(androidRequirements());
