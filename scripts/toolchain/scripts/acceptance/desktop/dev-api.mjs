/**
 * A second client of the development backend for cases that need "another device on the same
 * account": it signs in with the development test account's fixed code, the way a second device
 * would, and talks to the account endpoints directly. It stands for the server side of that other
 * device only; what the other device's own interface shows is not judged through it.
 *
 * Every session it opens is closed again (`close`), so the per-account session limit is not used up.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEV_ACCOUNT_SOURCE = 'packages/dev-account/releases/0.2.0/source/src/index.ts';

/** The development test accounts and their fixed code, read from the product source. */
export function devAccounts(appRoot) {
  const source = readFileSync(path.join(appRoot, DEV_ACCOUNT_SOURCE), 'utf8');
  const constant = (name) => source.match(new RegExp(`${name} = '([^']+)'`, 'u'))?.[1] ?? null;
  const emails = [
    constant('DF_DEV_TEST_ACCOUNT_EMAIL'),
    constant('DF_DEV_BILLING_TEST_ACCOUNT_EMAIL'),
  ];
  const code = constant('DF_DEV_TEST_ACCOUNT_OTP');
  if (emails.includes(null) || !/^\d{6}$/u.test(code ?? '')) {
    throw new Error(`development test accounts not found in ${DEV_ACCOUNT_SOURCE}`);
  }
  return { emails, code };
}

/** Opens a session for `email` against the backend on `backendPort`. */
export async function openDevSession({
  appRoot,
  backendPort,
  email,
  client = 'pressay-macos/0.0.0',
}) {
  const base = `http://127.0.0.1:${backendPort}/api`;
  const { code } = devAccounts(appRoot);
  const json = { 'content-type': 'application/json', 'x-df-client': client };
  const post = async (route, body, headers = json) => {
    const response = await fetch(base + route, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`POST ${route} answered ${response.status}`);
    return response.json();
  };
  const challenge = await post('/v1/auth/email-otp/challenges', { email });
  const { session } = await post('/v1/auth/sessions', {
    grantType: 'email_otp',
    challengeToken: challenge.challengeToken,
    emailOtpCode: code,
  });
  const authorized = { 'x-df-client': client, authorization: `Bearer ${session.accessToken}` };
  return {
    async request(method, route, body) {
      const response = await fetch(base + route, {
        method,
        headers: body === undefined ? authorized : { ...authorized, ...json },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`${method} ${route} answered ${response.status}`);
      return response.status === 204 ? null : response.json();
    },
    /** Words of the account dictionary that are not deleted. */
    async words() {
      const listing = await this.request('GET', '/v1/dictionary/entries');
      return listing.entries.filter((entry) => !entry.deletedAt).map((entry) => entry.word);
    },
    async preferences() {
      return (await this.request('GET', '/v1/me')).preferences;
    },
    setPreferences(patch) {
      return this.request('PATCH', '/v1/me/preferences', patch);
    },
    close: () =>
      fetch(`${base}/v1/auth/sessions/current`, { method: 'DELETE', headers: authorized }),
  };
}

/**
 * Runs SQL in the development database container named with `--db-container`. Only for rows the
 * product reads but offers no development endpoint for (the client version policy).
 */
export function devSql(container, sql) {
  return execFileSync(
    'docker',
    ['exec', container, 'psql', '-U', 'pressay', '-d', 'pressay', '-Atc', sql],
    { encoding: 'utf8' },
  ).trim();
}

/** Half a second of 16 kHz mono silence as a WAV file. */
function silentWav() {
  const samples = 8000;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

let fileAsrProbe = null;

/**
 * Whether the file recognition provider behind the development backend accepts requests at all,
 * asked once per run with the backend's own grant and half a second of silence (the same direct
 * upload the client makes). Cases that end in file recognition (backup recognition, retry from
 * history) record their criteria as not judged when it does not: a provider account out of
 * credits is an environment fact, not a product result. Resolves to `{ available, detail }`.
 */
export function probeFileAsr({ appRoot, backendPort }) {
  fileAsrProbe ??= (async () => {
    const session = await openDevSession({
      appRoot,
      backendPort,
      email: devAccounts(appRoot).emails[0],
    });
    const requestId = `acceptance-probe-${Date.now().toString(36)}`;
    try {
      const { grant } = await session.request('POST', '/v1/speech/files/grant', { requestId });
      if (!grant) return { available: false, detail: '开发后端没有发出文件识别授权' };
      const form = new FormData();
      form.append('model_id', grant.model);
      form.append('file', new Blob([silentWav()], { type: 'audio/wav' }), 'probe.wav');
      const response = await fetch(
        `https://api.elevenlabs.io/v1/speech-to-text?token=${encodeURIComponent(grant.credentialSecret)}`,
        { method: 'POST', body: form, signal: AbortSignal.timeout(20_000) },
      );
      const body = await response.text();
      const code = body.match(/"code":"([^"]+)"/u)?.[1];
      return response.ok
        ? { available: true, detail: '文件识别供应商可用' }
        : {
            available: false,
            detail: `文件识别供应商拒绝请求（HTTP ${response.status}${code ? `，${code}` : ''}）`,
          };
    } catch (error) {
      return { available: false, detail: `文件识别探测失败：${error.message}` };
    } finally {
      await session
        .request('POST', '/v1/speech/files/complete', { requestId, status: 'abandoned' })
        .catch(() => {});
      await session.close();
    }
  })();
  return fileAsrProbe;
}
