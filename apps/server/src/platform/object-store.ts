import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Unique egress owner of private object storage (platform/user-visible-outbound.ts's egress registration).
 *
 * Server never touches object bytes: Both uploading and playback go directly to the bucket via a pre-signed URL.
 * Only the address is issued here, the size of the object is checked, and the object is deleted. The credentials are parsed by the default chain of the SDK (produced as a task role).
 */

export interface ObjectStoreConfig {
  readonly bucket: string;
  readonly region: string;
}

/** All object operations used for feedback recording; testing is replaced by memory implementation. */
export interface ObjectStore {
  presignPut(
    key: string,
    input: { contentType: string; contentLength: number; expiresSeconds: number },
  ): Promise<string>;
  presignGet(key: string, expiresSeconds: number): Promise<string>;
  /** Return the number of bytes when the object exists, return null when the object does not exist. */
  size(key: string): Promise<number | null>;
  delete(key: string): Promise<void>;
}

/** Mark the type and length in the upload address: If the client changes the header or adds an extra byte, the bucket will reject it. */
const SIGNED_UPLOAD_HEADERS = new Set(['content-type', 'content-length']);

export function createObjectStore(config: ObjectStoreConfig): ObjectStore {
  const client = new S3Client({
    region: config.region,
    // Pre-signed address without request body: The default verification calculation will insert a checksum parameter into the address that the client cannot satisfy.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const Bucket = config.bucket;
  return {
    presignPut(key, input) {
      return getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket,
          Key: key,
          ContentType: input.contentType,
          ContentLength: input.contentLength,
        }),
        {
          expiresIn: input.expiresSeconds,
          signableHeaders: SIGNED_UPLOAD_HEADERS,
          unhoistableHeaders: SIGNED_UPLOAD_HEADERS,
        },
      );
    },
    presignGet(key, expiresSeconds) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket, Key: key }), {
        expiresIn: expiresSeconds,
      });
    },
    async size(key) {
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return head.ContentLength ?? null;
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode;
        if (status === 404) return null;
        throw error;
      }
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
  };
}
