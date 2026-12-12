import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Request, Response } from 'express';
import { validateEnvironment, resetEnvCache } from './env.ts';
import {
  EmailDeliveryError,
  clearSessionCookie,
  issueOtp,
  setSessionCookie,
} from './auth.ts';
import { db, initSchema } from './db.ts';
import { isAllowedMediaUrl } from './storage.ts';

const execFileAsync = promisify(execFile);

const VALID_PROD_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  VERCEL: '1',
  SUPABASE_URL: 'https://plmahanap-prod.supabase.co',
  SUPABASE_ANON_KEY: 'test-supabase-anon-key-fixture-value',
  SUPABASE_SERVICE_ROLE_KEY: 'test-supabase-service-role-key-fixture-value',
  SUPABASE_DATABASE_URL: 'postgresql://postgres:secret@db.plmahanap-prod.supabase.co:5432/postgres',
  SMTP_HOST: 'smtp.resend.com',
  SMTP_PORT: '587',
  SMTP_USER: 'resend',
  SMTP_PASS: 'test-smtp-pass-fixture-value',
  SMTP_FROM: 'PLMahanap <no-reply@plmahanap.ph>',
  SESSION_SECRET: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4',
  CRON_SECRET: 'f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1',
  APP_URL: 'https://plmahanap.vercel.app',
  ALLOW_SIMULATED_OTP: 'true',
};

test('validateEnvironment enforces all required production Supabase, SMTP, session, and origin credentials', () => {
  const cfg = validateEnvironment({ ...VALID_PROD_ENV });
  assert.equal(cfg.isProduction, true);
  assert.equal(cfg.isVercel, true);
  assert.equal(cfg.allowSimulatedOtp, false);
  assert.equal(cfg.appUrl, 'https://plmahanap.vercel.app');
  assert.equal(cfg.supabase?.url, 'https://plmahanap-prod.supabase.co');
  assert.equal(cfg.smtp?.port, 587);
  assert.equal(cfg.smtp?.secure, false);

  const tlsCfg = validateEnvironment({ ...VALID_PROD_ENV, SMTP_PORT: '465' });
  assert.equal(tlsCfg.smtp?.secure, true);
});

test('validateEnvironment rejects missing or insecure production variables without echoing secrets', () => {
  assert.throws(
    () => validateEnvironment({ NODE_ENV: 'production', VERCEL: '1' }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /SUPABASE_URL/);
      assert.match(err.message, /SUPABASE_ANON_KEY/);
      assert.match(err.message, /SUPABASE_SERVICE_ROLE_KEY/);
      assert.match(err.message, /SUPABASE_DATABASE_URL/);
      assert.match(err.message, /SMTP_HOST/);
      assert.match(err.message, /SESSION_SECRET/);
      assert.match(err.message, /APP_URL/);
      return true;
    }
  );

  const shortSecret = 'super-short-secret';
  assert.throws(
    () =>
      validateEnvironment({
        ...VALID_PROD_ENV,
        SESSION_SECRET: shortSecret,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /at least 32 characters/);
      assert.ok(!err.message.includes(shortSecret));
      return true;
    }
  );

  assert.throws(
    () =>
      validateEnvironment({
        ...VALID_PROD_ENV,
        SESSION_SECRET: 'change-me-to-a-real-random-string-in-production',
      }),
    /placeholder/
  );

  assert.throws(
    () =>
      validateEnvironment({
        ...VALID_PROD_ENV,
        APP_URL: 'http://plmahanap.vercel.app',
      }),
    /https:\/\//
  );

  assert.throws(
    () =>
      validateEnvironment({
        ...VALID_PROD_ENV,
        SUPABASE_DATABASE_URL: 'file:./local.db',
      }),
    /postgresql:\/\/ or postgres:\/\//
  );
});

test('production runtime disables local SQLite fallback in an isolated process', async () => {
  let exitCode: number | undefined;
  let stderr = '';
  try {
    await execFileAsync(
      process.execPath,
      [
        '--import',
        'tsx',
        '-e',
        "import('./server/app.ts').then(m => m.ensureBackendInitialized()).catch(err => { console.error(err.message); process.exit(2); })",
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: 'production',
          VERCEL: '1',
          SUPABASE_URL: '',
          SUPABASE_ANON_KEY: '',
          SUPABASE_SERVICE_ROLE_KEY: '',
          SUPABASE_DATABASE_URL: '',
          SMTP_HOST: '',
          SMTP_USER: '',
          SMTP_PASS: '',
          SESSION_SECRET: '',
          APP_URL: '',
        },
      }
    );
    assert.fail('Expected production startup without Supabase credentials to fail');
  } catch (err) {
    const execErr = err as { code?: number; stderr?: string };
    exitCode = execErr.code;
    stderr = String(execErr.stderr || '');
  }

  assert.equal(exitCode, 2);
  assert.match(stderr, /Configuration error:/);
});

test('isAllowedMediaUrl blocks arbitrary external URLs and direct Supabase Storage URLs while allowing /assets and Express /api/media proxies', () => {
  const prevEnv = { ...process.env };
  try {
    process.env = { ...VALID_PROD_ENV };
    resetEnvCache();

    assert.equal(isAllowedMediaUrl('/uploads/sample.jpg'), false);
    assert.equal(isAllowedMediaUrl('/assets/images/hydro-flask.jpg'), true);
    assert.equal(isAllowedMediaUrl('/api/media/file/550e8400-e29b-41d4-a716-446655440000.jpg'), true);
    assert.equal(isAllowedMediaUrl('/api/media/preview/550e8400-e29b-41d4-a716-446655440000.jpg'), true);
    assert.equal(
      isAllowedMediaUrl(
        'https://plmahanap-prod.supabase.co/storage/v1/object/public/item-previews/previews/test.jpg'
      ),
      false
    );
    assert.equal(isAllowedMediaUrl('https://evil.example.com/photo.jpg'), false);
  } finally {
    process.env = prevEnv;
    resetEnvCache();
  }
});

test('session cookie security directives match production HTTPS vs iframe preview vs local HTTP', () => {
  const prevEnv = { ...process.env };
  const makeFakeRes = () => {
    const headers: Record<string, string | string[]> = {};
    return {
      headers,
      setHeader(name: string, value: string | string[]) {
        headers[name.toLowerCase()] = value;
      },
    } as unknown as Response & { headers: Record<string, string | string[]> };
  };

  try {
    // 1. Direct Vercel production HTTPS request
    process.env = { ...VALID_PROD_ENV };
    resetEnvCache();
    const prodRes = makeFakeRes();
    const prodReq = {
      secure: true,
      headers: { host: 'plmahanap.vercel.app', 'x-forwarded-proto': 'https' },
    } as unknown as Request;
    setSessionCookie(prodReq, prodRes, 'raw-token-123', new Date(Date.now() + 3600_000).toISOString(), true);
    const prodCookie = String(prodRes.headers['set-cookie']);
    assert.match(prodCookie, /HttpOnly/);
    assert.match(prodCookie, /SameSite=Lax; Secure/);
    assert.doesNotMatch(prodCookie, /SameSite=None/);

    clearSessionCookie(prodReq, prodRes);
    const clearedCookie = String(prodRes.headers['set-cookie']);
    assert.match(clearedCookie, /Max-Age=0/);
    assert.match(clearedCookie, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);

    // 2. HTTPS iframe preview request
    const iframeRes = makeFakeRes();
    const iframeReq = {
      secure: true,
      headers: { host: 'preview.run.app', 'sec-fetch-dest': 'iframe', 'x-forwarded-proto': 'https' },
    } as unknown as Request;
    setSessionCookie(iframeReq, iframeRes, 'raw-token-456', new Date(Date.now() + 3600_000).toISOString(), true);
    assert.match(String(iframeRes.headers['set-cookie']), /SameSite=None; Secure; Partitioned/);

    // 3. Local HTTP development request
    process.env = { ...prevEnv, NODE_ENV: 'development', VERCEL: '', APP_URL: '' };
    resetEnvCache();
    const devRes = makeFakeRes();
    const devReq = {
      secure: false,
      headers: { host: 'localhost:3000' },
    } as unknown as Request;
    setSessionCookie(devReq, devRes, 'raw-token-789', new Date(Date.now() + 3600_000).toISOString(), true);
    const devCookie = String(devRes.headers['set-cookie']);
    assert.match(devCookie, /SameSite=Lax$/);
    assert.doesNotMatch(devCookie, /Secure/);
  } finally {
    process.env = prevEnv;
    resetEnvCache();
  }
});

test('issueOtp rolls back active OTP row and throws EmailDeliveryError when SMTP transport fails', async () => {
  const prevEnv = { ...process.env };
  const testEmail = 'smtp.rollback.test@plm.edu.ph';
  try {
    process.env = {
      ...prevEnv,
      NODE_ENV: 'development',
      VERCEL: '',
      SUPABASE_URL: '',
      SUPABASE_ANON_KEY: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      SUPABASE_DATABASE_URL: '',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '1',
      SMTP_USER: 'test@plm.edu.ph',
      SMTP_PASS: 'invalid-local-test',
      SMTP_FROM: 'PLMahanap <no-reply@plm.edu.ph>',
    };
    resetEnvCache();
    await initSchema();

    await assert.rejects(
      () => issueOtp(testEmail, 'verify_email'),
      (err: unknown) => err instanceof EmailDeliveryError && err.statusCode === 502
    );

    const activeOtp = await db
      .prepare('SELECT id FROM otp_codes WHERE email = ? AND used_at IS NULL')
      .get(testEmail);
    assert.equal(activeOtp, undefined);

    await db.prepare('DELETE FROM otp_codes WHERE email = ?').run(testEmail);
  } finally {
    process.env = prevEnv;
    resetEnvCache();
  }
});
