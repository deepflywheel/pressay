import { randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';
delete process.env['DF_FEEDBACK_ENABLED'];
delete process.env['DF_FEEDBACK_AUDIO_BUCKET'];

import { CREATE_FEEDBACK_ENDPOINT } from '@pressay/contracts';
import type { Pool } from 'pg';

import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { registerFeedbackRoutes } from '../../src/modules/feedback/route.js';
import { feedbackService } from '../../src/modules/feedback/service.js';
import { createObjectStore } from '../../src/platform/object-store.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/** Power switch is defaulted to off: Before external disclosure, no client can write feedback to the server. */

let pool: Pool;
let token: string;
const apps = new Set<ReturnType<typeof Fastify>>();

afterEach(async () => {
  await Promise.all([...apps].map((instance) => instance.close()));
  apps.clear();
});

useIsolatedDatabase(async (database) => {
  pool = database.pool;
  const user = await userRepository.findOrCreateByEmail('feedback-off@pressay.ai');
  token = (await sessionRepository.create(user.id, 3_600)).token;
});

describe('反馈未开放', () => {
  it('[feedback.disabled-is-forbidden] 未开放时拒绝提交且不落库，能力如实下发', async () => {
    const instance = Fastify();
    apps.add(instance);
    registerFeedbackRoutes(instance);
    const response = await instance.inject({
      method: 'POST',
      url: CREATE_FEEDBACK_ENDPOINT.path,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        feedbackId: randomUUID(),
        message: '无法提交',
        entry: {
          id: 'run-1',
          recordingId: null,
          mode: 'dictation',
          inputMode: null,
          status: 'inserted',
          delivery: null,
          text: '正文',
          transcript: null,
          original: null,
          instruction: null,
          appName: null,
          context: null,
          detectedLanguage: null,
          durationMs: 1,
          wordCount: 1,
          createdAt: '2026-11-16T03:00:00.000Z',
          asrComplete: null,
          recording: null,
        },
        environment: {
          platform: 'ios',
          clientVersion: '1.4.0',
          osVersion: 'iOS 27.1',
          deviceModel: null,
          locale: 'en-US',
          microphoneName: null,
          microphonePermission: null,
          accessibilityPermission: null,
          keyboardEnabled: true,
          keyboardFullAccess: false,
        },
        audioBytes: null,
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('forbidden');
    expect(
      Number(
        (await pool.query<{ total: string }>('SELECT count(*) AS total FROM feedback')).rows[0]
          ?.total,
      ),
    ).toBe(0);
    expect(feedbackService.capabilities()).toMatchObject({ enabled: false, audio: false });
  });
});

describe('对象存储预签名', () => {
  it('上传地址签入类型与长度，指向该桶的对象路径', async () => {
    process.env['AWS_ACCESS_KEY_ID'] = 'AKIA' + 'IOSFODNN7EXAMPLE';
    process.env['AWS_SECRET_ACCESS_KEY'] = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    try {
      const store = createObjectStore({ bucket: 'df-feedback-audio', region: 'us-west-2' });
      const put = new URL(
        await store.presignPut('feedback/abc.ogg', {
          contentType: 'audio/ogg',
          contentLength: 4096,
          expiresSeconds: 900,
        }),
      );

      expect(put.host).toBe('df-feedback-audio.s3.us-west-2.amazonaws.com');
      expect(put.pathname).toBe('/feedback/abc.ogg');
      expect(put.searchParams.get('X-Amz-Expires')).toBe('900');
      expect(put.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
      // No verification and parameters that the client cannot meet should be included in the address.
      expect(
        [...put.searchParams.keys()].filter((name) => name.toLowerCase().includes('checksum')),
      ).toEqual([]);
      const get = new URL(await store.presignGet('feedback/abc.ogg', 300));

      expect(get.searchParams.get('X-Amz-Expires')).toBe('300');
      expect(get.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    } finally {
      delete process.env['AWS_ACCESS_KEY_ID'];
      delete process.env['AWS_SECRET_ACCESS_KEY'];
    }
  });
});
