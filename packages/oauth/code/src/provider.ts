// Identity and provider Contract
export interface GoogleIdentity {
  readonly subject: string;
  readonly email: string;
}

export interface OAuthProvider {
  authorizationUrl(input: { state: string; nonce: string; codeChallenge: string }): string;
  exchange(input: { code: string; codeVerifier: string; nonce: string }): Promise<GoogleIdentity>;
}
