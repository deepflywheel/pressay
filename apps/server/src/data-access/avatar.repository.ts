import { randomUUID } from 'node:crypto';
import { getPool } from '../platform/db/database.js';

const limit = 256 * 1024;
const pending = new Map<string, Promise<Buffer | null>>();

export function googlePicture(input?: string): string | null {
  if (!input || input.length > 2048 || !URL.canParse(input)) return null;
  const url = new URL(input);
  return url.protocol === 'https:' &&
    /^lh[0-9]+\.googleusercontent\.com$/.test(url.hostname) &&
    !url.port &&
    !url.username &&
    !url.password
    ? url.href
    : null;
}

export function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  return null;
}

export async function downloadAvatar(source: string): Promise<Buffer> {
  const url = googlePicture(source);
  if (!url) throw new Error('Invalid avatar source');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4000) });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Avatar unavailable');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new Error('Avatar too large');
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  const type = imageType(bytes);
  if (!type || type !== response.headers.get('content-type')?.split(';')[0])
    throw new Error('Invalid avatar');
  return bytes;
}

async function readAvatar(id: string, version: string) {
  const db = getPool();
  const {
    rows: [row],
  } = await db.query<{
    avatar_url: string;
    avatar_bytes: Buffer | null;
    avatar_checked_at: Date | null;
    checked: string | null;
  }>(
    'SELECT avatar_url,avatar_bytes,avatar_checked_at,avatar_checked_at::text AS checked FROM users WHERE id=$1 AND avatar_version=$2',
    [id, version],
  );
  if (!row) return null;
  const cached = row.avatar_bytes;
  if (
    row.avatar_checked_at &&
    Date.now() - row.avatar_checked_at.getTime() < (cached ? 86400000 : 60000)
  )
    return cached;
  const bytes = await downloadAvatar(row.avatar_url).catch(() => cached);
  // Compare both the revision and check time to discard late results from other instances.
  const next = cached && bytes && !cached.equals(bytes) ? randomUUID() : version;
  const result = await db.query(
    `UPDATE users SET avatar_bytes=$3,avatar_version=$4,avatar_checked_at=now()
    WHERE id=$1 AND avatar_version=$2 AND avatar_checked_at IS NOT DISTINCT FROM $5`,
    [id, version, bytes, next, row.checked],
  );
  return result.rowCount ? bytes : null;
}

export function loadAvatar(id: string, version: string) {
  const key = id + ':' + version;
  const existing = pending.get(key);
  if (existing) return existing;
  const operation = readAvatar(id, version).finally(() => pending.delete(key));
  pending.set(key, operation);
  return operation;
}
