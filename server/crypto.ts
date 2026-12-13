import crypto from 'node:crypto';
import { getEnv } from './env.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function parseUuid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return UUID_REGEX.test(trimmed) ? trimmed.toLowerCase() : null;
}

function getSecretKey(): Buffer {
  return crypto.createHash('sha256').update(getEnv().sessionSecret, 'utf8').digest();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getEnv().sessionSecret)
    .update(rawToken)
    .digest('hex');
}

export function hashOtpCode(email: string, purpose: 'verify_email' | 'password_reset' | 'change_email', code: string): string {
  const normalized = email.trim().toLowerCase();
  return crypto
    .createHmac('sha256', getEnv().sessionSecret)
    .update(`otp:${purpose}:${normalized}:${code.trim()}`)
    .digest('hex');
}

export function verifyOtpHash(
  email: string,
  purpose: 'verify_email' | 'password_reset' | 'change_email',
  enteredCode: string,
  expectedHash: string
): boolean {
  const computed = Buffer.from(hashOtpCode(email, purpose, enteredCode), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (computed.length === 0 || computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

export function hashHandoverPin(claimId: string, pin: string): string {
  return crypto
    .createHmac('sha256', getEnv().sessionSecret)
    .update(`pin:${claimId.toLowerCase()}:${pin.trim()}`)
    .digest('hex');
}

export function verifyHandoverPinHash(claimId: string, enteredPin: string, storedHash: string | null | undefined): boolean {
  if (!storedHash || !/^\d{4}$/.test(enteredPin.trim())) return false;
  const computed = Buffer.from(hashHandoverPin(claimId, enteredPin), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (computed.length === 0 || computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

/**
 * Encrypts the 4-digit Handover PIN with AES-256-GCM bound via AAD to (claimId, ownerUserId).
 * No plaintext PIN is stored in the database; only the authenticated owner can trigger decryption.
 */
export function encryptHandoverPin(claimId: string, ownerUserId: string, pin: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getSecretKey(), iv);
  cipher.setAAD(Buffer.from(`handover:${claimId.toLowerCase()}:${ownerUserId.toLowerCase()}`, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(pin.trim(), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptHandoverPin(
  claimId: string,
  ownerUserId: string,
  encryptedPayload: string | null | undefined
): string | null {
  if (!encryptedPayload) return null;
  const parts = encryptedPayload.split(':');
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, cipherHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getSecretKey(),
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAAD(Buffer.from(`handover:${claimId.toLowerCase()}:${ownerUserId.toLowerCase()}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(cipherHex, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    return /^\d{4}$/.test(plain) ? plain : null;
  } catch {
    return null;
  }
}
