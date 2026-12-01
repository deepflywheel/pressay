import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import { ANSWER_ONBOARDING_SURVEY_ENDPOINT } from '@pressay/contracts';
import type { Pool } from 'pg';

import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { registerProductRoutes } from '../../src/modules/product/route.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/**
 * Guide Questionnaire.
 *
 * Guide each page to "continue" and only submit this question: write only in the column that is specifically asked for.
 * Otherwise, the user closes the window and answers the subsequent questions another day. The answers given earlier will be reset to empty.
 */

let pool: Pool;
let userId: string;
let token: string;
const apps = new Set<ReturnType<typeof Fastify>>();

function app() {
  const instance = Fastify();
  apps.add(instance);
  registerProductRoutes(instance);
  return instance;
}

afterEach(async () => {
  await Promise.all([...apps].map((instance) => instance.close()));
  apps.clear();
});

useIsolatedDatabase(async (database) => {
  pool = database.pool;
  const user = await userRepository.findOrCreateByEmail('survey@pressay.ai');
  userId = user.id;
  token = (await sessionRepository.create(user.id, 3_600)).token;
});

async function answer(payload: Record<string, unknown>, bearer: string | null = token) {
  return app().inject({
    method: 'PATCH',
    url: ANSWER_ONBOARDING_SURVEY_ENDPOINT.path,
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
    payload,
  });
}

async function surveyRows() {
  const result = await pool.query<{
    source: string | null;
    role: string | null;
    industry: string | null;
    platform: string;
    locale: string;
  }>('SELECT source, role, industry, platform, locale FROM onboarding_surveys WHERE user_id = $1', [
    userId,
  ]);
  return result.rows;
}

async function otherNotes() {
  const result = await pool.query<{
    source_other: string | null;
    role_other: string | null;
    industry_other: string | null;
  }>('SELECT source_other, role_other, industry_other FROM onboarding_surveys WHERE user_id = $1', [
    userId,
  ]);
  return result.rows;
}

describe('引导问卷', () => {
  it('[onboarding-survey.answer-merges-by-question] 逐题写入只改被问到的那一题，每个账户只有一行', async () => {
    expect(
      (
        await answer({
          question: 'source',
          answer: 'xiaohongshu',
          platform: 'macos',
          locale: 'zh-CN',
        })
      ).statusCode,
    ).toBe(204);
    expect(await surveyRows()).toEqual([
      { source: 'xiaohongshu', role: null, industry: null, platform: 'macos', locale: 'zh-CN' },
    ]);

    expect(
      (
        await answer({
          question: 'role',
          answer: 'product_design',
          platform: 'macos',
          locale: 'zh-CN',
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await answer({
          question: 'industry',
          answer: 'technology',
          platform: 'macos',
          locale: 'zh-CN',
        })
      ).statusCode,
    ).toBe(204);
    expect(await surveyRows()).toEqual([
      {
        source: 'xiaohongshu',
        role: 'product_design',
        industry: 'technology',
        platform: 'macos',
        locale: 'zh-CN',
      },
    ]);
  });

  it('[onboarding-survey.latest-answer-wins] 重答覆盖旧答案，平台与界面语言取最近一次', async () => {
    await answer({ question: 'source', answer: 'x', platform: 'macos', locale: 'zh-CN' });
    await answer({ question: 'role', answer: 'writer', platform: 'macos', locale: 'zh-CN' });
    await answer({ question: 'source', answer: 'linkedin', platform: 'windows', locale: 'en-US' });

    expect(await surveyRows()).toEqual([
      { source: 'linkedin', role: 'writer', industry: null, platform: 'windows', locale: 'en-US' },
    ]);
  });

  it('选「其他」可带一句自填说明，去首尾空白后存下；改答别项时旧说明一并清空', async () => {
    const saved = await answer({
      question: 'source',
      answer: 'other',
      otherText: '  即刻  ',
      platform: 'macos',
      locale: 'zh-CN',
    });

    expect(saved.statusCode).toBe(204);
    expect(await surveyRows()).toMatchObject([{ source: 'other' }]);
    expect(await otherNotes()).toEqual([
      { source_other: '即刻', role_other: null, industry_other: null },
    ]);

    await answer({ question: 'source', answer: 'x', platform: 'macos', locale: 'zh-CN' });

    expect(await surveyRows()).toMatchObject([{ source: 'x' }]);
    expect(await otherNotes()).toEqual([
      { source_other: null, role_other: null, industry_other: null },
    ]);
  });

  it('[onboarding-survey.other-text-only-with-other] 答案不是「其他」却带自填说明，按 invalid_request 拒绝且不落库', async () => {
    const response = await answer({
      question: 'role',
      answer: 'writer',
      otherText: '作家',
      platform: 'macos',
      locale: 'zh-CN',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });
    expect(await surveyRows()).toEqual([]);
  });

  it('只收契约内的形状：题目与答案不配、越界取值、说明超长或全是空白、夹带未知字段都整体拒绝且不落库', async () => {
    const rejected = [
      // Industry options are answered in channel questions.
      { question: 'source', answer: 'technology', platform: 'macos', locale: 'zh-CN' },
      { question: 'role', answer: 'astronaut', platform: 'macos', locale: 'zh-CN' },
      {
        question: 'source',
        answer: 'other',
        platform: 'macos',
        locale: 'zh-CN',
        otherText: '字'.repeat(29),
      },
      { question: 'source', answer: 'other', platform: 'macos', locale: 'zh-CN', otherText: '   ' },
      { question: 'source', answer: 'other', platform: 'macos', locale: 'zh-CN', note: '朋友圈' },
      { question: 'hobby', answer: 'other', platform: 'macos', locale: 'zh-CN' },
      { question: 'industry', answer: 'media', platform: 'macos' },
    ];
    for (const payload of rejected)
      expect((await answer(payload)).statusCode, JSON.stringify(payload)).toBe(400);

    expect(await surveyRows()).toEqual([]);
  });

  it('未登录请求提交引导问卷时返回 401', async () => {
    const response = await answer(
      { question: 'source', answer: 'ai_tools', platform: 'macos', locale: 'en-US' },
      null,
    );

    expect(response.statusCode).toBe(401);
    expect(await surveyRows()).toEqual([]);
  });
});
