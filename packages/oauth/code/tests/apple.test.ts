import { expect, it } from 'vitest';
import { generateKeyPair, exportPKCS8, SignJWT, jwtVerify } from 'jose';
import { createAppleOAuth } from '../src/index.js';
it('exchanges Apple code with signed client secret and accepts verified relay email', async () => {
  const signing = await generateKeyPair('ES256', { extractable: true });
  const apple = await generateKeyPair('RS256');
  const token = await new SignJWT({
    email: 'relay@privaterelay.appleid.com',
    email_verified: 'true',
    nonce: 'nonce',
  })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer('https://appleid.apple.com')
    .setAudience('web.id')
    .setSubject('apple-sub')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(apple.privateKey);
  const oauth = createAppleOAuth(
    {
      clientId: 'web.id',
      teamId: 'TEAM',
      keyId: 'KEY',
      privateKey: await exportPKCS8(signing.privateKey),
      redirectUri: 'https://dev.example/api/callback',
    },
    {
      key: apple.publicKey,
      fetch: async (_url, init) => {
        const body = new URLSearchParams(String(init!.body));
        expect(body.get('code')).toBe('code');
        expect(body.has('code_verifier')).toBe(false);
        const verified = await jwtVerify(body.get('client_secret')!, signing.publicKey, {
          issuer: 'TEAM',
          audience: 'https://appleid.apple.com',
        });
        expect(verified.payload.sub).toBe('web.id');
        expect(verified.protectedHeader.kid).toBe('KEY');
        return Response.json({ id_token: token });
      },
    },
  );
  const url = new URL(
    oauth.authorizationUrl({ state: 'state', nonce: 'nonce', codeChallenge: 'unused' }),
  );
  expect(url.searchParams.get('response_mode')).toBe('form_post');
  expect(await oauth.exchange({ code: 'code', codeVerifier: 'unused', nonce: 'nonce' })).toEqual({
    subject: 'apple-sub',
    email: 'relay@privaterelay.appleid.com',
  });
  await expect(
    oauth.exchange({ code: 'code', codeVerifier: 'unused', nonce: 'wrong' }),
  ).rejects.toThrow('Apple authentication failed');
});
it.each(['issuer', 'audience', 'expired', 'unverified', 'subject', 'signature'] as const)(
  'rejects invalid Apple %s without provider details',
  async (kind) => {
    const signing = await generateKeyPair('ES256', { extractable: true });
    const apple = await generateKeyPair('RS256');
    const foreign = await generateKeyPair('RS256');
    const token = await new SignJWT({
      email: 'user@example.com',
      email_verified: kind === 'unverified' ? 'false' : true,
      nonce: 'nonce',
    })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(kind === 'issuer' ? 'https://evil.example' : 'https://appleid.apple.com')
      .setAudience(kind === 'audience' ? 'other.id' : 'web.id')
      .setSubject(kind === 'subject' ? '' : 'sub')
      .setIssuedAt()
      .setExpirationTime(kind === 'expired' ? '0s' : '5m')
      .sign(kind === 'signature' ? foreign.privateKey : apple.privateKey);
    const oauth = createAppleOAuth(
      {
        clientId: 'web.id',
        teamId: 'TEAM',
        keyId: 'KEY',
        privateKey: await exportPKCS8(signing.privateKey),
        redirectUri: 'https://dev.example/callback',
      },
      {
        key: apple.publicKey,
        fetch: async () => Response.json({ id_token: token }),
      },
    );
    await expect(
      oauth.exchange({ code: 'code', codeVerifier: 'unused', nonce: 'nonce' }),
    ).rejects.toThrow(/^Apple authentication failed$/);
  },
);
