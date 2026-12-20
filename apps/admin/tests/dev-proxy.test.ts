import { once } from 'node:events';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createViteServer } from 'vite';
import { expect, it, onTestFinished, vi } from 'vitest';

// Loading the app config must never acquire or release a developer's port lease.
vi.mock('@deepflywheel/ports', () => ({ resolveDevPort: async () => 0 }));

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  onTestFinished(() => server[Symbol.asyncDispose]());
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  return '127.0.0.1:' + address.port;
}

it('preserves the browser Host and Origin for the Admin API origin check', async () => {
  const upstream = await listen(
    createHttpServer(({ headers }, response) => {
      response.end(JSON.stringify({ host: headers.host, origin: headers.origin }));
    }),
  );
  vi.stubEnv('PRESSAY_SERVER_ORIGIN', 'http://' + upstream);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { default: config } = await import('../vite.config');
  const vite = await createViteServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null, proxy: config.server?.proxy },
    optimizeDeps: { noDiscovery: true },
  });
  onTestFinished(() => vite.close());
  const host = await listen(createHttpServer(vite.middlewares));

  for (const origin of ['http://' + host, 'https://other.invalid']) {
    const response = await fetch('http://' + host + '/api/v1/admin/auth/sessions', {
      method: 'POST',
      headers: { origin },
    });
    expect(await response.json()).toEqual({ host, origin });
  }
});
