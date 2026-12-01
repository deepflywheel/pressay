#!/usr/bin/env node

import { createReadStream, existsSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';

const [rootArgument, portArgument, readyFile] = process.argv.slice(2);
const port = Number(portArgument);
if (!rootArgument || !readyFile || !Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
  throw new Error('用法：windows-update-feed-server.mjs <root> <port> <ready-file>');
}

const root = realpathSync(rootArgument);
const server = createServer((request, response) => {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405).end();
      return;
    }
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    const name = pathname.slice(1);
    if (!name || name !== path.basename(name)) {
      response.writeHead(404).end();
      return;
    }
    const target = path.join(root, name);
    if (!existsSync(target)) {
      response.writeHead(404).end();
      return;
    }
    const realTarget = realpathSync(target);
    const relative = path.relative(root, realTarget);
    if (
      !relative ||
      relative.startsWith('..') ||
      path.isAbsolute(relative) ||
      !statSync(realTarget).isFile()
    ) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'content-length': statSync(realTarget).size,
      'content-type': realTarget.endsWith('.yml')
        ? 'text/yaml; charset=utf-8'
        : 'application/octet-stream',
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(realTarget).pipe(response);
  } catch (error) {
    response.writeHead(500).end(String(error));
  }
});

server.listen(port, '127.0.0.1', () => {
  writeFileSync(readyFile, `${JSON.stringify({ pid: process.pid, port })}\n`, 'utf8');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
