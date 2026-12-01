import { contractDocumentPath } from '../../packages/contracts/testing/documentation.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function loadContractDocuments<T>(
  section: 'api' | 'entities',
  parse: (text: string, source: string) => T,
): { documents: { file: string; document: T }[]; parseErrors: string[] } {
  const documents: { file: string; document: T }[] = [];
  const parseErrors: string[] = [];
  const directory = contractDocumentPath(section);
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.md') || file === 'README.md') continue;
    try {
      const document = parse(readFileSync(join(directory, file), 'utf8'), `${section}/${file}`);
      documents.push({ file, document });
    } catch (error) {
      parseErrors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { documents, parseErrors };
}
