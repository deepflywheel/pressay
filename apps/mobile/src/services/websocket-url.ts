export function makeWebSocketUrl(baseUrl: string, path: string, ticket: string): string {
  // React Native/Hermes URL polyfill does not implement protocol setters. Here is the API.
  // The base is fixed at the origin, which allows for controlled protocol replacement without the need to load additional polyfill functions during keyboard cold start.
  const socketOrigin = baseUrl
    .replace(/^http:/, 'ws:')
    .replace(/^https:/, 'wss:')
    .replace(/\/$/, '');
  return `${socketOrigin}${path}?ticket=${encodeURIComponent(ticket)}`;
}
