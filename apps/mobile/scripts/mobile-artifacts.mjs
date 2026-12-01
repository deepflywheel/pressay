import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';

export const mobileArtifacts = path.resolve(import.meta.dirname, '../../../artifacts/mobile');
export const androidGradleOutputs = path.join(mobileArtifacts, 'android/gradle/app/outputs');
export const androidQaApk = path.join(
  androidGradleOutputs,
  'apk/productionQa/app-productionQa.apk',
);
export const recordingCodecBuild = path.join(mobileArtifacts, 'recording-codec');

export function createMobileBuildDirectory(prefix) {
  const directory = path.join(mobileArtifacts, 'build-tmp');
  mkdirSync(directory, { recursive: true });
  return mkdtempSync(path.join(directory, prefix));
}
