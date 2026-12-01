/**
 * Protocol for invoking the desktop app from the website.
 *
 * Production environment only registers `pressay`, while the development environment registers only `pressay-dev`. Both environments require triggering events (Google's callback mechanism, or event triggering after retrieval).
 * Each party writes a triple, and the protocol name must be modified to cover every detail. The protocol name and host rules now appear only once here.
 */
export type DesktopScheme = 'pressay' | 'pressay-dev';

/** RFC 1918 Private IPv4; the hostname provided by the browser is in standard dotted decimal format. */
const PRIVATE_IPV4 = /^(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}$/u;

/**
 * The local development server is fixedly bound to 127.0.0.1, with the default development version enabled; the Google completion page can explicitly return a local debugging version.
 * Develop private IPv4 address for local area network: Use the development station over the local area network, only for development versions.
 * The official pressay.ai platform only allows the official version; if you do not provide the Profile, a call will be triggered after receiving the item, maintaining the default protocol of each host.
 * No other hosts (localhost, preview domain name, fake server) should trigger the App—mistaking the protocol will result in opening another set of Apps.
 */
export function desktopSchemeForHost(
  hostname: string,
  profile?: string | null,
  development: boolean = import.meta.env.DEV,
): DesktopScheme | null {
  if (hostname === '127.0.0.1') {
    if (profile === 'production') return 'pressay';
    if (profile === undefined || profile === 'development') return 'pressay-dev';
  }
  if (
    development &&
    PRIVATE_IPV4.test(hostname) &&
    (profile === undefined || profile === 'development')
  )
    return 'pressay-dev';
  if (hostname === 'pressay.ai' && (profile === undefined || profile === 'production'))
    return 'pressay';
  return null;
}

/** Only the `fragment:query` information is recorded in the server logs and Referer headers. The rest of the information is not recorded. */
export function handoffDeepLink(scheme: DesktopScheme, ticket: string): string {
  return `${scheme}://auth/handoff#ticket=${ticket}`;
}
