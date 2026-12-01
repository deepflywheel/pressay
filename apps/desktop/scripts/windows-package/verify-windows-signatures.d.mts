export const MICROSOFT_REDISTRIBUTABLE_SIGNER: string;

export interface AuthenticodeSignature {
  readonly Status: string;
  readonly SignatureType: string;
  readonly Subject: string;
  readonly PublicKeyOid: string;
  readonly HasTimestamp: boolean;
}

export function isMicrosoftWindowsSigner(subject: unknown): boolean;

export function assessWindowsSignature(
  binary: string,
  signature: AuthenticodeSignature,
  verifyEmbedded: (binary: string) => boolean,
): string;
