import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let cachedKey: Buffer | null = null;

function getMasterKey(): Buffer {
  if (cachedKey) return cachedKey;

  const envKey = process.env['FORESENSE_MASTER_KEY']?.trim();
  if (envKey) {
    if (/^[0-9a-fA-F]{64}$/.test(envKey)) {
      cachedKey = Buffer.from(envKey, 'hex');
      return cachedKey;
    }
    cachedKey = crypto.createHash('sha256').update(envKey).digest();
    return cachedKey;
  }

  const keyDir = path.resolve(process.cwd(), '.foresense');
  const keyFile = path.join(keyDir, '.master.key');
  try {
    fs.mkdirSync(keyDir, { recursive: true });
    if (fs.existsSync(keyFile)) {
      const hex = fs.readFileSync(keyFile, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) {
        cachedKey = Buffer.from(hex, 'hex');
        return cachedKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
    cachedKey = generated;
    return cachedKey;
  } catch {
    cachedKey = crypto.randomBytes(32);
    return cachedKey;
  }
}

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(ciphertext: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 3) return '';
  try {
    const key = getMasterKey();
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const encrypted = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateApiToken(): { rawToken: string; tokenHash: string; tokenPrefix: string } {
  const random = crypto.randomBytes(24).toString('hex');
  const rawToken = `sf_live_${random}`;
  const tokenHash = hashToken(rawToken);
  const tokenPrefix = rawToken.slice(0, 16);
  return { rawToken, tokenHash, tokenPrefix };
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 3) return '***';
  return `${value.slice(0, 2)}${'*'.repeat(Math.min(8, value.length - 2))}`;
}
