// Identity and provider Contract
export type { GoogleIdentity, OAuthProvider } from './provider.js';

// Google Login
export { createGoogleOAuth } from './google.js';
export type { GoogleOAuth, GoogleOAuthConfig } from './google.js';

// Apple Login
export { createAppleOAuth, type AppleOAuthConfig } from './apple.js';

// Login handshake and PKCE
export { pkceChallenge, randomSecret } from './pkce.js';
export {
  createOAuthHandshake,
  secretHash,
  type OAuthFlow,
  type OAuthFlowStore,
} from './handshake.js';

// Desktop login coordination
export { createDesktopOAuth } from './desktop.js';
