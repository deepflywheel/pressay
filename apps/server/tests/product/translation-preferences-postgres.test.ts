import { beforeAll, afterAll, expect, it } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
let db: EmbeddedPostgresDatabase;
beforeAll(async () => {
  db = await startEmbeddedPostgres();
  __setPoolForTests(db.pool);
}, 60_000);
afterAll(async () => {
  __setPoolForTests(null);
  await db?.stop();
});
it('从已有单数组迁移到独立最近选择，保留原列表且可重复运行迁移链', async () => {
  const previous = await startEmbeddedPostgres({ migrate: false });
  try {
    const boundary = POSTGRES_MIGRATIONS.findIndex(
      (migration) => migration.id === '0075_last_translation_language',
    );

    expect(boundary).toBeGreaterThan(0);
    await runPostgresMigrations(previous.pool, POSTGRES_MIGRATIONS.slice(0, boundary));
    await previous.pool.query(
      "INSERT INTO users(id,email,plan,created_at) VALUES ('00000000-0000-4000-8000-000000000001','migration@example.com','free',now())",
    );
    await previous.pool
      .query(`INSERT INTO user_preferences(user_id,translation_languages,updated_at)
      VALUES ('00000000-0000-4000-8000-000000000001','["ja","en-US"]',now())`);

    expect(
      await runPostgresMigrations(previous.pool, POSTGRES_MIGRATIONS.slice(0, boundary + 1)),
    ).toEqual(['0075_last_translation_language']);
    const row = (
      await previous.pool.query(
        'SELECT translation_languages,last_translation_language FROM user_preferences',
      )
    ).rows[0];

    expect(row).toEqual({
      translation_languages: ['ja', 'en-US'],
      last_translation_language: 'ja',
    });

    await runPostgresMigrations(previous.pool);

    expect(await runPostgresMigrations(previous.pool)).toEqual([]);
  } finally {
    await previous.stop();
  }
});
it('[user-preferences.translation-selection] [pressay-rf-2026-11-03-8] 并发更新原子替换且账户相互隔离', async () => {
  const owner = await userRepository.findOrCreateByEmail('translation@example.com');
  const other = await userRepository.findOrCreateByEmail('other@example.com');

  expect(owner.preferences.translationLanguages).toEqual([]);
  const candidates = [
    ['ja', 'en-US', 'zh-CN'],
    ['de', 'en-US'],
  ];
  await Promise.all(
    candidates.map((translationLanguages) =>
      userRepository.update(owner.id, { translationLanguages }, null),
    ),
  );
  const result = (await userRepository.findById(owner.id))!.preferences;

  expect(candidates).toContainEqual(result.translationLanguages);
  expect(result.lastTranslationLanguage).toBe(result.translationLanguages[0]);
  expect(result).not.toHaveProperty('translationLanguage');
  expect((await userRepository.findById(other.id))!.preferences.translationLanguages).toEqual([]);

  const cleared = await userRepository.update(owner.id, { translationLanguages: [] }, null);

  expect(cleared.preferences.translationLanguages).toEqual([]);
  expect(cleared.preferences.lastTranslationLanguage).toBeNull();
});
it('[preferences.translation-selection] [pressay-rf-2026-11-04-2] 独立选择跨读取保留，排序不改选择，删除回退且拒绝迟到选择', async () => {
  const owner = await userRepository.findOrCreateByEmail('selection@example.com');
  await userRepository.update(owner.id, { translationLanguages: ['en-US', 'ja', 'zh-CN'] }, null);
  await userRepository.update(owner.id, { lastTranslationLanguage: 'ja' }, null);

  expect((await userRepository.findById(owner.id))!.preferences).toMatchObject({
    translationLanguages: ['en-US', 'ja', 'zh-CN'],
    lastTranslationLanguage: 'ja',
  });

  const sorted = await userRepository.update(
    owner.id,
    { translationLanguages: ['zh-CN', 'ja', 'en-US'] },
    null,
  );

  expect(sorted.preferences.lastTranslationLanguage).toBe('ja');

  const removed = await userRepository.update(
    owner.id,
    { translationLanguages: ['zh-CN', 'en-US'] },
    null,
  );

  expect(removed.preferences.lastTranslationLanguage).toBe('zh-CN');
  await expect(
    userRepository.update(
      owner.id,
      { lastTranslationLanguage: 'ja', displayName: 'must rollback' },
      null,
    ),
  ).rejects.toThrow('翻译目标已移除');
  expect((await userRepository.findById(owner.id))!.preferences.displayName).toBeNull();

  await Promise.allSettled([
    userRepository.update(owner.id, { lastTranslationLanguage: 'en-US' }, null),
    userRepository.update(owner.id, { translationLanguages: ['zh-CN'] }, null),
  ]);

  expect((await userRepository.findById(owner.id))!.preferences).toMatchObject({
    translationLanguages: ['zh-CN'],
    lastTranslationLanguage: 'zh-CN',
  });
});
