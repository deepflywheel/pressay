// Validate dotenv key names before SOPS runs. A partial pair must never fall back to an SDK profile.
const accessKeys = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'];
const awsIdentity =
  /(?:^|_)AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN|SECURITY_TOKEN|PROFILE|DEFAULT_PROFILE|CONFIG_FILE|SHARED_CREDENTIALS_FILE|ROLE_ARN|WEB_IDENTITY_TOKEN_FILE|CONTAINER_(?:CREDENTIALS_.+|AUTHORIZATION_.+)|BEARER_TOKEN_BEDROCK)$/iu;

export function assertAwsAccess(source, { app, stage, isPrivate }) {
  const developmentServer = app === 'server' && stage === 'dev' && isPrivate;
  const expected = new Set(accessKeys);
  for (const line of source.split(/\r?\n/u)) {
    const separator = line.indexOf('=');
    if (separator < 1 || line.trimStart().startsWith('#')) continue;
    const key = line
      .slice(0, separator)
      .trim()
      .replace(/^export\s+/u, '');
    if (!awsIdentity.test(key)) continue;
    if (!developmentServer || !expected.delete(key)) {
      throw new Error(
        'AWS credentials are restricted to one access key pair in the private development server ENV',
      );
    }
    if (!line.slice(separator + 1).startsWith('ENC[AES256_GCM,')) {
      throw new Error('AWS development credentials must be encrypted with SOPS');
    }
  }
  if (developmentServer && expected.size) {
    throw new Error('Missing development server credentials: ' + [...expected].join(', '));
  }
}
