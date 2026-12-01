import { readFileSync } from 'node:fs';
import { privateInput } from '../../../runtime/private-inputs.mjs';

export function appleReleaseRegistry(environment = process.env) {
  const file =
    environment.PRESSAY_APPLE_RELEASE_REGISTRY ??
    privateInput('config/apple-release.json', environment);
  return file ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

export const APPLE_RELEASE_NODES = Object.freeze(
  Object.keys(appleReleaseRegistry()?.storeKeys ?? {}).sort(),
);
