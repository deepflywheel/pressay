#!/usr/bin/env node
import { acceptanceCli } from './run.mjs';
try {
  await acceptanceCli('release');
} catch (error) {
  console.error(`[pressay:verify:release] ${error.message}`);
  process.exitCode = 1;
}
