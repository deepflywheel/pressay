/**
 * Reused Admin development proxy inputs; static production artifacts do not consume development API addresses.
 * @param {NodeJS.ProcessEnv} input
 */
export function devServerOrigin(input = process.env) {
  const fallback = 'http://127.0.0.1:10040';
  if (input.NODE_ENV === 'production') return fallback;
  const configured = input.PRESSAY_SERVER_ORIGIN;
  if (!configured) return fallback;
  let url;
  try {
    url = new URL(configured);
  } catch {
    throw new Error('PRESSAY_SERVER_ORIGIN 必须为本机 HTTP Origin');
  }
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('PRESSAY_SERVER_ORIGIN 必须为本机 HTTP Origin');
  }
  return url.origin;
}
