import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function rememberToolchain(file, paths, probe, context = {}) {
  const stamp = JSON.stringify([
    context,
    ...paths.map((file) => {
      const real = fs.realpathSync.native(file),
        stat = fs.statSync(real, { bigint: true });
      return [
        file,
        real,
        ...['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode'].map((key) => String(stat[key])),
      ];
    }),
  ]);
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (record.stamp === stamp) return record.value;
  } catch {}
  const value = probe();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify({ stamp, value }));
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return value;
}
