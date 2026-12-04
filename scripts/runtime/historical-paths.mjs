import path from 'node:path';

export function historicalPaths(environment = process.env) {
  const settings = JSON.parse(environment.DF_PRESSAY_HISTORICAL_PATHS ?? '{}');
  return {
    codeRoots: ['code', ...(settings.codeRoots ?? [])],
    documentRoot: settings.documentRoot ?? '',
    documentRef: settings.documentRef,
    regressionRef: settings.regressionRef,
    splitRef: settings.splitRef,
    splitRoot: settings.splitRoot,
  };
}

export function historicalDocumentPath(file) {
  return path.posix.join(historicalPaths().documentRoot, file);
}

export function canonicalHistoricalCodePath(file) {
  const prefix = historicalPaths().codeRoots.find((root) => file.startsWith(`${root}/`));
  return prefix ? file.slice(prefix.length + 1) : file;
}
