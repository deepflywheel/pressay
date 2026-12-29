import {
  createCipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { accountPublicKey } from '../../src/data-access/context-key.repository.js';

import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env['NODE_ENV'] = 'development';
process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = 'owner@pressay.ai';

import {
  CONFIRM_FEEDBACK_AUDIO_ENDPOINT,
  CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT,
  CREATE_ADMIN_FEEDBACK_DELETION_ENDPOINT,
  CREATE_FEEDBACK_ENDPOINT,
  GET_ADMIN_FEEDBACK_ENDPOINT,
  LIST_ADMIN_FEEDBACK_ENDPOINT,
  REPLACE_ADMIN_FEEDBACK_STATUS_ENDPOINT,
  type EndpointMeta,
} from '@pressay/contracts';
import type { Pool } from 'pg';

import {
  FEEDBACK_AUDIO_ORPHAN_MS,
  FEEDBACK_DAILY_LIMIT,
  FEEDBACK_RETENTION_MS,
  feedbackAudioKey,
  feedbackRepository,
} from '../../src/data-access/feedback.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { withTransaction } from '../../src/platform/db/database.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import {
  feedbackSubmissions,
  registerAdminFeedbackRoutes,
  registerFeedbackRoutes,
} from '../../src/modules/feedback/route.js';
import {
  __setFeedbackAudioStoreForTests,
  feedbackService,
} from '../../src/modules/feedback/service.js';
import type { ObjectStore } from '../../src/platform/object-store.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/**
 * Historical record feedback.
 *
 * Object Storage replaces with memory implementation: The server never handles recording bytes; what needs to be verified is only...
 * What addresses were issued, what was checked during confirmation, and what was registered and cleared during deletion.
 */

let pool: Pool;
let userId: string;
let token: string;
let otherToken: string;
let ownerToken: string;
let objects: Map<string, number>;
const apps = new Set<ReturnType<typeof Fastify>>();

function memoryStore(): ObjectStore {
  return {
    presignPut: async (key, input) =>
      `https://store.test/${key}?put=${input.contentLength}&type=${input.contentType}&ttl=${input.expiresSeconds}`,
    presignGet: async (key, ttl) => `https://store.test/${key}?get=1&ttl=${ttl}`,
    size: async (key) => objects.get(key) ?? null,
    delete: async (key) => {
      objects.delete(key);
    },
  };
}

function app() {
  const instance = Fastify();
  apps.add(instance);
  registerFeedbackRoutes(instance);
  registerAdminFeedbackRoutes(instance);
  return instance;
}

beforeEach(() => {
  objects = new Map();
  __setFeedbackAudioStoreForTests(memoryStore());
  feedbackSubmissions.reset();
});

afterEach(async () => {
  await Promise.all([...apps].map((instance) => instance.close()));
  apps.clear();
  __setFeedbackAudioStoreForTests(undefined);
});

useIsolatedDatabase(async (database) => {
  pool = database.pool;
  const user = await userRepository.findOrCreateByEmail('feedback@pressay.ai');
  userId = user.id;
  token = (await sessionRepository.create(user.id, 3_600)).token;
  const other = await userRepository.findOrCreateByEmail('other@pressay.ai');
  otherToken = (await sessionRepository.create(other.id, 3_600)).token;
  const owner = await userRepository.findOrCreateByEmail('owner@pressay.ai');
  // The backend endpoint only recognizes management sessions issued with a dedicated login token (admin_scope); regular customer sessions will receive a 403 error even if they are in the allowlist.
  ownerToken = (
    await withTransaction((client) => sessionRepository.createAdmin(owner.id, 3_600, client))
  ).token;
});

/** All upper and lower text segments that can be obtained on the desktop, including newlines and non-ASCII characters. */
const FULL_CONTEXT = {
  appId: 'com.apple.Notes',
  appName: '备忘录',
  windowTitle: '发布计划 — 备忘录',
  pageTitle: '发布计划',
  pageUrl: 'https://example.com/plan?week=47',
  input: { before: '第一行\n今天下午', selected: '布署', after: '新版本。' },
  relatedBefore: '上一段',
  relatedAfter: '下一段',
  visibleText: '屏幕上可见的文字\n第二行',
};

/** Replace several fields in the attached record with defaults for the fixture. */
const withEntry = (patch: Record<string, unknown>) => {
  const base = submission();
  return { ...base, entry: { ...base.entry, ...patch } };
};

function submission(overrides: Record<string, unknown> = {}) {
  return {
    feedbackId: randomUUID(),
    message: '  把「部署」听成了「布署」  ',
    entry: {
      id: 'run-1',
      recordingId: null,
      mode: 'dictation',
      inputMode: 'dictation',
      status: 'inserted',
      delivery: null,
      text: '今天下午布署新版本。',
      transcript: '今天下午布署新版本',
      original: null,
      instruction: null,
      appName: 'Notes',
      context: null,
      detectedLanguage: 'zh',
      durationMs: 3200,
      wordCount: 9,
      createdAt: '2026-11-16T03:00:00.000Z',
      asrComplete: true,
      recording: null,
    },
    environment: {
      platform: 'macos',
      clientVersion: '1.4.0',
      osVersion: 'macOS 27.2',
      deviceModel: 'Mac16,1',
      locale: 'zh-CN',
      microphoneName: null,
      microphonePermission: 'granted',
      accessibilityPermission: true,
      keyboardEnabled: null,
      keyboardFullAccess: null,
    },
    audioBytes: null,
    ...overrides,
  };
}

function sealFeedbackContext(publicKey: string, context = FULL_CONTEXT) {
  const key = randomBytes(32);
  const aes = createCipheriv('aes-256-gcm', key, Buffer.alloc(12));
  const data = Buffer.concat([aes.update(JSON.stringify(context)), aes.final(), aes.getAuthTag()]);
  return {
    _encrypted: true,
    _v: 1,
    _type: 'json',
    _key: publicEncrypt({ key: publicKey, oaepHash: 'sha256' }, key).toString('base64'),
    _data: data.toString('base64'),
  };
}

it('[user.context-key-pair] 注册建钥、旧账户并发补建、公钥参数与反馈解密按账户隔离', async () => {
  const registered = await pool.query('SELECT encryption_public_key FROM users WHERE id = $1', [
    userId,
  ]);
  const publicKey = await accountPublicKey(userId);

  expect(registered.rows[0].encryption_public_key).toBe(publicKey);
  expect(createPublicKey(publicKey).asymmetricKeyDetails).toMatchObject({
    modulusLength: 3072,
    publicExponent: 65537n,
  });
  const legacy = randomUUID();
  await pool.query(
    "INSERT INTO users(id,email,created_at) VALUES($1,'legacy@example.test',now())",
    [legacy],
  );
  const keys = await Promise.all([accountPublicKey(legacy), accountPublicKey(legacy)]);

  expect(keys[0]).toBe(keys[1]);
  expect(keys[0]).not.toBe(publicKey);
  const encrypted = sealFeedbackContext(publicKey);

  expect(sealFeedbackContext(publicKey)._data).not.toBe(encrypted._data);
  const bytes = Buffer.from(encrypted._data, 'base64');
  bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
  for (const [wire, expected] of [
    [encrypted, FULL_CONTEXT],
    [sealFeedbackContext(keys[0]!), null],
    [{ ...encrypted, _data: bytes.toString('base64') }, null],
    [{ ...encrypted, _key: 'broken' }, null],
  ] as const) {
    const payload = submission();
    const response = await submit({ ...payload, entry: { ...payload.entry, context: wire } });
    expect(response.statusCode).toBe(200);
    const result = await pool.query('SELECT entry_json FROM feedback WHERE id = $1', [
      payload.feedbackId,
    ]);
    expect(result.rows[0].entry_json.context).toEqual(expected);
  }
});

it('上下文密文与成稿超过 512 KiB 时可完整提交反馈', async () => {
  const control = String.fromCharCode(1);
  const context = {
    ...FULL_CONTEXT,
    visibleText: control.repeat(10_000),
    input: {
      before: control.repeat(10_000),
      selected: control.repeat(30_000),
      after: control.repeat(10_000),
    },
  };
  const payload = submission();
  const wire = sealFeedbackContext(await accountPublicKey(userId), context);
  const body = {
    ...payload,
    entry: { ...payload.entry, text: '字'.repeat(20_000), context: wire },
  };

  expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(512 * 1024);
  expect((await submit(body)).statusCode).toBe(200);

  const result = await pool.query('SELECT entry_json FROM feedback WHERE id = $1', [
    payload.feedbackId,
  ]);

  expect(result.rows[0].entry_json.context).toEqual(context);
});

const bearer = (value: string | null) => (value ? { authorization: `Bearer ${value}` } : {});
const at = (endpoint: EndpointMeta, feedbackId: string) =>
  endpoint.path.replace(':feedbackId', feedbackId);

async function submit(payload: Record<string, unknown>, as: string | null = token) {
  return app().inject({
    method: 'POST',
    url: CREATE_FEEDBACK_ENDPOINT.path,
    headers: bearer(as),
    payload,
  });
}

async function confirm(feedbackId: string, as: string | null = token) {
  return app().inject({
    method: 'POST',
    url: at(CONFIRM_FEEDBACK_AUDIO_ENDPOINT, feedbackId),
    headers: bearer(as),
  });
}

async function rows() {
  const result = await pool.query<{
    id: string;
    message: string;
    entry_json: { text: string };
    environment_json: { platform: string };
    audio_state: string;
    audio_bytes: number | null;
    status: string;
    resolved_by_email: string | null;
  }>(
    'SELECT id, message, entry_json, environment_json, audio_state, audio_bytes, status, resolved_by_email FROM feedback ORDER BY created_at',
  );
  return result.rows;
}

async function count(table: string): Promise<number> {
  return Number(
    (await pool.query<{ total: string }>(`SELECT count(*) AS total FROM ${table}`)).rows[0]?.total,
  );
}

async function attachedFeedback(): Promise<string> {
  const payload = submission({ audioBytes: 4096 });
  await submit(payload);
  objects.set(feedbackAudioKey(payload.feedbackId), 4096);
  await confirm(payload.feedbackId);
  return payload.feedbackId;
}

describe('提交反馈', () => {
  it('[feedback.persists-submission] 合法反馈落一行，文字 trim 后保存，随附内容原样保存', async () => {
    const payload = submission();
    const response = await submit(payload);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ audioUpload: null });

    const [row] = await rows();

    expect(row).toMatchObject({
      id: payload.feedbackId,
      message: '把「部署」听成了「布署」',
      audio_state: 'none',
      status: 'open',
    });
    expect(row?.entry_json).toEqual(payload.entry);
    expect(row?.environment_json).toEqual(payload.environment);
  });

  it('[feedback.idempotent-by-id] 同一账户重试只落一行且不覆盖，其他账户复用该 id 返回 conflict', async () => {
    const payload = submission();
    await submit(payload);
    const retry = await submit({ ...payload, message: '改过的文字' });

    expect(retry.statusCode).toBe(200);
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]?.message).toBe('把「部署」听成了「布署」');

    const stolen = await submit(payload, otherToken);

    expect(stolen.statusCode).toBe(409);
    expect(stolen.json().code).toBe('conflict');
    expect(await rows()).toHaveLength(1);
  });

  it('[feedback.rejects-unknown-fields] 协议外字段被拒绝且不落库', async () => {
    const response = await submit({ ...submission(), audio: 'T2dnUw==' });

    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
    expect(await rows()).toHaveLength(0);
  });

  it('带完整上下文的反馈原样保存，context 为 null 时同样落库', async () => {
    const full = withEntry({ context: FULL_CONTEXT });

    expect((await submit(full)).statusCode).toBe(200);
    const none = withEntry({ context: null });

    expect((await submit(none)).statusCode).toBe(200);
    const saved = await pool.query<{ id: string; entry_json: { context: unknown } }>(
      'SELECT id, entry_json FROM feedback',
    );
    const byId = new Map(saved.rows.map((row) => [row.id, row.entry_json]));

    expect(byId.get(full.feedbackId)).toEqual(full.entry);
    expect(byId.get(full.feedbackId)?.context).toEqual(FULL_CONTEXT);
    expect(byId.get(none.feedbackId)?.context).toBeNull();
  });

  it.each([
    [
      '缺少 context 键',
      (() => {
        const { context: _context, ...entry } = submission().entry;
        return entry;
      })(),
    ],
    [
      '上下文含未知字段',
      { ...submission().entry, context: { ...FULL_CONTEXT, screenshot: 'data' } },
    ],
    ['输入框含未知字段', { ...submission().entry, context: { input: { before: 'a', caret: 3 } } }],
    ['应用标识超长', { ...submission().entry, context: { appId: 'a'.repeat(513) } }],
    [
      '网页地址超长',
      { ...submission().entry, context: { pageUrl: `https://example.com/${'a'.repeat(2048)}` } },
    ],
    [
      '光标前文字超长',
      { ...submission().entry, context: { input: { before: '字'.repeat(10_001) } } },
    ],
    ['选区超长', { ...submission().entry, context: { input: { selected: '字'.repeat(30_001) } } }],
    ['可见文字超长', { ...submission().entry, context: { visibleText: '字'.repeat(10_001) } }],
    ['字段类型不符', { ...submission().entry, context: { windowTitle: 42 } }],
  ])('口述上下文不合契约（%s）时被拒绝且不落库', async (_name, entry) => {
    const response = await submit({ ...submission(), entry });

    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
    expect(await rows()).toHaveLength(0);
  });

  it('各项都取上限的中文正文仍在请求体上限内并原样保存', async () => {
    const zh = (length: number) => '字'.repeat(length);
    const payload = {
      ...withEntry({
        text: zh(20_000),
        transcript: zh(20_000),
        original: zh(20_000),
        instruction: zh(2_000),
        appName: zh(200),
        context: {
          appId: zh(512),
          appName: zh(256),
          windowTitle: zh(1_000),
          pageTitle: zh(1_000),
          pageUrl: zh(2_048),
          input: { before: zh(10_000), selected: zh(30_000), after: zh(10_000) },
          relatedBefore: zh(1_000),
          relatedAfter: zh(1_000),
          visibleText: zh(10_000),
        },
      }),
      message: zh(2_000),
    };

    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(
      CREATE_FEEDBACK_ENDPOINT.maxBodyBytes,
    );
    expect((await submit(payload)).statusCode).toBe(200);
    expect((await rows())[0]?.entry_json).toEqual(payload.entry);
  });

  it('[feedback.rate-limited-per-account] 每分钟第 6 次被限流并带 Retry-After，不落库', async () => {
    for (let index = 0; index < 5; index += 1)
      expect((await submit(submission())).statusCode).toBe(200);
    const limited = await submit(submission());

    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(await rows()).toHaveLength(5);
  });

  it('[feedback.daily-limit] 近 24 小时满 50 条后新提交被限流，同一 id 的重试不受限', async () => {
    const last = submission();
    for (let index = 0; index < FEEDBACK_DAILY_LIMIT - 1; index += 1) {
      await feedbackService.create(userId, submission() as never);
    }
    await feedbackService.create(userId, last as never);
    const blocked = await submit(submission());

    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(await count('feedback')).toBe(FEEDBACK_DAILY_LIMIT);
    expect((await submit(last)).statusCode).toBe(200);
  });

  it('[feedback.audio-upload-grant] 附录音时签发绑定路径、类型与字节数的上传地址，确认前重试重新签发', async () => {
    const payload = submission({ audioBytes: 4096 });
    const response = await submit(payload);
    const { audioUpload } = response.json();

    expect(audioUpload.contentType).toBe('audio/ogg');
    expect(audioUpload.url).toBe(
      `https://store.test/feedback/${payload.feedbackId}.ogg?put=4096&type=audio/ogg&ttl=900`,
    );
    expect(Date.parse(audioUpload.expiresAt)).toBeGreaterThan(Date.now());
    expect((await rows())[0]).toMatchObject({ audio_state: 'pending', audio_bytes: 4096 });
    expect((await submit(payload)).json().audioUpload.url).toBe(audioUpload.url);
  });

  it('[feedback.audio-unavailable-still-saves] 录音存储未配置时照常保存，记为未附录音', async () => {
    __setFeedbackAudioStoreForTests(null);
    const response = await submit(submission({ audioBytes: 4096 }));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ audioUpload: null });
    expect((await rows())[0]).toMatchObject({ audio_state: 'none', audio_bytes: null });
  });
});

describe('确认录音', () => {
  it('[feedback.audio-confirm-verifies-object] 对象存在且字节数相符才记为已附录音', async () => {
    const payload = submission({ audioBytes: 4096 });
    await submit(payload);

    expect((await confirm(payload.feedbackId)).statusCode).toBe(409);
    objects.set(feedbackAudioKey(payload.feedbackId), 100);

    expect((await confirm(payload.feedbackId)).statusCode).toBe(409);
    expect((await rows())[0]?.audio_state).toBe('pending');
    objects.set(feedbackAudioKey(payload.feedbackId), 4096);

    expect((await confirm(payload.feedbackId)).statusCode).toBe(204);
    expect((await rows())[0]?.audio_state).toBe('attached');
  });

  it('[feedback.audio-confirm-idempotent] 已确认的反馈再次确认仍返回 204', async () => {
    const feedbackId = await attachedFeedback();

    expect((await confirm(feedbackId)).statusCode).toBe(204);
  });

  it('[feedback.audio-confirm-owner-only] 其他账户的反馈按不存在处理', async () => {
    const payload = submission({ audioBytes: 4096 });
    await submit(payload);
    objects.set(feedbackAudioKey(payload.feedbackId), 4096);
    const response = await confirm(payload.feedbackId, otherToken);

    expect(response.statusCode).toBe(404);
    expect((await rows())[0]?.audio_state).toBe('pending');
  });
});

describe('Admin 反馈', () => {
  const admin = (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    payload?: Record<string, unknown>,
    as: string | null = ownerToken,
  ) => app().inject({ method, url, headers: bearer(as), ...(payload ? { payload } : {}) });

  it('[admin-feedback.requires-admin] 匿名 401、非白名单 403，被拒绝时零副作用', async () => {
    const feedbackId = await attachedFeedback();
    const calls: readonly ['GET' | 'POST' | 'PUT', string, Record<string, unknown>?][] = [
      ['GET', LIST_ADMIN_FEEDBACK_ENDPOINT.path],
      ['GET', at(GET_ADMIN_FEEDBACK_ENDPOINT, feedbackId)],
      ['PUT', at(REPLACE_ADMIN_FEEDBACK_STATUS_ENDPOINT, feedbackId), { status: 'resolved' }],
      ['POST', at(CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT, feedbackId)],
      [
        'POST',
        at(CREATE_ADMIN_FEEDBACK_DELETION_ENDPOINT, feedbackId),
        { reason: '用户来信要求删除' },
      ],
    ];
    for (const [method, url, payload] of calls) {
      expect((await admin(method, url, payload, null)).statusCode).toBe(401);
      expect((await admin(method, url, payload, token)).statusCode).toBe(403);
    }

    expect((await rows())[0]).toMatchObject({ status: 'open', audio_state: 'attached' });
    expect(await count('admin_audit_logs')).toBe(0);
  });

  it('[admin-feedback.list-filters-and-pages] 倒序分页，状态与平台同时约束', async () => {
    const base = Date.parse('2026-11-01T00:00:00.000Z');
    // Direct storage write: The data required here is line 53, not another verification of the daily limit.
    for (let index = 0; index < 52; index += 1) {
      await feedbackRepository.insert(
        userId,
        submission() as never,
        false,
        new Date(base + index * 1_000),
      );
    }
    const ios = submission({ environment: { ...submission().environment, platform: 'ios' } });
    await feedbackRepository.insert(userId, ios as never, false, new Date(base + 60_000));
    await pool.query("UPDATE feedback SET status = 'resolved' WHERE id = $1", [ios.feedbackId]);

    const first = (await admin('GET', LIST_ADMIN_FEEDBACK_ENDPOINT.path)).json();

    expect(first.items).toHaveLength(50);
    expect(first.items[0].createdAt > first.items[49].createdAt).toBe(true);
    expect(first.nextBefore).toBe(first.items[49].createdAt);
    const second = (
      await admin(
        'GET',
        `${LIST_ADMIN_FEEDBACK_ENDPOINT.path}?before=${encodeURIComponent(first.nextBefore)}`,
      )
    ).json();

    expect(second.items).toHaveLength(2);
    expect(second.nextBefore).toBeNull();

    const resolvedIos = (
      await admin('GET', `${LIST_ADMIN_FEEDBACK_ENDPOINT.path}?status=resolved&platform=ios`)
    ).json();

    expect(resolvedIos.items.map((item: { id: string }) => item.id)).toEqual([ios.feedbackId]);
    expect(
      (
        await admin('GET', `${LIST_ADMIN_FEEDBACK_ENDPOINT.path}?status=resolved&platform=macos`)
      ).json().items,
    ).toEqual([]);
    expect(
      (await admin('GET', `${LIST_ADMIN_FEEDBACK_ENDPOINT.path}?status=bogus`)).statusCode,
    ).toBe(400);
  });

  it('[admin-feedback.open-count-unfiltered] openCount 与当前筛选无关', async () => {
    await submit(submission());
    const resolved = submission();
    await submit(resolved);
    await pool.query("UPDATE feedback SET status = 'resolved' WHERE id = $1", [
      resolved.feedbackId,
    ]);
    for (const query of ['', '?status=resolved', '?status=all&platform=ios']) {
      expect(
        (await admin('GET', `${LIST_ADMIN_FEEDBACK_ENDPOINT.path}${query}`)).json().openCount,
      ).toBe(1);
    }
  });

  it('[admin-feedback.detail-returns-attachments] 详情原样返回随附内容与 90 天到期时刻', async () => {
    const payload = submission();
    await submit(payload);
    const response = await admin('GET', at(GET_ADMIN_FEEDBACK_ENDPOINT, payload.feedbackId));

    expect(response.statusCode).toBe(200);
    const detail = response.json();

    expect(detail).toMatchObject({
      email: 'feedback@pressay.ai',
      entry: payload.entry,
      environment: payload.environment,
      audioBytes: null,
    });
    expect(Date.parse(detail.expiresAt) - Date.parse(detail.createdAt)).toBe(FEEDBACK_RETENTION_MS);
    expect((await admin('GET', at(GET_ADMIN_FEEDBACK_ENDPOINT, randomUUID()))).statusCode).toBe(
      404,
    );
  });

  it('详情原样返回口述上下文；没有上下文时为 null', async () => {
    const full = withEntry({ context: FULL_CONTEXT });
    await submit(full);
    const partial = withEntry({
      context: { appId: 'com.tencent.xin', input: { before: '光标前' } },
    });
    await submit(partial);
    const none = withEntry({ context: null });
    await submit(none);
    const context = async (feedbackId: string) =>
      (await admin('GET', at(GET_ADMIN_FEEDBACK_ENDPOINT, feedbackId))).json().entry.context;

    expect(await context(full.feedbackId)).toEqual(FULL_CONTEXT);
    expect(await context(partial.feedbackId)).toEqual({
      appId: 'com.tencent.xin',
      input: { before: '光标前' },
    });
    expect(await context(none.feedbackId)).toBeNull();
  });

  it('存上下文之前写入的行没有 context 键，详情按 null 返回', async () => {
    const payload = submission();
    await submit(payload);
    await pool.query("UPDATE feedback SET entry_json = entry_json - 'context' WHERE id = $1", [
      payload.feedbackId,
    ]);
    const stored = await pool.query<{ entry_json: Record<string, unknown> }>(
      'SELECT entry_json FROM feedback WHERE id = $1',
      [payload.feedbackId],
    );

    expect('context' in stored.rows[0]!.entry_json).toBe(false);

    const response = await admin('GET', at(GET_ADMIN_FEEDBACK_ENDPOINT, payload.feedbackId));

    expect(response.statusCode).toBe(200);
    expect(response.json().entry).toEqual({ ...payload.entry, context: null });
  });

  it('[admin-feedback.status-records-resolver] 标记已处理记录操作者，重新打开清空', async () => {
    const payload = submission();
    await submit(payload);
    const url = at(REPLACE_ADMIN_FEEDBACK_STATUS_ENDPOINT, payload.feedbackId);

    expect((await admin('PUT', url, { status: 'resolved' })).statusCode).toBe(204);
    expect((await rows())[0]).toMatchObject({
      status: 'resolved',
      resolved_by_email: 'owner@pressay.ai',
    });
    expect((await admin('PUT', url, { status: 'open' })).statusCode).toBe(204);
    expect((await rows())[0]).toMatchObject({ status: 'open', resolved_by_email: null });
  });

  it('[admin-feedback.audio-access-audited] 每次签发播放地址写一行审计，没有录音不签发', async () => {
    const feedbackId = await attachedFeedback();
    const response = await admin('POST', at(CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT, feedbackId));

    expect(response.statusCode).toBe(200);
    expect(response.json().url).toBe(`https://store.test/feedback/${feedbackId}.ogg?get=1&ttl=300`);

    const audit = await pool.query<{ action: string; before_json: unknown; target_email: string }>(
      'SELECT action, before_json, target_email FROM admin_audit_logs',
    );

    expect(audit.rows).toEqual([
      {
        action: 'feedback_audio_accessed',
        before_json: { feedbackId, audioState: 'attached' },
        target_email: 'feedback@pressay.ai',
      },
    ]);

    const plain = submission();
    await submit(plain);

    expect(
      (await admin('POST', at(CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT, plain.feedbackId)))
        .statusCode,
    ).toBe(409);
    expect(await count('admin_audit_logs')).toBe(1);
  });

  it('[admin-feedback.delete-audited-and-purges-audio] 删除同事务删行、登记录音清除并写审计', async () => {
    const feedbackId = await attachedFeedback();
    const url = at(CREATE_ADMIN_FEEDBACK_DELETION_ENDPOINT, feedbackId);

    expect((await admin('POST', url, { reason: '用户来信要求删除' })).statusCode).toBe(204);
    expect(await count('feedback')).toBe(0);

    const purges = await pool.query<{ object_key: string }>(
      'SELECT object_key FROM feedback_audio_purges',
    );

    expect(purges.rows).toEqual([{ object_key: feedbackAudioKey(feedbackId) }]);

    const audit = await pool.query<{ action: string; reason: string; before_json: unknown }>(
      "SELECT action, reason, before_json FROM admin_audit_logs WHERE action = 'feedback_deleted'",
    );

    expect(audit.rows).toEqual([
      {
        action: 'feedback_deleted',
        reason: '用户来信要求删除',
        before_json: { feedbackId, audioState: 'attached' },
      },
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain('布署');
    expect((await admin('POST', url, { reason: '用户来信要求删除' })).statusCode).toBe(404);
  });
});

describe('留存与清除', () => {
  it('[feedback.retention] 满 90 天的行被删除，有录音的同时登记对象清除', async () => {
    const old = await attachedFeedback();
    const fresh = submission();
    await submit(fresh);
    await pool.query('UPDATE feedback SET created_at = $2 WHERE id = $1', [
      old,
      new Date(Date.now() - FEEDBACK_RETENTION_MS - 1_000),
    ]);
    __setFeedbackAudioStoreForTests(null);
    await feedbackService.sweep();

    expect((await rows()).map((row) => row.id)).toEqual([fresh.feedbackId]);
    expect(await count('feedback_audio_purges')).toBe(1);
  });

  it('[feedback.orphan-audio-reclaimed] 24 小时仍未确认的录音改记未附并登记清除', async () => {
    const payload = submission({ audioBytes: 4096 });
    await submit(payload);
    await pool.query('UPDATE feedback SET created_at = $2 WHERE id = $1', [
      payload.feedbackId,
      new Date(Date.now() - FEEDBACK_AUDIO_ORPHAN_MS - 1_000),
    ]);
    __setFeedbackAudioStoreForTests(null);
    await feedbackService.sweep();

    expect((await rows())[0]).toMatchObject({ audio_state: 'none', audio_bytes: null });
    expect(await count('feedback_audio_purges')).toBe(1);
  });

  it('[feedback.purge-deletes-objects] 对象删除成功后才移除登记，存储不可用时登记保留', async () => {
    const feedbackId = await attachedFeedback();
    await pool.query('UPDATE feedback SET created_at = $2 WHERE id = $1', [
      feedbackId,
      new Date(Date.now() - FEEDBACK_RETENTION_MS - 1_000),
    ]);
    __setFeedbackAudioStoreForTests(null);
    await feedbackService.sweep();

    expect(await count('feedback_audio_purges')).toBe(1);
    expect(objects.has(feedbackAudioKey(feedbackId))).toBe(true);
    __setFeedbackAudioStoreForTests(memoryStore());
    await feedbackService.sweep();

    expect(await count('feedback_audio_purges')).toBe(1);
    expect(objects.has(feedbackAudioKey(feedbackId))).toBe(false);
    await feedbackService.sweep(new Date(Date.now() + 2 * FEEDBACK_AUDIO_ORPHAN_MS));
    expect(await count('feedback_audio_purges')).toBe(0);
  });

  it('重复签发后注销，首次清理后的迟到上传会在授权和孤立窗口结束后再次删除', async () => {
    const payload = submission({ audioBytes: 4096 });
    await submit(payload);
    await submit(payload);
    await userRepository.deleteAccount(userId);
    await feedbackService.sweep();
    const key = feedbackAudioKey(payload.feedbackId);
    objects.set(key, 4096);
    await feedbackService.sweep();
    expect(objects.has(key)).toBe(true);
    await feedbackService.sweep(new Date(Date.now() + 2 * FEEDBACK_AUDIO_ORPHAN_MS));
    expect(objects.has(key)).toBe(false);
    expect(await count('feedback_audio_purges')).toBe(0);
  });

  it('登记复查期间不得复用原录音路径，完成后新反馈可以正常确认', async () => {
    const payload = submission({ audioBytes: 4096 });
    await submit(payload);
    await userRepository.deleteAccount(userId);
    await feedbackService.sweep();
    const key = feedbackAudioKey(payload.feedbackId);
    objects.set(key, 4096);
    expect((await submit(payload, otherToken)).statusCode).toBe(409);
    expect(await count('feedback')).toBe(0);
    expect((await confirm(payload.feedbackId, otherToken)).statusCode).toBe(404);
    await feedbackService.sweep(new Date(Date.now() + 2 * FEEDBACK_AUDIO_ORPHAN_MS));
    expect(objects.has(key)).toBe(false);
    expect((await submit(payload, otherToken)).statusCode).toBe(200);
    objects.set(key, 4096);
    expect((await confirm(payload.feedbackId, otherToken)).statusCode).toBe(204);
  });

  it('两个实例同时复查同一录音，只执行一次对象删除', async () => {
    const id = await attachedFeedback();
    await userRepository.deleteAccount(userId);
    await feedbackService.sweep();
    const key = feedbackAudioKey(id);
    objects.set(key, 4096);
    let countDeletes = 0;
    const now = new Date(Date.now() + 2 * FEEDBACK_AUDIO_ORPHAN_MS);
    __setFeedbackAudioStoreForTests({
      ...memoryStore(),
      delete: async (objectKey) => {
        countDeletes++;
        if (countDeletes === 1) await feedbackService.sweep(now);
        objects.delete(objectKey);
      },
    });
    await feedbackService.sweep(now);
    expect(countDeletes).toBe(1);
    expect(objects.has(key)).toBe(false);
    expect(await count('feedback_audio_purges')).toBe(0);
  });

  it('确认录音读取对象期间反馈被删，不能回报已附录音', async () => {
    const payload = submission({ audioBytes: 4096 });
    await submit(payload);
    __setFeedbackAudioStoreForTests({
      ...memoryStore(),
      size: async () => {
        await userRepository.deleteAccount(userId);
        return 4096;
      },
    });
    expect((await confirm(payload.feedbackId)).statusCode).toBe(404);
    expect(await count('feedback_audio_purges')).toBe(1);
  });

  it('签发过程中账户删除时不再向调用方返回上传授权', async () => {
    __setFeedbackAudioStoreForTests({
      ...memoryStore(),
      presignPut: async () => {
        await userRepository.deleteAccount(userId);
        return 'https://store.test/expired';
      },
    });
    const response = await submit(submission({ audioBytes: 4096 }));
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'conflict' });
  });

  it('销户与反馈提交重叠时，先等新反馈提交，再登记其录音路径', async () => {
    const writer = await pool.connect();
    const id = randomUUID();
    let deletion: Promise<void> | undefined;
    try {
      await writer.query('BEGIN');
      await writer.query(
        `INSERT INTO feedback (id,user_id,message,entry_json,environment_json,platform,client_version,audio_state,audio_bytes,status,created_at)
         VALUES ($1,$2,'message','{}','{}','macos','1.4.0','pending',4096,'open',now())`,
        [id, userId],
      );
      const pid = (await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      deletion = userRepository.deleteAccount(userId);
      await vi.waitFor(
        async () => {
          const waiting = await pool.query(
            'SELECT pid FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))',
            [pid],
          );
          expect(waiting.rowCount).toBeGreaterThan(0);
        },
        { timeout: 3000 },
      );
      await writer.query('COMMIT');
      await deletion;
      expect(await count('feedback')).toBe(0);
      const purges = await pool.query('SELECT object_key FROM feedback_audio_purges');
      expect(purges.rows).toEqual([{ object_key: feedbackAudioKey(id) }]);
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
      await deletion;
    }
  });

  it('[feedback.account-deletion-purges-audio] 销户级联删除反馈并登记录音清除', async () => {
    const feedbackId = await attachedFeedback();
    await submit(submission());
    await userRepository.deleteAccount(userId);

    expect(await count('feedback')).toBe(0);

    const purges = await pool.query<{ object_key: string }>(
      'SELECT object_key FROM feedback_audio_purges',
    );

    expect(purges.rows).toEqual([{ object_key: feedbackAudioKey(feedbackId) }]);
  });
});

import { productRepository } from '../../src/data-access/product.repository.js';
it('links events only for the submitting owner and excludes cancellations from health', async () => {
  const eventId = randomUUID();
  const runDiagnostics = {
    schemaVersion: 1,
    provider: 'soniox',
    fileProvider: 'elevenlabs',
    trigger: 'race',
    winner: 'none',
    attempts: [
      {
        atMs: 1000,
        manual: false,
        step: 'request',
        result: 'error',
        httpStatus: 503,
        durationMs: 3022,
      },
    ],
  } satisfies import('@pressay/contracts').RunDiagnostics;
  const event = {
    eventId,
    platform: 'ios',
    clientVersion: '1.9.0',
    mode: 'dictation',
    name: 'run_failed',
    reason: 'unknown',
    realtimeAsrResult: 'incomplete',
    fileAsrResult: 'error',
    fileAsrFailureStep: 'request',
    startKeyPressedAt: new Date().toISOString(),
    runDiagnostics,
  } as const;
  await productRepository.recordEvent(userId, event);
  const payload = withEntry({
    recordingId: eventId,
    diagnostics: {
      schemaVersion: 1,
      runDiagnostics,
      extensions: { futureMs: 45, token: 'abc', message: 'secret' },
      transcript: 'secret',
    },
  });
  expect((await submit(payload)).statusCode).toBe(200);
  const detail = await feedbackRepository.detail(payload.feedbackId);
  expect(detail?.entry.diagnostics?.extensions).toEqual({ futureMs: 45 });
  expect(JSON.stringify(detail?.entry.diagnostics)).not.toContain('secret');
  expect(detail?.linkedDiagnostics?.runDiagnostics).toMatchObject(runDiagnostics);
  expect(detail?.linkedDiagnostics).not.toHaveProperty('email');
  const other = withEntry({ recordingId: eventId });
  expect((await submit(other, otherToken)).statusCode).toBe(200);
  expect((await feedbackRepository.detail(other.feedbackId))?.linkedDiagnostics).toBeUndefined();
  const copy = withEntry({ recordingId: randomUUID(), id: eventId });
  expect((await submit(copy)).statusCode).toBe(200);
  expect((await feedbackRepository.detail(copy.feedbackId))?.linkedDiagnostics).toBeUndefined();
  const { reason, ...base } = event;
  await productRepository.recordEvent(userId, {
    ...base,
    eventId: randomUUID(),
    name: 'run_cancelled',
  });
  await productRepository.recordEvent(userId, {
    ...base,
    eventId: randomUUID(),
    name: 'run_editable_inserted',
    asrFinishResult: 'finalized',
    asrFinishWaitMs: 1201,
    realtimeAsrResult: 'succeeded',
    fileAsrResult: 'cancelled',
    stopKeyToDeliveryMs: 1670,
    runDiagnostics: { ...runDiagnostics, winner: 'realtime' },
  });
  await productRepository.recordEvent(userId, {
    ...base,
    eventId: randomUUID(),
    name: 'run_failed',
    reason,
    runDiagnostics: { ...runDiagnostics, retryCount: 2, retrySuccessCount: 1 },
  });
  const health = await productRepository.timingOverview(
    new Date(0),
    new Date(Date.now() + 60000),
    '1.9.0',
    'ios',
    userId,
  );
  expect(health.providerHealth).toEqual([
    expect.objectContaining({
      provider: 'soniox',
      fileProvider: 'elevenlabs',
      runs: 3,
      finishMs: [1201, 1201, 1201],
      overSecond: 1,
      fileAttempts: 2,
      dualFailures: 2,
      retries: 2,
      retrySuccesses: 1,
      deliveryMs: [1670, 1670, 1670],
    }),
  ]);
});
it('[feedback.safe-diagnostics] keeps the user feedback when a diagnostic snapshot is malformed or too large', async () => {
  for (const diagnostics of ['garbage', { schemaVersion: 1, items: Array(257).fill(1) }]) {
    const payload = withEntry({ diagnostics });
    expect((await submit(payload)).statusCode).toBe(200);
    const saved = await feedbackRepository.detail(payload.feedbackId);
    expect(saved?.entry.diagnostics).toBeUndefined();
    expect(saved?.message).toBe(payload.message.trim());
  }
});
