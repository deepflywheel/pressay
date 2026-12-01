import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS } from '@pressay/contracts';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

/** Only unexpired limits are simulated; the actual server boundary is verified by speech.live-grants-capped-per-account. */
export async function startTicketLifecycleFixture() {
  const evidence = { requests: [], states: [], errors: [], warmSyncs: 0 };
  let issued = 0;
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'POST' && request.url === '/events') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const event = JSON.parse(body);
      if (event.states?.length > evidence.states.length) evidence.states = event.states;
      if (event.code) evidence.errors.push(event);
      if (event.warmSyncs > evidence.warmSyncs) evidence.warmSyncs = event.warmSyncs;
      response.end('{}');
      return;
    }
    if (request.method !== 'POST' || request.url !== '/tickets') {
      response.writeHead(404).end('{}');
      return;
    }
    const status = issued >= 8 ? 429 : 200;
    evidence.requests.push({ status, issued: status === 200 ? ++issued : issued });
    if (status === 429) {
      response.setHeader('Retry-After', '60');
      response
        .writeHead(status)
        .end(JSON.stringify({ code: 'rate_limited', message: 'fixture cap' }));
      return;
    }
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    const runId = randomUUID();
    response.end(
      JSON.stringify({
        runId,
        ticket: `ticket-lifecycle-${issued}`,
        channelPath: `/ws/speech/runs/${runId}`,
        expiresAt,
        providerGrant: {
          version: 1,
          provider: 'soniox',
          model: 'stt-rt-v5',
          region: 'us',
          credentialSecret: 'simulator-fixture-not-a-real-key',
          websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
          expiresAt,
          maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
        },
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    evidence,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
