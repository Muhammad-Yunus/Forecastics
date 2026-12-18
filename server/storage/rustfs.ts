import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import fs from 'node:fs';
import path from 'node:path';

const endpoint = process.env['RUSTFS_ENDPOINT']?.trim();
const accessKeyId = process.env['RUSTFS_ACCESS_KEY']?.trim();
const secretAccessKey = process.env['RUSTFS_SECRET_KEY']?.trim();
const bucket = process.env['RUSTFS_BUCKET']?.trim() || 'foresense-artifacts';
const region = process.env['RUSTFS_REGION']?.trim() || 'us-east-1';

const localObjectRoot = path.resolve(process.cwd(), '.foresense', 'objects');

let s3Client: S3Client | null = null;
let rustfsAvailable = false;

function getS3Client(): S3Client | null {
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    return null;
  }
  if (!s3Client) {
    s3Client = new S3Client({
      endpoint,
      region,
      forcePathStyle: true,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
  }
  return s3Client;
}

function resolveSafeLocalPath(key: string): string {
  const sanitized = key.replace(/^\/+/, '').replace(/\.\./g, '_');
  const resolved = path.resolve(localObjectRoot, sanitized);
  if (!resolved.startsWith(localObjectRoot + path.sep) && resolved !== localObjectRoot) {
    throw new Error('Invalid object storage key');
  }
  return resolved;
}

async function ensureBucketExists(client: S3Client): Promise<boolean> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    rustfsAvailable = true;
    return true;
  } catch {
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      rustfsAvailable = true;
      return true;
    } catch {
      rustfsAvailable = false;
      return false;
    }
  }
}

export async function putObject(
  key: string,
  body: Buffer | string,
  contentType = 'application/octet-stream',
): Promise<{ key: string; engine: 'rustfs' | 'local' }> {
  const buffer = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const client = getS3Client();

  if (client) {
    try {
      const ok = await ensureBucketExists(client);
      if (ok) {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: buffer,
            ContentType: contentType,
          }),
        );
        return { key, engine: 'rustfs' };
      }
    } catch (err) {
      console.warn('RustFS PutObject fallback to local store:', err instanceof Error ? err.message : err);
    }
  }

  const localPath = resolveSafeLocalPath(key);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, buffer);
  return { key, engine: 'local' };
}

export async function getObject(key: string): Promise<Buffer | null> {
  const client = getS3Client();

  if (client) {
    try {
      const res = await client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
      if (res.Body) {
        const bytes = await res.Body.transformToByteArray();
        return Buffer.from(bytes);
      }
    } catch {
      // Fallback to local artifact store if present
    }
  }

  const localPath = resolveSafeLocalPath(key);
  if (fs.existsSync(localPath)) {
    return fs.readFileSync(localPath);
  }
  return null;
}

export async function deleteObject(key: string): Promise<void> {
  const client = getS3Client();
  if (client) {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    } catch {
      // ignore
    }
  }

  const localPath = resolveSafeLocalPath(key);
  if (fs.existsSync(localPath)) {
    fs.unlinkSync(localPath);
  }
}

export async function getObjectStorageStatus(): Promise<{
  rustfsConfigured: boolean;
  rustfsConnected: boolean;
  bucket: string;
}> {
  const client = getS3Client();
  if (!client) {
    return { rustfsConfigured: false, rustfsConnected: false, bucket };
  }
  const connected = await ensureBucketExists(client);
  return {
    rustfsConfigured: true,
    rustfsConnected: connected || rustfsAvailable,
    bucket,
  };
}
