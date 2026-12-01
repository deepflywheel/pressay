import fs from 'node:fs';
import path from 'node:path';
// The company checks the candidate evidence delivered from external sources for this product; the product release only reads from its own archives.
export default function archiveCiSummary({ summary, root }) {
  if (!/^[0-9a-f]{40}$/u.test(summary.head) || !summary.products?.includes('pressay'))
    throw Error('Pressay CI 证据身份无效');
  const file = path.join(root, 'artifacts/ci', summary.head, 'summary.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + `.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return file;
}
