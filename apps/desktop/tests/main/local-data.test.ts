import type * as NodeFs from 'node:fs';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DESKTOP_DEVICE_FILE_SCHEMA } from '../../src/main/storage/device-file.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

/**
 * Isolation of local file reading/writing and corruption.
 *
 * The principle to be followed is: **Container-level corruption is not null.** Previously, if `readJson` could not be read, a null value was returned.
 * The next write will write "empty" back to the disk—several thousand words of user data will disappear silently. If it can't be read now, keep it named and preserved.
 * Started in an empty state, with the original bytes remaining intact. There are only two types of container-level corruption: either the JSON is not valid, or the top-level types are incorrect.
 * Field errors are corrected by schema to default values, unknown fields are passed through unchanged, and none of them indicate damage.
 */
let userDataDir: string;

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

vi.mock('electron', () => ({
  app: { getPath: (): string => userDataDir },
}));

const {
  appendLineDurable,
  readJsonFile,
  sweepLegacyRootFiles,
  writeJsonFileAtomic,
  writeBytesAtomic,
  localData,
} = await import('../../src/main/storage/local-data.js');

/** Row-level fault tolerance in schema: discard bad rows to prevent the entire system from failing (same wording as Contract DICTIONARY_ROWS_SCHEMA). */
const ROWS = z.array(z.unknown()).transform((rows) =>
  rows.flatMap((row) => {
    const parsed = z.object({ id: z.string() }).strict().safeParse(row);
    return parsed.success ? [parsed.data] : [];
  }),
);

beforeEach(() => {
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-local-data-'));
});

afterEach(() => {
  localData.unbind();
  rmSync(userDataDir, { recursive: true, force: true });
});

describe.runIf(process.platform === 'win32')('Windows 原子替换', () => {
  afterEach(() => {
    vi.mocked(renameSync).mockReset();
  });

  it('短暂占用时原子替换，持续占用时保留原文件并抛出错误', () => {
    const file = path.join(userDataDir, 'dictionary.json');
    writeFileSync(file, 'old');
    const busy = () => {
      throw Object.assign(new Error('locked'), { code: 'EPERM' });
    };
    const rename = vi.mocked(renameSync).mockClear().mockImplementationOnce(busy);
    writeBytesAtomic(file, 'new');
    expect(rename).toHaveBeenCalledTimes(2);
    expect(readFileSync(file, 'utf8')).toBe('new');
    rename.mockClear().mockImplementation(busy);
    expect(() => writeBytesAtomic(file, 'lost')).toThrow('locked');
    expect(rename).toHaveBeenCalledTimes(6);
    expect(readFileSync(file, 'utf8')).toBe('new');
  });
});

describe('读取', () => {
  it('文件不存在是 absent，不是损坏', () => {
    expect(readJsonFile(path.join(userDataDir, 'x.json'), 'array', ROWS)).toEqual({
      kind: 'absent',
    });
    expect(readdirSync(userDataDir)).toEqual([]);
  });

  it('正常文件按 schema 读出', () => {
    const file = path.join(userDataDir, 'x.json');
    writeFileSync(file, JSON.stringify([{ id: 'a' }]));

    expect(readJsonFile(file, 'array', ROWS)).toEqual({ kind: 'ok', value: [{ id: 'a' }] });
  });

  it('语法损坏：改名保留原字节，而不是当成空', () => {
    const file = path.join(userDataDir, 'dictionary.json');
    writeFileSync(file, '[{"id":"a"},{"id":', 'utf8');

    const read = readJsonFile(file, 'array', ROWS);

    expect(read.kind).toBe('corrupt');
    expect(existsSync(file)).toBe(false);
    const kept = readdirSync(userDataDir).filter((name) =>
      name.startsWith('dictionary.json.corrupt-'),
    );

    expect(kept).toHaveLength(1);
    expect(readFileSync(path.join(userDataDir, kept[0] ?? ''), 'utf8')).toBe('[{"id":"a"},{"id":');
  });

  it('结构损坏（顶层不是数组）同样隔离', () => {
    const file = path.join(userDataDir, 'dictionary.json');
    writeFileSync(file, JSON.stringify({ rows: [] }));

    expect(readJsonFile(file, 'array', ROWS).kind).toBe('corrupt');
    expect(existsSync(file)).toBe(false);
    expect(
      readdirSync(userDataDir).some((name) => name.startsWith('dictionary.json.corrupt-')),
    ).toBe(true);
  });

  it('device.json：未知字段透传、字段错误各自回默认，都不隔离', () => {
    const file = path.join(userDataDir, 'device.json');
    writeFileSync(
      file,
      JSON.stringify({
        launchAtLogin: 'nope',
        futureField: { nested: 1 },
        localeOverride: 'zh-TW',
      }),
    );

    const read = readJsonFile(file, 'object', DESKTOP_DEVICE_FILE_SCHEMA);

    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;

    expect(read.value.launchAtLogin).toBe(true);
    expect(read.value.localeOverride).toBe('zh-TW');
    expect((read.value as Record<string, unknown>).futureField).toEqual({ nested: 1 });
    expect(existsSync(file)).toBe(true);
    // Unknown fields remain unchanged during the entire rewriting process: fields that were installed back to the old version and do not lose the new version's settings.
    writeJsonFileAtomic(file, read.value);

    expect((JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>).futureField).toEqual(
      { nested: 1 },
    );
  });

  it('device.json：顶层不是对象才是容器损坏', () => {
    const file = path.join(userDataDir, 'device.json');
    writeFileSync(file, JSON.stringify([1, 2, 3]));

    expect(readJsonFile(file, 'object', DESKTOP_DEVICE_FILE_SCHEMA).kind).toBe('corrupt');
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(userDataDir).some((name) => name.startsWith('device.json.corrupt-'))).toBe(
      true,
    );
  });

  it('隔离之后的写入写的是新文件，隔离件不被覆盖', () => {
    const file = path.join(userDataDir, 'settings.json');
    writeFileSync(file, '{ 这不是 JSON', 'utf8');
    readJsonFile(file, 'object', z.object({}).passthrough());

    writeJsonFileAtomic(file, { fresh: true });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ fresh: true });
    const kept = readdirSync(userDataDir).filter((name) =>
      name.startsWith('settings.json.corrupt-'),
    );

    expect(kept).toHaveLength(1);
    expect(readFileSync(path.join(userDataDir, kept[0] ?? ''), 'utf8')).toBe('{ 这不是 JSON');
  });
});

describe('写入', () => {
  it('tmp + rename，临时文件是 `.<name>.tmp`，写完不留', () => {
    const file = path.join(userDataDir, 'nested', 'x.json');
    writeJsonFileAtomic(file, [1, 2]);

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([1, 2]);
    expect(existsSync(path.join(userDataDir, 'nested', '.x.json.tmp'))).toBe(false);
    expect(readdirSync(path.join(userDataDir, 'nested'))).toEqual(['x.json']);
  });

  it('日志追加一行即一行，带换行符', () => {
    const file = path.join(userDataDir, 'log.jsonl');
    appendLineDurable(file, '{"a":1}');
    appendLineDurable(file, '{"b":2}\n');

    expect(readFileSync(file, 'utf8')).toBe('{"a":1}\n{"b":2}\n');
  });

  it('启动清扫旧布局残留：根目录下的历史、词典、设置、窗口几何、日志、已停用的本地诊断与残留临时文件', () => {
    for (const name of [
      'history.jsonl',
      'dictionary.json',
      'settings.json',
      'window-bounds.json',
      '.device.json.tmp',
    ]) {
      writeFileSync(path.join(userDataDir, name), 'x');
    }
    writeFileSync(path.join(mkdirp('logs'), 'main.log'), 'x');
    // Local diagnostics are disabled, and no entry has been deleted in the settings: Support logs written in older versions can only be removed by starting a cleanup.
    writeFileSync(path.join(mkdirp('prodlog'), 'support.ndjson'), '{}\n');
    writeFileSync(path.join(userDataDir, 'device.json'), '{}');
    writeFileSync(path.join(mkdirp('accounts/a'), 'history.jsonl'), 'keep');

    sweepLegacyRootFiles(userDataDir);

    expect(readdirSync(userDataDir).sort()).toEqual(['accounts', 'device.json', 'history.jsonl']);
    expect(readFileSync(path.join(userDataDir, 'history.jsonl'), 'utf8')).toBe('x');
    expect(existsSync(path.join(userDataDir, 'accounts', 'a', 'history.jsonl'))).toBe(true);
  });

  it('启动清扫下探账户目录：残留临时文件是绕过保留期的正文副本，删；正常文件不受影响', () => {
    const accountDir = mkdirp('accounts/x');
    writeFileSync(path.join(accountDir, '.draft.json.tmp'), '{"text":"残留正文"}');
    writeFileSync(path.join(accountDir, '.dictionary.json.tmp'), '{}');
    writeFileSync(path.join(accountDir, 'draft.json'), '{}');
    writeFileSync(path.join(accountDir, 'history.jsonl'), '{}\n');

    sweepLegacyRootFiles(userDataDir);

    expect(existsSync(path.join(accountDir, '.draft.json.tmp'))).toBe(false);
    expect(existsSync(path.join(accountDir, '.dictionary.json.tmp'))).toBe(false);
    expect(existsSync(path.join(accountDir, 'draft.json'))).toBe(true);
    expect(existsSync(path.join(accountDir, 'history.jsonl'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'mode 从首字节起生效，且残留的 tmp 不会把旧权限带过来',
    () => {
      const file = path.join(userDataDir, 'auth.json');
      writeFileSync(path.join(userDataDir, '.auth.json.tmp'), 'stale', { mode: 0o644 });
      writeBytesAtomic(file, '{"token":"x"}', 0o600);

      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
  );
});

describe('账户目录', () => {
  it('未绑定时没有目录；绑定后目录在 accounts/<id> 下，换账户即换目录', () => {
    expect(localData.directory).toBeNull();
    const changed = vi.fn();
    localData.on('changed', changed);

    localData.bind('user-a');

    expect(localData.directory).toBe(path.join(userDataDir, 'accounts', 'user-a'));
    localData.bind('user-a');

    expect(changed).toHaveBeenCalledTimes(1);

    localData.bind('user-b');

    expect(localData.directory).toBe(path.join(userDataDir, 'accounts', 'user-b'));
    localData.unbind();

    expect(localData.directory).toBeNull();
    expect(changed).toHaveBeenCalledTimes(3);
    localData.removeListener('changed', changed);
  });

  it('用户 id 里的路径片段被编码，进不了别的目录', () => {
    expect(localData.directoryFor('../evil')).toBe(path.join(userDataDir, 'accounts', '..%2Fevil'));
  });

  it('删除账户即整目录删除，其他账户不受影响', () => {
    writeFileSync(path.join(mkdirp('accounts/a'), 'history.jsonl'), 'x');
    writeFileSync(path.join(mkdirp('accounts/b'), 'history.jsonl'), 'y');
    localData.bind('a');

    expect(() => localData.deleteOwner('a')).toThrow('当前账户仍在使用');
    expect(existsSync(path.join(userDataDir, 'accounts', 'a', 'history.jsonl'))).toBe(true);
    localData.unbind();
    localData.deleteOwner('a');

    expect(localData.directory).toBeNull();
    expect(existsSync(path.join(userDataDir, 'accounts', 'a'))).toBe(false);
    expect(existsSync(path.join(userDataDir, 'accounts', 'b', 'history.jsonl'))).toBe(true);
  });
});

function mkdirp(relative: string): string {
  const directory = path.join(userDataDir, relative);
  writeJsonFileAtomic(path.join(directory, '.keep.json'), {});
  return directory;
}
