import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function releaseLinks(root) {
  const links = {};
  const canonicalRoot = realpathSync(root);
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const file = path.join(directory, name);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) {
        const target = readlinkSync(file);
        const resolved = realpathSync(file);
        if (
          path.isAbsolute(target) ||
          (resolved !== canonicalRoot && !resolved.startsWith(canonicalRoot + path.sep))
        ) {
          throw new Error(`release 符号链接越界：${path.relative(root, file)}`);
        }
        links[path.relative(root, file)] = target;
      } else if (stat.isDirectory()) visit(file);
    }
  };
  visit(root);
  return links;
}

export function writeReleaseLinks(root) {
  writeFileSync(path.join(root, 'links.json'), JSON.stringify(releaseLinks(root), null, 2) + '\n');
}

export function verifyReleaseLinks(root) {
  const registry = path.join(root, 'links.json');
  if (!existsSync(registry)) return; // Existing release is still verified using the original checksum format.
  assert.deepEqual(
    releaseLinks(root),
    JSON.parse(readFileSync(registry, 'utf8')),
    'release 符号链接与登记不一致',
  );
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  verifyReleaseLinks(path.resolve(process.argv[2] ?? '.'));
}
