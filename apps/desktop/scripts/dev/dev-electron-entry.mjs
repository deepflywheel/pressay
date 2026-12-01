#!/usr/bin/env node

import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

// To distinguish from running crashes: Start failure waits for the next build, does not loop to open bad artifacts.
export const DEV_STARTUP_FAILURE = 78;
export const DEV_STARTUP_FAILURE_MESSAGE = 'pressay-dev-startup-failed';

const execFileAsync = promisify(execFile);

/** Only parsing, not executing the Electron module; the caller has not closed the old instance when the failure occurs. */
export async function validateDevMain(entry) {
  await execFileAsync(process.execPath, ['--check', entry]);
}

async function run() {
  try {
    const entry = process.argv[2];
    if (!entry) throw new Error('缺少 Development 主模块路径');
    // Retain the original argv format, including the main entry used in Windows development.
    process.argv.splice(1, 1);
    // Must dynamically import and wait: Static import parsing failed before this entry could be captured.
    await import(pathToFileURL(path.resolve(entry)).href);
  } catch (error) {
    process.stderr.write(
      `[pressay-dev] 主模块加载失败，等待下一次构建：\n${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exit(DEV_STARTUP_FAILURE);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await run();
