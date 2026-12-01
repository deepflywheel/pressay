import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [sourceData, emojiData, output] = process.argv.slice(2);

// The table entries of ICU CmnD include the relative names of the table header and data offsets. Only the tokenization and its dependent data items are retained.
const archive = readFileSync(sourceData);
const headerSize = archive.readUInt16LE(0);
if (
  archive.readUInt16BE(2) !== 0xda27 ||
  archive[8] !== 0 ||
  archive.toString('ascii', 12, 16) !== 'CmnD' ||
  archive[16] !== 1
) {
  throw new Error('无法识别 ICU 的小端 CmnD 数据格式');
}
const contents = archive.subarray(headerSize);
const entries = Array.from({ length: contents.readUInt32LE() }, (_, i) => {
  const row = 4 + i * 8;
  const offset = contents.readUInt32LE(row);
  const start = contents.readUInt32LE(row + 4);
  const end =
    row + 8 < 4 + 8 * contents.readUInt32LE() ? contents.readUInt32LE(row + 12) : contents.length;
  const name = contents.subarray(offset, contents.indexOf(0, offset)).toString('ascii');
  return { name, data: contents.subarray(start, end) };
});
const keep = entries.filter(({ name }) =>
  /^icudt78l\/(?:brkitr\/|(?:root\.res|nfkc(?:_cf|_scf)?\.nrm|uemoji\.icu)$)/.test(name),
);
if (!keep.some(({ name }) => name === 'icudt78l/brkitr/word.brk'))
  throw new Error('ICU 数据缺少词边界规则');
const names = Buffer.from(keep.map(({ name }) => name + '\0').join(''), 'ascii');
const table = Buffer.alloc(4 + keep.length * 8);
const padding = Buffer.alloc((16 - ((table.length + names.length) % 16)) % 16, 0xaa);
table.writeUInt32LE(keep.length);
let nameOffset = table.length;
let dataOffset = table.length + names.length + padding.length;
for (const [i, entry] of keep.entries()) {
  table.writeUInt32LE(nameOffset, 4 + i * 8);
  table.writeUInt32LE(dataOffset, 8 + i * 8);
  nameOffset += entry.name.length + 1;
  dataOffset += entry.data.length;
}
const data = Buffer.concat([
  archive.subarray(0, headerSize),
  table,
  names,
  padding,
  ...keep.map((entry) => entry.data),
]);
const dataRows = [];
for (let i = 0; i < data.length; i += 32)
  dataRows.push([...data.subarray(i, i + 32)].join(',') + ',');
writeFileSync(
  path.join(output, 'icu_data.cpp'),
  [
    '#include <unicode/utypes.h>',
    'extern "C" alignas(16) const unsigned char U_ICUDATA_ENTRY_POINT[] = {',
    ...dataRows,
    '};',
    '',
  ].join('\n'),
);

const trie = [{ terminal: false, children: new Map() }];
for (const line of readFileSync(emojiData, 'utf8').split(/\r?\n/)) {
  const entry = line.match(/^([\dA-F ]+?) +;\s+([a-z-]+)\s+#/);
  if (!entry) continue;
  const codePoints = entry[1].split(' ').map((codePoint) => parseInt(codePoint, 16));
  if (entry[2] === 'unqualified' && codePoints.length === 1) continue;
  let node = trie[0];
  for (const codePoint of codePoints) {
    if (!node.children.has(codePoint)) {
      node.children.set(codePoint, trie.length);
      trie.push({ terminal: false, children: new Map() });
    }
    node = trie[node.children.get(codePoint)];
  }
  node.terminal = true;
}
if (trie.length < 5000) throw new Error('Unicode Emoji 17.0 序列数据不完整');

const nodeRows = [];
const edgeRows = [];
for (const node of trie) {
  nodeRows.push('  {' + [edgeRows.length, node.children.size, node.terminal].join(', ') + '},');
  for (const [codePoint, target] of [...node.children].sort(([a], [b]) => a - b)) {
    edgeRows.push('  {' + [codePoint, target].join(', ') + '},');
  }
}
writeFileSync(
  path.join(output, 'emoji_sequences.h'),
  [
    '// Generated from Unicode Emoji 17.0 data. See LICENSE-Unicode.txt for the license.',
    'struct EmojiNode { uint32_t start; uint32_t size; bool terminal; };',
    'struct EmojiEdge { int32_t codePoint; uint32_t target; };',
    'static constexpr EmojiNode emojiNodes[] = {',
    ...nodeRows,
    '};',
    'static constexpr EmojiEdge emojiEdges[] = {',
    ...edgeRows,
    '};',
    '',
  ].join('\n'),
);
