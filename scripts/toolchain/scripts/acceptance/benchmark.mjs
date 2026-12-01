#!/usr/bin/env node
import { acceptanceCli } from './run.mjs';
try {
  await acceptanceCli('benchmark');
} catch (error) {
  console.error(`[pressay:verify:benchmark] ${error.message}`);
  process.exitCode = 1;
}
