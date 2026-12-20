import {
  contractDocumentPath,
  hasContractDocuments,
} from '../../../../packages/contracts/testing/documentation.mjs';
import {
  parseApiDocument,
  parseEntityDocument,
} from '../../../../scripts/toolchain/scripts/contracts/grammar.mjs';
import {
  CREATE_WEBSITE_SESSION_ENDPOINT,
  GET_WEBSITE_SESSION_ENDPOINT,
  WEBSITE_LOGIN_RECEIPT_HEADER,
  WEBSITE_LOGIN_RECEIPT_SCHEMA,
} from '@pressay/contracts';
import { expect, it } from 'vitest';
import { readDesktopLogin } from '../../src/lib/desktop-login';
function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}
it('[desktop-login.context] 只接受完整上下文，Google 往返恢复且十分钟后失效', () => {
  const s = storage();
  const expected = { flow: 'f'.repeat(43), challenge: 'c'.repeat(43), expires: 601000 };

  expect(
    readDesktopLogin(`#flow=${expected.flow}&challenge=${expected.challenge}`, s, 1000),
  ).toEqual(expected);
  expect(readDesktopLogin('', s, 2000)).toEqual(expected);
  expect(readDesktopLogin('', s, expected.expires)).toBeNull();
});
it('移动端可另带首屏登录方式，取值与键数之外一律拒绝', () => {
  const s = storage();
  const base = `#flow=${'f'.repeat(43)}&challenge=${'c'.repeat(43)}`;

  expect(readDesktopLogin(`${base}&method=google`, s, 1000)).toEqual({
    flow: 'f'.repeat(43),
    challenge: 'c'.repeat(43),
    expires: 601000,
    method: 'google',
  });
  expect(readDesktopLogin(`${base}&method=email`, s, 1000)?.method).toBe('email');
  expect(readDesktopLogin(`${base}&method=apple`, s, 1000)?.method).toBe('apple');
  for (const hash of [
    `${base}&method=github`,
    `${base}&method=`,
    `${base}&extra=1`,
    `${base}&method=google&method=email`,
  ]) {
    expect(readDesktopLogin(hash, s, 1000)).toBeNull();
    expect(readDesktopLogin('', s, 1000)).toBeNull();
  }
});
it('非法新上下文清除旧流程，不恢复成旧账户交接', () => {
  const s = storage();
  readDesktopLogin(`#flow=${'f'.repeat(43)}&challenge=${'c'.repeat(43)}`, s, 1000);

  expect(readDesktopLogin('#flow=bad', s, 1000)).toBeNull();
  expect(readDesktopLogin('', s, 1000)).toBeNull();
});

it('只有 64 位小写十六进制的登录回执能用于交接', () => {
  expect(WEBSITE_LOGIN_RECEIPT_SCHEMA.safeParse('ab01'.repeat(16)).success).toBe(true);
  for (const invalid of ['0'.repeat(63), '0'.repeat(65), 'A'.repeat(64), 'g'.repeat(64)]) {
    expect(WEBSITE_LOGIN_RECEIPT_SCHEMA.safeParse(invalid).success).toBe(false);
  }
});
it.skipIf(!hasContractDocuments)('官网创建和读取会话的登录回执响应头与契约匹配', async () => {
  const { readFileSync } = await import('node:fs');
  const file = 'auth-website-sessions.md';
  const doc = parseApiDocument(readFileSync(contractDocumentPath('api', file), 'utf8'), file);
  for (const meta of [CREATE_WEBSITE_SESSION_ENDPOINT, GET_WEBSITE_SESSION_ENDPOINT]) {
    const endpoint = doc.endpoints.find(
      (item) => item.method === meta.method && item.path === '/api' + meta.path,
    );
    const header = endpoint?.response.headers.find(
      (field) => field.name.toLowerCase() === WEBSITE_LOGIN_RECEIPT_HEADER,
    );
    expect(header, meta.key).toMatchObject({
      optional: meta.method === 'GET',
      type: { kind: 'scalar', name: 'string', min: 64, max: 64 },
    });
  }
});
it.skipIf(!hasContractDocuments)('客户端实体字段与机器合同匹配', async () => {
  const { readFileSync } = await import('node:fs');
  const { DESKTOP_LOGIN_CONTEXT_SCHEMA } = await import('@pressay/contracts');
  const doc = parseEntityDocument(
    readFileSync(contractDocumentPath('entities', 'desktop-login.md'), 'utf8'),
    'desktop-login.md',
  );

  expect(doc.entities[0].fields.map((f: { name: string }) => f.name).sort()).toEqual(
    Object.keys(DESKTOP_LOGIN_CONTEXT_SCHEMA.shape).sort(),
  );
});
it('存储禁用或损坏不恢复流程，过远的未来有效期也拒绝', () => {
  const s = storage();
  s.setItem('pressay.desktop-login', '{broken');

  expect(readDesktopLogin('', s, 1000)).toBeNull();
  expect(s.getItem('pressay.desktop-login')).toBeNull();
  s.setItem(
    'pressay.desktop-login',
    JSON.stringify({ flow: 'f'.repeat(43), challenge: 'c'.repeat(43), expires: 900000 }),
  );

  expect(readDesktopLogin('', s, 1000)).toBeNull();
  expect(
    readDesktopLogin(
      '',
      {
        getItem: () => {
          throw new Error();
        },
        setItem() {},
        removeItem() {
          throw new Error();
        },
      },
      1000,
    ),
  ).toBeNull();
});
