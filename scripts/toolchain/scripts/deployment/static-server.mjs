#!/usr/bin/env node
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const host = process.env.STATIC_HOST || '127.0.0.1';
const port = Number(process.env.STATIC_PORT || '0');
const staticRoot = process.env.STATIC_ROOT;
const spaFallback = process.env.STATIC_SPA_FALLBACK !== '0';
const routeManifestPath = process.env.STATIC_ROUTE_MANIFEST;
const notFoundDocument = process.env.STATIC_NOT_FOUND_DOCUMENT || '';
const notFoundPrefixDocuments = process.env.STATIC_NOT_FOUND_PREFIX_DOCUMENTS
  ? JSON.parse(process.env.STATIC_NOT_FOUND_PREFIX_DOCUMENTS)
  : {};

if (!staticRoot || !port) {
  console.error('STATIC_ROOT and STATIC_PORT are required.');
  process.exit(1);
}

const root = path.resolve(staticRoot);
const indexPath = path.join(root, 'index.html');

function resolveRootRelativePath(relativePath) {
  const candidate = path.resolve(root, relativePath);

  if (!candidate.startsWith(`${root}${path.sep}`) && candidate !== root) {
    return null;
  }

  return candidate;
}

const notFoundPath = notFoundDocument ? resolveRootRelativePath(notFoundDocument) : null;

const contentTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.gif', 'image/gif'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.xml', 'application/xml; charset=utf-8'],
]);

function parseRequestUrl(requestUrl) {
  return new URL(requestUrl, `http://${host}:${port}`);
}

function normalizeRoutePath(pathname) {
  const normalizedPath = path.posix.normalize(pathname);
  const withLeadingSlash = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;

  return withLeadingSlash === '/' ? '/' : withLeadingSlash.replace(/\/+$/u, '');
}

function normalizeRouteStatus(status, label) {
  if (status !== 200 && status !== 404) {
    throw new Error(`${label} must be 200 or 404.`);
  }

  return status;
}

function loadRouteManifest(manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  if (!manifest || typeof manifest !== 'object') {
    throw new Error('STATIC_ROUTE_MANIFEST must point to a JSON object.');
  }

  if (!Array.isArray(manifest.routes)) {
    throw new Error('STATIC_ROUTE_MANIFEST routes must be an array.');
  }

  const routes = new Map();
  for (const [index, route] of manifest.routes.entries()) {
    if (!route || typeof route !== 'object' || typeof route.path !== 'string') {
      throw new Error(`STATIC_ROUTE_MANIFEST routes[${index}].path must be a string.`);
    }

    const routePath = normalizeRoutePath(route.path);
    if (routes.has(routePath)) {
      throw new Error(`STATIC_ROUTE_MANIFEST contains duplicate route ${routePath}.`);
    }

    routes.set(
      routePath,
      normalizeRouteStatus(route.status, `STATIC_ROUTE_MANIFEST routes[${index}].status`),
    );
  }

  return {
    routes,
    unknownRouteStatus: normalizeRouteStatus(
      manifest.unknownRouteStatus,
      'STATIC_ROUTE_MANIFEST unknownRouteStatus',
    ),
  };
}

const routeManifest = routeManifestPath ? loadRouteManifest(path.resolve(routeManifestPath)) : null;

function resolveRequestPath(requestUrl) {
  const parsedUrl = parseRequestUrl(requestUrl);
  const decodedPath = decodeURIComponent(parsedUrl.pathname);
  const normalizedPath = path.normalize(decodedPath).replace(/^(\.\.[/\\])+/, '');
  const candidate = path.resolve(root, `.${normalizedPath}`);

  if (!candidate.startsWith(`${root}${path.sep}`) && candidate !== root) {
    return null;
  }

  return candidate;
}

function resolveRouteStatus(requestUrl) {
  if (!routeManifest) {
    return 200;
  }

  const parsedUrl = parseRequestUrl(requestUrl);
  const routePath = normalizeRoutePath(decodeURIComponent(parsedUrl.pathname));
  const routeStatus = routeManifest.routes.get(routePath);

  if (typeof routeStatus === 'number') {
    return routeStatus;
  }

  if (path.posix.extname(routePath)) {
    return null;
  }

  return routeManifest.unknownRouteStatus;
}

function cacheControlFor(filePath) {
  if (path.basename(filePath) === 'index.html') {
    return 'no-cache';
  }

  if (/[/\\]static[/\\]/u.test(filePath)) {
    return 'public, max-age=31536000, immutable';
  }

  return 'public, max-age=3600';
}

async function sendFile(response, filePath, { method = 'GET', statusCode = 200 } = {}) {
  const stat = statSync(filePath);
  const extension = path.extname(filePath).toLowerCase();

  response.writeHead(statusCode, {
    'Cache-Control': cacheControlFor(filePath),
    'Content-Length': stat.size,
    'Content-Type': contentTypes.get(extension) || 'application/octet-stream',
  });

  if (method === 'HEAD') {
    response.end();
    return;
  }

  createReadStream(filePath).pipe(response);
}

async function sendText(response, statusCode, body, method = 'GET') {
  response.writeHead(statusCode, {
    'Cache-Control': 'no-cache',
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'text/plain; charset=utf-8',
  });

  if (method === 'HEAD') {
    response.end();
    return;
  }

  response.end(body);
}

function resolveNotFoundPath(requestUrl) {
  const parsedUrl = parseRequestUrl(requestUrl);
  const routePath = normalizeRoutePath(decodeURIComponent(parsedUrl.pathname));

  if (path.posix.extname(routePath)) {
    return null;
  }

  const matchingPrefix = Object.keys(notFoundPrefixDocuments)
    .sort((a, b) => b.length - a.length)
    .find((prefix) => parsedUrl.pathname.startsWith(prefix));

  if (matchingPrefix) {
    const prefixedPath = resolveRootRelativePath(notFoundPrefixDocuments[matchingPrefix]);
    if (prefixedPath && existsSync(prefixedPath) && statSync(prefixedPath).isFile()) {
      return prefixedPath;
    }
  }

  if (notFoundPath && existsSync(notFoundPath) && statSync(notFoundPath).isFile()) {
    return notFoundPath;
  }

  return null;
}

const server = createServer(async (request, response) => {
  try {
    const method = request.method || 'GET';

    if (request.url === '/healthz') {
      await sendText(response, 200, 'ok\n', method);
      return;
    }

    const requestPath = resolveRequestPath(request.url || '/');
    if (!requestPath) {
      await sendText(response, 403, 'forbidden\n', method);
      return;
    }

    const routeStatus = resolveRouteStatus(request.url || '/');
    let filePath = requestPath;
    if (existsSync(filePath) && statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }

    if (existsSync(filePath) && statSync(filePath).isFile()) {
      await sendFile(response, filePath, {
        method,
        statusCode: routeStatus ?? 200,
      });
      return;
    }

    if (spaFallback && routeStatus !== null && existsSync(indexPath)) {
      const fallbackPath =
        routeStatus === 404 ? (resolveNotFoundPath(request.url || '/') ?? indexPath) : indexPath;

      await sendFile(response, fallbackPath, {
        method,
        statusCode: routeStatus,
      });
      return;
    }

    const fallback404Path = resolveNotFoundPath(request.url || '/');
    if (fallback404Path) {
      await sendFile(response, fallback404Path, { method, statusCode: 404 });
      return;
    }

    await sendText(response, 404, 'not found\n', method);
  } catch (error) {
    console.error(error);
    await sendText(response, 500, 'internal server error\n', request.method || 'GET');
  }
});

server.listen(port, host, () => {
  const scriptName = path.basename(fileURLToPath(import.meta.url));
  console.log(`${scriptName} serving ${root} at http://${host}:${port}`);
});
