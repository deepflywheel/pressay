import { join } from 'node:path';

import { privateInput } from '../../../scripts/runtime/private-inputs.mjs';

const root = privateInput('contracts');
export const hasContractDocuments = root !== undefined;

export function contractDocumentPath(...parts) {
  if (root === undefined) {
    throw new Error('Set DF_PRESSAY_PRIVATE_ROOT to run document conformance tests.');
  }
  return join(root, ...parts);
}
