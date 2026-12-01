#!/usr/bin/env node
/**
 * Mobile native logging gate: `os_log`/`NSLog`/`Log.*` is only allowed in DEBUG builds.
 *
 * The JavaScript side is checked by ESLint's `no-console`. There are no equivalent rules for the native side, and the cost here is higher.
 * The system's unified logs and logcat can be carried out of the user device by sysdiagnose and bugreport.
 * A diagnostic line without a gate control is an unregistered exit passage.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const mobileRoot = path.resolve(path.dirname(scriptPath), '../../../apps/mobile');
const NATIVE_ROOTS = [path.join(mobileRoot, 'ios'), path.join(mobileRoot, 'android')];
const NATIVE_EXTENSIONS = new Set(['.swift', '.m', '.mm', '.kt', '.java']);

const LOG_CALL = /\b(?:os_log|NSLog|Log\.[wdiev])\s*\(/u;
/** Swift/ObjC uses a preprocessor, while Kotlin uses compile-time constants; both are completely eliminated in the Release build. */
const GATE_OPEN = /^#if\s+DEBUG\b/u;
const GATE_CLOSE = /^#endif\b/u;
const KOTLIN_GATE = /BuildConfig\.DEBUG/u;

function nativeFiles(directory) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      // Pods and build artifacts are not part of our source code.
      return entry.name === 'Pods' || entry.name === 'build' ? [] : nativeFiles(full);
    }
    return NATIVE_EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
  });
}

const offenders = [];
let scanned = 0;

for (const root of NATIVE_ROOTS) {
  for (const file of nativeFiles(root)) {
    scanned += 1;
    let depth = 0;
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      const trimmed = line.trim();
      if (GATE_OPEN.test(trimmed) || KOTLIN_GATE.test(trimmed)) depth += 1;
      else if (GATE_CLOSE.test(trimmed) && depth > 0) depth -= 1;
      if (trimmed.startsWith('*') || trimmed.startsWith('//')) continue;
      if (LOG_CALL.test(line) && depth === 0) {
        offenders.push(`${path.relative(mobileRoot, file)}:${String(index + 1)}`);
      }
    }
  }
}

if (scanned === 0) {
  process.stderr.write('原生日志门控检查没有扫到任何源文件，判据不可信\n');
  process.exit(1);
}

if (offenders.length > 0) {
  process.stderr.write(
    '原生日志未门控（Release 构建会输出到系统日志）：\n' +
      `${offenders.map((line) => `  - ${line}`).join('\n')}\n` +
      '用 #if DEBUG（Swift/ObjC）或 PressayDevLog（Kotlin）包住。\n',
  );
  process.exit(1);
}

process.stdout.write(`原生日志门控通过：扫描 ${String(scanned)} 个原生源文件。\n`);
