export default function plan({ withEnv }, { stream = false } = {}) {
  // The public dev scripts own the matrix. Launch its worker directly to avoid re-entry.
  return [
    withEnv('pressay', 'server', [
      process.execPath,
      'scripts/runtime/run-local.mjs',
      '--script',
      stream ? 'dev:stream' : 'dev',
    ]),
  ];
}
