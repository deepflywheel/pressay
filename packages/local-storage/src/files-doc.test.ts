import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import baseline from './fixtures/storage-baselines.json';

import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { DICTIONARY_FILE_SCHEMA, MY_PREFERENCES_SCHEMA } from '@pressay/contracts';
import {
  ACCOUNT_FILE_SCHEMA,
  AUTH_FILE_SCHEMA,
  KEYBOARD_FILE_SCHEMA,
  MOBILE_DEVICE_FILE_SCHEMA,
} from './files.js';
import { DICTIONARY_LEARNED_LINE_SCHEMA, DICTIONARY_UNDO_LINE_SCHEMA } from './dictionary-log.js';
import { HISTORY_ENTRY_SCHEMA, HISTORY_TOMBSTONE_SCHEMA } from './history.js';
import { LOCAL_DIRECTORY, LOCAL_FILE } from './paths.js';
import { RECORDING_FILE, RECORDING_MANIFEST_SCHEMA } from './recordings.js';
import { RUN_FILE, RUN_REQUEST_SCHEMA } from './runs.js';

function schemaKeys(schema: z.AnyZodObject): string[] {
  return Object.keys(schema.shape).sort();
}

describe('本地存储 schema 与跨版本回归基线', () => {
  it('已发布 SQL 迁移保持不可变，历史列与共享模型及字段文档逐项一致', () => {
    const sql = readFileSync(new URL('../sqlite/account.sql', import.meta.url), 'utf8').replaceAll(
      '\r\n',
      '\n',
    );
    const docs = readFileSync(new URL('../SCHEMA.md', import.meta.url), 'utf8');
    const documentedColumns = new Map(
      [...docs.matchAll(/^\|[ \t]*`([^`\r\n]+)`[ \t]*\|[ \t]*`([^`\r\n]+)`[ \t]*\|/gmu)].map(
        ([, name, declaration]) => [name, declaration],
      ),
    );
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(
        'CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)',
      );
      const ids: string[] = [];
      const hashes = sql
        .split('-- migration ')
        .slice(1)
        .map((block, index) => {
          const start = block.indexOf('\n');
          const id = block.slice(0, start);
          expect(id).toMatch(/^[0-9]{4}_[a-z][a-z0-9_]*$/);
          expect(Number(id.slice(0, 4))).toBe(index + 1);
          ids.push(id);
          const body = block.slice(start + 1).trim();
          db.exec(body);
          return createHash('sha256').update(body).digest('hex');
        });

      expect(hashes).toEqual(baseline.accountMigrations);
      expect(ids).toEqual(baseline.accountMigrationIds);
      const migrationColumns = db.prepare('PRAGMA table_info(schema_migrations)').all();

      expect(
        migrationColumns.map(({ name, type, notnull, pk }) => ({ name, type, notnull, pk })),
      ).toEqual([
        { name: 'id', type: 'TEXT', notnull: 1, pk: 1 },
        { name: 'checksum', type: 'TEXT', notnull: 1, pk: 0 },
        { name: 'applied_at', type: 'TEXT', notnull: 0, pk: 0 },
      ]);
      for (const { name, type, notnull, pk } of migrationColumns) {
        const declaration =
          String(type) + (notnull ? ' NOT NULL' : '') + (pk ? ' PRIMARY KEY' : '');
        expect(documentedColumns.get(String(name))).toBe(declaration);
      }
      const columns = db
        .prepare('PRAGMA table_info(history)')
        .all()
        .map((row) => String(row.name))
        .sort();
      const renamed = ['context', 'inputMode', 'recordingId'];

      expect(columns).toEqual(
        [
          ...schemaKeys(HISTORY_ENTRY_SCHEMA).filter((key) => !renamed.includes(key)),
          'audio_context',
          'audio_metadata',
          'audio_local_path',
        ].sort(),
      );
      for (const name of columns) expect(docs).toContain('`' + name + '`');
    } finally {
      db.close();
    }
  });

  it('录音文件名与实现一致与 manifest 字段保持兼容', () => {
    expect(baseline.recordingFiles).toEqual(Object.values(RECORDING_FILE).sort());
    expect(baseline.recordingManifest).toEqual(schemaKeys(RECORDING_MANIFEST_SCHEMA));
  });
  it('iOS 请求中的上下文保持兼容，旧请求仍可解析', () => {
    expect(baseline.request).toEqual(schemaKeys(RUN_REQUEST_SCHEMA));
    const request = {
      requestId: 'test-context',
      startedAt: '2026-09-05T00:00:00.000Z',
      timeSourceId: 'test-clock',
      pressedAtTicks: '10',
    };

    expect(RUN_REQUEST_SCHEMA.parse(request)).toMatchObject({ mode: 'dictation' });
    expect(RUN_REQUEST_SCHEMA.parse({ ...request, ownerId: 'owner-a' }).ownerId).toBe('owner-a');
    expect(RUN_REQUEST_SCHEMA.safeParse({ ...request, ownerId: '' }).success).toBe(false);
    const context = { appId: 'test.editor', input: { before: '星澜项目', after: '明天讨论' } };

    expect(RUN_REQUEST_SCHEMA.parse({ ...request, context }).context).toEqual(context);
    expect(
      RUN_REQUEST_SCHEMA.safeParse({ ...request, context: { screenshot: 'unexpected' } }).success,
    ).toBe(false);
  });

  it('auth. json(签名)', () => {
    expect(baseline.auth).toEqual(schemaKeys(AUTH_FILE_SCHEMA));
  });

  it('账号.json 键盘', () => {
    expect(baseline.account).toEqual(schemaKeys(ACCOUNT_FILE_SCHEMA));
  });

  it('账户偏好 MY_PREFERENCES', () => {
    expect(baseline.preferences).toEqual(schemaKeys(MY_PREFERENCES_SCHEMA));
  });

  it('移动端 device.json', () => {
    expect(baseline.mobileDevice).toEqual(schemaKeys(MOBILE_DEVICE_FILE_SCHEMA));
  });

  it('键盘。 json', () => {
    expect(baseline.keyboard).toEqual(schemaKeys(KEYBOARD_FILE_SCHEMA));
  });

  it('历史记录行与墓碑行', () => {
    expect(baseline.history).toEqual(schemaKeys(HISTORY_ENTRY_SCHEMA));
    expect(baseline.tombstone).toEqual(schemaKeys(HISTORY_TOMBSTONE_SCHEMA));
  });

  it('历史行的口述上下文逐项宽容：坏项按缺失、未知项透传、整份坏值不连累该行', () => {
    const row = {
      id: 'r1',
      status: 'inserted',
      text: '好',
      appName: null,
      detectedLanguage: null,
      durationMs: 1,
      wordCount: 1,
      createdAt: '2026-11-17T00:00:00.000Z',
    };
    const context = {
      appId: 'test.editor',
      windowTitle: '周报',
      input: { before: '星澜项目', after: 7, later: 'x' },
      visibleText: 'a'.repeat(50_000),
      future: { nested: true },
    };

    expect(HISTORY_ENTRY_SCHEMA.parse({ ...row, context }).context).toEqual({
      appId: 'test.editor',
      windowTitle: '周报',
      input: { before: '星澜项目', after: undefined, later: 'x' },
      visibleText: 'a'.repeat(50_000),
      future: { nested: true },
    });
    expect(HISTORY_ENTRY_SCHEMA.parse({ ...row, context: 'broken' }).context).toBeUndefined();
    expect(HISTORY_ENTRY_SCHEMA.parse(row).context).toBeUndefined();
  });

  it('键盘学词日志的学到行', () => {
    expect(baseline.undoLearning).toEqual(schemaKeys(DICTIONARY_UNDO_LINE_SCHEMA));
    expect(baseline.learned).toEqual(schemaKeys(DICTIONARY_LEARNED_LINE_SCHEMA));
  });

  it('持久化 schema 通过公开 parse 行为透传未知字段', () => {
    for (const schema of [
      AUTH_FILE_SCHEMA,
      ACCOUNT_FILE_SCHEMA,
      MOBILE_DEVICE_FILE_SCHEMA,
      KEYBOARD_FILE_SCHEMA,
      HISTORY_ENTRY_SCHEMA,
      HISTORY_TOMBSTONE_SCHEMA,
      DICTIONARY_FILE_SCHEMA,
    ]) {
      const future = { nested: true };
      expect(schema.partial().parse({ __future: future })).toMatchObject({ __future: future });
    }
  });

  it('dictionary.json 的 entries 非数组按容器级损坏处理，不读成空词典', () => {
    expect(
      DICTIONARY_FILE_SCHEMA.safeParse({ revision: 3, entries: { broken: true } }).success,
    ).toBe(false);
    expect(DICTIONARY_FILE_SCHEMA.safeParse({ revision: 3, entries: [] }).success).toBe(true);
  });

  it('文件名保持兼容且归属唯一', () => {
    expect([...new Set(Object.values(LOCAL_FILE))].sort()).toEqual(baseline.localFiles);
    expect(Object.values(LOCAL_DIRECTORY).sort()).toEqual(baseline.localDirectories);
  });

  it('运行信箱文件名保持兼容', () => {
    expect(baseline.runFiles).toEqual(Object.values(RUN_FILE).sort());
  });
});
