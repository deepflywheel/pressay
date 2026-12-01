import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopArtifactsRelative } from '../../../scripts/desktop-artifacts-path.mjs';

declare const __PRESSAY_DESKTOP_BUNDLE__: boolean;

const bundle = typeof __PRESSAY_DESKTOP_BUNDLE__ !== 'undefined';
// The source code is located in src/main/runtime. After compilation, this module is integrated into the Main entry point under the artifacts.
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  bundle ? '../..' : '../../..',
);
export const runtimeArtifacts = bundle ? root : path.resolve(root, desktopArtifactsRelative);
export const runtimeSource = bundle ? path.resolve(root, '../../apps/desktop') : root;
