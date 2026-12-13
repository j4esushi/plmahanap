import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import nodemailer from 'nodemailer';
import { db, isPostgresActive, withTransaction } from './db.ts';
import { getEnv } from './env.ts';
import { getSupabaseAdmin } from './supabase.ts';
import {
  hashOtpCode,
  hashPassword,
  hashToken,
  verifyOtpHash,
  verifyPassword,
} from './crypto.ts';

export { hashPassword, verifyPassword };

export const SESSION_COOKIE_NAME = 'plmahanap_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SHORT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const PROFILE_SAFE_COLUMNS =
  'id, auth_user_id, full_name, nickname, email, college, avatar_url, role, is_verified, is_suspended, preferred_contact, notif_claim_updates, notif_smart_alerts, created_at';
const PROFILE_SAFE_JOIN_COLUMNS =
  'u.id, u.auth_user_id, u.full_name, u.nickname, u.email, u.college, u.avatar_url, u.role, u.is_verified, u.is_suspended, u.preferred_contact, u.notif_claim_updates, u.notif_smart_alerts, u.created_at';

export class EmailDeliveryError extends Error {
  statusCode = 502;
  constructor(message: string) {
    super(message);
    this.name = 'EmailDeliveryError';
  }
}

export interface AuthUser {
  id: string;
  authUserId: string | null;
  fullName: string;
  nickname: string;
  email: string;
  college: string;
  avatarUrl: string;
  role: 'student' | 'moderator';
  isVerified: boolean;
  isSuspended: boolean;
  preferredContact: string;
  notifClaimUpdates: boolean;
  notifSmartAlerts: boolean;
  createdAt: string;
}

export interface AuthedRequest extends Request {
  user?: AuthUser | null;
  sessionHash?: string | null;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function mapUserRow(row: Record<string, unknown>): AuthUser {
  const createdRaw = row.created_at;
  return {
    id: String(row.id),
    authUserId: row.auth_user_id ? String(row.auth_user_id) : null,
    fullName: String(row.full_name),
    nickname: String(row.nickname),
    email: String(row.email),
    college: String(row.college),
    avatarUrl: String(row.avatar_url),
    role: row.role === 'moderator' ? 'moderator' : 'student',
    isVerified: Boolean(row.is_verified),
    isSuspended: Boolean(row.is_suspended),
    preferredContact: String(row.preferred_contact),
    notifClaimUpdates: Boolean(row.notif_claim_updates),
    notifSmartAlerts: Boolean(row.notif_smart_alerts),
    createdAt: createdRaw instanceof Date ? createdRaw.toISOString() : String(createdRaw),
  };
}

/**
 * Syncs verified PLM student accounts with Supabase Auth (`auth.users`) when Supabase Admin
 * is configured, preserving Express + Nodemailer OTP flow without hitting Supabase's 2/hr email cap.
 */
export async function syncProfileWithSupabaseAuth(params: {
  profileId: string;
  email: string;
  password?: string;
  fullName: string;
  college: string;
}): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  try {
    const row = await db
      .prepare('SELECT auth_user_id FROM profiles WHERE id = ?')
      .get<{ auth_user_id: string | null }>(params.profileId);

    if (row?.auth_user_id) {
      const updated = await supabase.auth.admin.updateUserById(row.auth_user_id, {
        email: params.email,
        email_confirm: true,
        ...(params.password ? { password: params.password } : {}),
        user_metadata: {
          full_name: params.fullName,
          college: params.college,
          profile_id: params.profileId,
        },
      });
      if (updated.error) {
        console.warn('Supabase Auth updateUserById error:', updated.error.message);
        return null;
      }
      return row.auth_user_id;
    }

    const created = await supabase.auth.admin.createUser({
      email: params.email,
      password: params.password || crypto.randomBytes(24).toString('hex'),
      email_confirm: true,
      user_metadata: {
        full_name: params.fullName,
        college: params.college,
        profile_id: params.profileId,
      },
    });

    if (created.error) {
      console.warn('Supabase Auth createUser error:', created.error.message);
      return null;
    }

    if (created.data.user?.id) {
      await db
        .prepare('UPDATE profiles SET auth_user_id = ?, updated_at = ? WHERE id = ?')
        .run(created.data.user.id, new Date().toISOString(), params.profileId);
      return created.data.user.id;
    }
  } catch (err) {
    console.warn('Supabase Auth sync skipped:', err instanceof Error ? err.message : 'Sync failed');
  }
  return null;
}

export async function createSession(
  userId: string,
  persistent = true
): Promise<{ rawToken: string; expiresAt: string; persistent: boolean }> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const sessionHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();
  const ttlMs = persistent ? SESSION_TTL_MS : SHORT_SESSION_TTL_MS;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  await db
    .prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(sessionHash, userId, expiresAt, nowIso);
  return { rawToken, expiresAt, persistent };
}

function getCookieSecurityDirectives(req: Request): string {
  const env = getEnv();
  const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    Boolean(env.appUrl?.startsWith('https://')) ||
    env.isVercel;

  if (!isHttps) {
    return 'SameSite=Lax';
  }

  const isIframePreview =
    req.headers['sec-fetch-dest'] === 'iframe' ||
    hostHeader.endsWith('.run.app') ||
    !env.isProduction;

  return isIframePreview ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax; Secure';
}

export function setSessionCookie(
  req: Request,
  res: Response,
  rawToken: string,
  expiresAt: string,
  persistent = true
): void {
  const maxAgeSec = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'Path=/',
    ...(persistent ? [`Max-Age=${maxAgeSec}`] : []),
    getCookieSecurityDirectives(req),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    getCookieSecurityDirectives(req),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function collectAllowedOrigins(req: Request): Set<string> {
  const env = getEnv();
  const allowed = new Set<string>();
  const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (hostHeader) {
    allowed.add(`https://${hostHeader}`);
    allowed.add(`http://${hostHeader}`);
  }
  const candidateUrls = [
    env.appUrl || undefined,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : undefined,
  ];
  for (const candidate of candidateUrls) {
    if (!candidate) continue;
    try {
      allowed.add(new URL(candidate.trim()).origin);
    } catch {
      // ignore invalid URL env vars
    }
  }
  return allowed;
}

export function requireSameOriginForCookieAuth(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
    return;
  }

  const allowedOrigins = collectAllowedOrigins(req);
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (originHeader) {
    try {
      const origin = new URL(originHeader).origin;
      if (!allowedOrigins.has(origin)) {
        res.status(403).json({ error: 'Cross-origin request rejected.' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
  } else if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
    try {
      const refOrigin = new URL(req.headers.referer.trim()).origin;
      if (!allowedOrigins.has(refOrigin)) {
        res.status(403).json({ error: 'Cross-origin referer rejected.' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Invalid request referer.' });
      return;
    }
  }

  next();
}

export async function attachUser(req: AuthedRequest, _res: Response, next: NextFunction): Promise<void> {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const cookieToken = cookies[SESSION_COOKIE_NAME] || '';
    const rawToken = cookieToken || bearerToken;

    if (!rawToken) {
      req.user = null;
      req.sessionHash = null;
      next();
      return;
    }

    const sessionHash = hashToken(rawToken);
    const nowIso = new Date().toISOString();
    const row = await db
      .prepare(
        `SELECT ${PROFILE_SAFE_JOIN_COLUMNS}, s.expires_at AS session_expires_at
         FROM sessions s
         JOIN profiles u ON u.id = s.user_id
         WHERE s.id = ?`
      )
      .get<Record<string, unknown>>(sessionHash);

    if (row) {
      const expRaw = row.session_expires_at;
      const expIso = expRaw instanceof Date ? expRaw.toISOString() : String(expRaw);
      if (expIso <= nowIso || Boolean(row.is_suspended)) {
        await db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionHash);
        req.user = null;
        req.sessionHash = null;
        next();
        return;
      }
      req.user = mapUserRow(row);
      req.sessionHash = sessionHash;
      next();
      return;
    }

    // Optional Supabase Auth JWT validation if a Bearer JWT was passed
    const supabase = getSupabaseAdmin();
    if (supabase && bearerToken && bearerToken.split('.').length === 3) {
      const { data, error } = await supabase.auth.getUser(bearerToken);
      if (!error && data.user) {
        const profileRow = await db
          .prepare(`SELECT ${PROFILE_SAFE_COLUMNS} FROM profiles WHERE auth_user_id = ?`)
          .get<Record<string, unknown>>(data.user.id);
        if (profileRow && !profileRow.is_suspended) {
          req.user = mapUserRow(profileRow);
          req.sessionHash = null;
          next();
          return;
        }
      }
    }

    req.user = null;
    req.sessionHash = null;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Sign in with a verified PLMahanap account to continue.' });
    return;
  }
  if (!req.user.isVerified) {
    res.status(403).json({ error: 'Please verify your email address with the 6-digit code first.' });
    return;
  }
  if (req.user.isSuspended) {
    res.status(403).json({ error: 'Your account has been suspended by platform moderators.' });
    return;
  }
  next();
}

export function requireModerator(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Moderator authentication required.' });
    return;
  }
  if (!req.user.isVerified || req.user.isSuspended) {
    res.status(403).json({ error: 'Forbidden: Active verified moderator account required.' });
    return;
  }
  if (req.user.role !== 'moderator') {
    res.status(403).json({ error: 'Forbidden: Moderator access only.' });
    return;
  }
  next();
}

export function shouldExposeSimulatedOtp(deliveryMode: 'smtp' | 'simulated'): boolean {
  const env = getEnv();
  return !env.isProduction && deliveryMode === 'simulated' && env.allowSimulatedOtp;
}

export type OtpPurpose = 'verify_email' | 'password_reset' | 'change_email';

export async function issueOtp(
  email: string,
  purpose: OtpPurpose,
  options: { userId?: string } = {}
): Promise<{ code: string; expiresAt: string; deliveryMode: 'smtp' | 'simulated' }> {
  if (purpose === 'change_email' && !options.userId) {
    throw new Error('An email-change code must belong to an account.');
  }
  const userId = options.userId ?? null;
  const env = getEnv();
  if (env.isProduction && !env.smtp) {
    throw new Error('SMTP configuration (SMTP_HOST, SMTP_USER, SMTP_PASS) is required in production.');
  }

  const normalized = email.trim().toLowerCase();
  const code = String(crypto.randomInt(100000, 1000000));
  const codeHash = hashOtpCode(normalized, purpose, code);
  const otpId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

  await withTransaction(async () => {
    await db
      .prepare('UPDATE otp_codes SET used_at = ? WHERE email = ? AND purpose = ? AND used_at IS NULL')
      .run(nowIso, normalized, purpose);
    if (userId) {
      // One pending email change per account: a new request cancels codes sent to any other address.
      await db
        .prepare('UPDATE otp_codes SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL')
        .run(nowIso, userId, purpose);
    }

    await db
      .prepare(
        'INSERT INTO otp_codes (id, email, code_hash, purpose, attempts, expires_at, created_at, user_id) VALUES (?, ?, ?, ?, 0, ?, ?, ?)'
      )
      .run(otpId, normalized, codeHash, purpose, expiresAt, nowIso, userId);
  });

  if (env.smtp) {
    const transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.secure,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      auth: {
        user: env.smtp.user,
        pass: env.smtp.pass,
      },
    });
    const subject =
      purpose === 'password_reset'
        ? 'PLMahanap password reset code'
        : purpose === 'change_email'
          ? 'Confirm your new PLMahanap email'
          : 'PLMahanap email verification code';
    const actionLabel =
      purpose === 'password_reset'
        ? 'reset your PLMahanap password'
        : purpose === 'change_email'
          ? 'make this address the login email of your PLMahanap account'
          : 'verify your email address for PLMahanap';
    try {
      await transporter.sendMail({
        from: env.smtp.from,
        to: normalized,
        subject,
        text: `Your 6-digit code to ${actionLabel} is ${code}. It expires in 10 minutes.\n\nIf you did not request this, you can ignore this email.\n\n— PLMahanap`,
        html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1b1b1f;max-width:560px">
<p style="font-size:17px;font-weight:700;margin:0 0 8px">PLMahanap</p>
<p style="margin:0 0 8px">Your 6-digit code to ${actionLabel} is:</p>
<p style="font-size:26px;font-weight:700;letter-spacing:6px;margin:0 0 12px;color:#0B192C">${code}</p>
<p style="margin:0 0 16px">This code expires in 10 minutes.</p>
<p style="font-size:12px;color:#6b6b73;margin:0">If you did not request this, you can ignore this email. Never share this code with anyone.</p>
</div>`,
      });
    } catch (err) {
      await db.prepare('UPDATE otp_codes SET used_at = ? WHERE id = ?').run(new Date().toISOString(), otpId);
      const errCode = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : 'SMTP_ERROR';
      console.error(`SMTP OTP delivery failed (${errCode}):`, err instanceof Error ? err.message : 'Send failure');
      if (errCode === 'EAUTH') {
        // Gmail refused the sign-in (wrong or revoked App Password). An alert email would fail the
        // same way, so leave an unmistakable log line instead; never log credentials.
        console.error(
          '[smtp-auth-failed] Gmail rejected the SMTP login for the sender account. Create a new App Password and update SMTP_PASS.'
        );
      }
      throw new EmailDeliveryError('We could not send the email right now. Please try again in a few minutes.');
    }
    return {
      code,
      expiresAt,
      deliveryMode: 'smtp',
    };
  }

  return {
    code,
    expiresAt,
    deliveryMode: 'simulated',
  };
}

export async function consumeOtp(
  email: string,
  purpose: OtpPurpose,
  code: string,
  options: { userId?: string } = {}
): Promise<boolean> {
  if (purpose === 'change_email' && !options.userId) return false;
  const normalized = email.trim().toLowerCase();
  const nowIso = new Date().toISOString();

  return withTransaction(async () => {
    const lockClause = isPostgresActive() ? ' FOR UPDATE' : '';
    const row = await db
      .prepare(
        `SELECT id, code_hash, attempts, expires_at FROM otp_codes
         WHERE email = ? AND purpose = ? AND used_at IS NULL${options.userId ? ' AND user_id = ?' : ' AND user_id IS NULL'}
         ORDER BY created_at DESC LIMIT 1${lockClause}`
      )
      .get<{ id: string; code_hash: string; attempts: number; expires_at: string | Date }>(
        ...(options.userId ? [normalized, purpose, options.userId] : [normalized, purpose])
      );

    if (!row) return false;
    const otpId = String(row.id);
    const expIso = row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at);
    if (expIso <= nowIso) {
      await db
        .prepare('UPDATE otp_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
        .run(nowIso, otpId);
      return false;
    }

    if (Number(row.attempts ?? 0) >= MAX_OTP_ATTEMPTS) {
      await db
        .prepare('UPDATE otp_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
        .run(nowIso, otpId);
      return false;
    }

    const matches = verifyOtpHash(normalized, purpose, code, String(row.code_hash));

    if (!matches) {
      await db
        .prepare(
          `UPDATE otp_codes
           SET attempts = attempts + 1,
               used_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE used_at END
           WHERE id = ? AND used_at IS NULL`
        )
        .run(MAX_OTP_ATTEMPTS, nowIso, otpId);
      return false;
    }

    const consumed = await db
      .prepare('UPDATE otp_codes SET used_at = ? WHERE id = ? AND used_at IS NULL AND attempts < ?')
      .run(nowIso, otpId, MAX_OTP_ATTEMPTS);
    return consumed.changes === 1;
  });
}

export async function getUserById(userId: string): Promise<AuthUser | null> {
  const row = await db
    .prepare(`SELECT ${PROFILE_SAFE_COLUMNS} FROM profiles WHERE id = ?`)
    .get<Record<string, unknown>>(userId);
  return row ? mapUserRow(row) : null;
}
