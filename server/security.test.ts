import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Client } from 'pg';
import sharp from 'sharp';
import { createConfiguredExpressApp, getApiExpressApp } from './app.ts';
import { consumeOtp, createSession, hashPassword, issueOtp } from './auth.ts';
import {
  FORBIDDEN_PRODUCTION_FUNCTIONS,
  REQUIRED_MIGRATION_VERSIONS,
  REQUIRED_PRODUCTION_COLUMNS,
  REQUIRED_PRODUCTION_CONSTRAINTS,
  REQUIRED_PRODUCTION_FUNCTIONS,
  REQUIRED_PRODUCTION_INDEXES,
  REQUIRED_PRODUCTION_TABLES,
  REQUIRED_PRODUCTION_VIEWS,
  buildPostgresSslConfig,
  checkRateLimit,
  connectPostgresPool,
  convertQuestionPlaceholders,
  db,
  enqueueMediaDeletionJob,
  findAffectedStoragePolicies,
  getPostgresPoolConfig,
  isMediaStillReferenced,
  processPendingMediaDeletionJobs,
  renewMaintenanceLock,
  runLifecycleMaintenance,
  validateProductionSchemaInspection,
  type ProductionSchemaInspection,
} from './db.ts';
import { resetEnvCache, validateEnvironment } from './env.ts';
import {
  InvalidStoragePathError,
  ORIGINALS_DIR,
  PREVIEWS_DIR,
  PartialUploadCleanupError,
  collectStorageDeletionCandidates,
  deleteStoredMediaObject,
  getSignedOriginalUrl,
  getSignedPreviewUrl,
  isAllowedMediaUrl,
  readOriginalStorageBuffer,
  readPreviewStorageBuffer,
  uploadMediaWithBlurredPreview,
  validateStorageObjectPath,
} from './storage.ts';
import { normalizeVercelApiUrl } from '../api/index.ts';
import {
  MIGRATION_ADVISORY_LOCK_KEY,
  runMigrationsWithClient,
  type MigrationClientLike,
} from '../scripts/apply-migrations.ts';

const VALID_PROD_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  VERCEL: '1',
  SUPABASE_URL: 'https://plmahanap-prod.supabase.co',
  SUPABASE_ANON_KEY: 'test-supabase-anon-key-fixture-value',
  SUPABASE_SERVICE_ROLE_KEY: 'test-supabase-service-role-key-fixture-value',
  SUPABASE_DATABASE_URL: 'postgresql://postgres:secret@db.plmahanap-prod.supabase.co:6543/postgres',
  SMTP_HOST: 'smtp.resend.com',
  SMTP_PORT: '587',
  SMTP_USER: 'resend',
  SMTP_PASS: 'test-smtp-pass-fixture-value',
  SMTP_FROM: 'PLMahanap <no-reply@plmahanap.ph>',
  SESSION_SECRET: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4',
  CRON_SECRET: 'f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1',
  APP_URL: 'https://plmahanap.vercel.app',
  ALLOW_SIMULATED_OTP: 'true',
  SEED_DEMO_PASSWORD: 'DemoPassword123!',
};

async function createValidTestPngDataUrl(): Promise<string> {
  const buf = await sharp({
    create: {
      width: 24,
      height: 24,
      channels: 3,
      background: { r: 30, g: 80, b: 180 },
    },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}

interface HttpTestClient {
  baseUrl: string;
  cookie: string;
  request(
    method: string,
    pathname: string,
    body?: unknown,
    extraHeaders?: Record<string, string>
  ): Promise<{ status: number; json: Record<string, unknown> | null; text: string; headers: Headers }>;
}

function makeClient(baseUrl: string): HttpTestClient {
  const client: HttpTestClient = {
    baseUrl,
    cookie: '',
    async request(method, pathname, body, extraHeaders = {}) {
      const headers: Record<string, string> = { ...extraHeaders };
      if (client.cookie) {
        headers.cookie = client.cookie;
      }
      let payload: string | undefined;
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const resp = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers,
        body: payload,
      });
      const setCookie = resp.headers.get('set-cookie');
      if (setCookie) {
        const pair = setCookie.split(';')[0]?.trim();
        if (pair && pair.startsWith('plmahanap_session=')) {
          const val = pair.slice('plmahanap_session='.length);
          client.cookie = val ? pair : '';
        }
      }
      const text = await resp.text();
      let json: Record<string, unknown> | null = null;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = null;
      }
      return { status: resp.status, json, text, headers: resp.headers };
    },
  };
  return client;
}

test('Gmail SMTP requires SMTP_FROM to match the signed-in SMTP_USER', () => {
  const gmail = {
    ...VALID_PROD_ENV,
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '465',
    SMTP_USER: 'plmahanap@gmail.com',
    SMTP_FROM: 'PLMahanap <plmahanap@gmail.com>',
  };
  const ok = validateEnvironment(gmail);
  assert.equal(ok.smtp?.user, 'plmahanap@gmail.com');
  assert.equal(ok.smtp?.from, 'PLMahanap <plmahanap@gmail.com>');
  assert.equal(ok.smtp?.secure, true);
  assert.equal(validateEnvironment({ ...gmail, SMTP_FROM: '' }).smtp?.from, 'PLMahanap <plmahanap@gmail.com>');
  assert.throws(
    () => validateEnvironment({ ...gmail, SMTP_FROM: 'PLMahanap <old.sender@gmail.com>' }),
    /SMTP_FROM must use the same address as SMTP_USER/
  );
  // Non-Gmail providers may send from a verified domain address.
  assert.doesNotThrow(() => validateEnvironment({ ...VALID_PROD_ENV }));
});

test('validateEnvironment enforces CRON_SECRET, TLS strictness, and disables demo seeding in production', () => {
  const prod = validateEnvironment({ ...VALID_PROD_ENV });
  assert.equal(prod.seedDemoPassword, null);
  assert.equal(prod.pgSslRejectUnauthorized, true);
  assert.equal(prod.cronSecret, VALID_PROD_ENV.CRON_SECRET);

  assert.throws(
    () => validateEnvironment({ ...VALID_PROD_ENV, CRON_SECRET: '' }),
    /CRON_SECRET/
  );
  assert.throws(
    () => validateEnvironment({ ...VALID_PROD_ENV, CRON_SECRET: VALID_PROD_ENV.SESSION_SECRET }),
    /CRON_SECRET must be distinct/
  );
  assert.throws(
    () => validateEnvironment({ ...VALID_PROD_ENV, PG_SSL_REJECT_UNAUTHORIZED: 'false' }),
    /PG_SSL_REJECT_UNAUTHORIZED/
  );
  for (const mode of ['disable', 'allow', 'prefer', 'no-verify']) {
    assert.throws(
      () =>
        validateEnvironment({
          ...VALID_PROD_ENV,
          SUPABASE_DATABASE_URL: `postgresql://postgres:secret@db.plmahanap-prod.supabase.co:5432/postgres?sslmode=${mode}`,
        }),
      /cannot disable TLS verification/
    );
  }
});

test('buildPostgresSslConfig enforces strict TLS verification in production and honors SUPABASE_DB_CA_CERT', () => {
  const prevEnv = { ...process.env };
  try {
    process.env = { ...VALID_PROD_ENV };
    resetEnvCache();
    const defaultSsl = buildPostgresSslConfig(VALID_PROD_ENV.SUPABASE_DATABASE_URL!);
    assert.deepEqual(defaultSsl, { rejectUnauthorized: true });

    // Production forces strict TLS even if a localhost URL is passed
    const prodLocalSsl = buildPostgresSslConfig('postgresql://postgres:postgres@localhost:5432/plmahanap');
    assert.deepEqual(prodLocalSsl, { rejectUnauthorized: true });

    process.env = {
      ...VALID_PROD_ENV,
      SUPABASE_DB_CA_CERT: '-----BEGIN CERTIFICATE-----\\nTESTCERT\\n-----END CERTIFICATE-----',
    };
    resetEnvCache();
    const caSsl = buildPostgresSslConfig(VALID_PROD_ENV.SUPABASE_DATABASE_URL!);
    assert.equal(caSsl?.rejectUnauthorized, true);
    assert.match(String(caSsl?.ca), /\nTESTCERT\n/);

    // Development localhost without explicit sslmode allows plain local socket
    process.env = { ...prevEnv, NODE_ENV: 'development', VERCEL: '' };
    resetEnvCache();
    const devLocalSsl = buildPostgresSslConfig('postgresql://postgres:postgres@localhost:5432/plmahanap');
    assert.equal(devLocalSsl, undefined);
  } finally {
    process.env = prevEnv;
    resetEnvCache();
  }
});

test('checkRateLimit enforces limit strictly under concurrent Promise.all requests', async () => {
  await getApiExpressApp();
  const key = `test:concurrent:${crypto.randomUUID()}`;
  try {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => checkRateLimit(key, 5, 60_000))
    );
    const allowedCount = results.filter((r) => r.allowed).length;
    const blockedCount = results.filter((r) => !r.allowed).length;
    assert.equal(allowedCount, 5);
    assert.equal(blockedCount, 5);
  } finally {
    await db.prepare('DELETE FROM rate_limits WHERE key = ?').run(key);
  }
});

test('consumeOtp is single-use under concurrency and invalidates after 5 failed guesses', async () => {
  await getApiExpressApp();
  const prevEnv = { ...process.env };
  const email1 = `otp.race.${crypto.randomUUID().slice(0, 8)}@plm.edu.ph`;
  const email2 = `otp.lock.${crypto.randomUUID().slice(0, 8)}@plm.edu.ph`;

  try {
    process.env = {
      ...prevEnv,
      NODE_ENV: 'development',
      SMTP_HOST: '',
      SMTP_USER: '',
      SMTP_PASS: '',
      ALLOW_SIMULATED_OTP: 'true',
    };
    resetEnvCache();

    const issued1 = await issueOtp(email1, 'verify_email');
    const raceResults = await Promise.all(
      Array.from({ length: 5 }, () => consumeOtp(email1, 'verify_email', issued1.code))
    );
    assert.equal(raceResults.filter(Boolean).length, 1);

    const issued2 = await issueOtp(email2, 'verify_email');
    const wrongCode = issued2.code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
      const ok = await consumeOtp(email2, 'verify_email', wrongCode);
      assert.equal(ok, false);
    }
    // Even the genuine code must now fail because attempts reached 5 and marked the OTP used
    const afterLockout = await consumeOtp(email2, 'verify_email', issued2.code);
    assert.equal(afterLockout, false);
  } finally {
    await db.prepare('DELETE FROM otp_codes WHERE email IN (?, ?)').run(email1, email2);
    process.env = prevEnv;
    resetEnvCache();
  }
});

test('End-to-end API security regressions: enumeration, PIN bypass, archived items/media, duplicate flags, cron & locks', async () => {
  const prevEnv = { ...process.env };
  const testCronSecret = 'test-cron-secret-value-at-least-24-chars';
  process.env = {
    ...prevEnv,
    NODE_ENV: 'development',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    ALLOW_SIMULATED_OTP: 'true',
    CRON_SECRET: testCronSecret,
  };
  resetEnvCache();

  const app = await getApiExpressApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const suffix = crypto.randomUUID().slice(0, 8);
  const finderEmail = `finder.${suffix}@plm.edu.ph`;
  const ownerEmail = `owner.${suffix}@plm.edu.ph`;
  const outsiderEmail = `outsider.${suffix}@plm.edu.ph`;
  const unregisteredEmail = `nobody.${suffix}@plm.edu.ph`;
  const password = 'PlmSecureTestPassword!2026';

  const createdUserEmails = [finderEmail, ownerEmail, outsiderEmail];
  const createdUserIds: string[] = [];
  const createdItemIds: string[] = [];
  const createdStorageFiles: string[] = [];

  try {
    // 1. Account enumeration checks
    const testIpHeader = { 'x-forwarded-for': `10.99.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}` };
    const resendMissing = await makeClient(baseUrl).request('POST', '/api/auth/resend-otp', {
      email: unregisteredEmail,
      purpose: 'verify_email',
    }, testIpHeader);
    assert.equal(resendMissing.status, 200);
    assert.equal(resendMissing.json?.devOtp, undefined);

    const resetMissing = await makeClient(baseUrl).request('POST', '/api/auth/request-reset', {
      email: unregisteredEmail,
    }, testIpHeader);
    assert.equal(resetMissing.status, 200);
    assert.equal(resetMissing.json?.devOtp, undefined);

    const verifyMissing = await makeClient(baseUrl).request('POST', '/api/auth/verify-otp', {
      email: unregisteredEmail,
      code: '123456',
    }, testIpHeader);
    assert.equal(verifyMissing.status, 400);

    const resetPwMissing = await makeClient(baseUrl).request('POST', '/api/auth/reset-password', {
      email: unregisteredEmail,
      code: '123456',
      newPassword: password,
    }, testIpHeader);
    assert.equal(resetPwMissing.status, 400);

    // 2. Register and verify finder, owner, outsider
    const registerAndVerify = async (email: string, nickname: string, idx: number) => {
      const client = makeClient(baseUrl);
      const regIp = { 'x-forwarded-for': `10.99.10.${idx}` };
      const reg = await client.request('POST', '/api/auth/register', {
        fullName: `${nickname} Student`,
        nickname,
        email,
        college: 'CISTM',
        password,
      }, regIp);
      assert.equal(reg.status, 201, `Register failed for ${email}: ${reg.text}`);
      const otp = String(reg.json?.devOtp || '');
      assert.match(otp, /^\d{6}$/);
      const ver = await client.request('POST', '/api/auth/verify-otp', { email, code: otp }, regIp);
      assert.equal(ver.status, 200, `Verify failed for ${email}: ${ver.text}`);
      const userObj = ver.json?.user as { id: string } | undefined;
      assert.ok(userObj?.id);
      createdUserIds.push(userObj.id);
      return { client, userId: userObj.id };
    };

    const finder = await registerAndVerify(finderEmail, `fnd_${suffix}`, 1);
    const owner = await registerAndVerify(ownerEmail, `own_${suffix}`, 2);
    const outsider = await registerAndVerify(outsiderEmail, `out_${suffix}`, 3);

    // 3. Finder uploads a photo and creates a found item
    const validPngDataUrl = await createValidTestPngDataUrl();
    const uploadRes1 = await finder.client.request('POST', '/api/uploads', { dataUrl: validPngDataUrl });
    assert.equal(uploadRes1.status, 201, uploadRes1.text);
    const uploadedPhotoUrl1 = String(uploadRes1.json?.url || '');
    assert.ok(uploadedPhotoUrl1.startsWith('/api/media/file/'));

    const createItem = await finder.client.request('POST', '/api/items', {
      type: 'found',
      title: `Blue Test Flask ${suffix}`,
      category: 'Tumblers',
      building: 'GV',
      floor: '3rd Floor',
      landmark: 'Near CET Lounge',
      eventAt: new Date().toISOString(),
      description: 'Insulated blue tumbler with a geometric sticker.',
      custody: 'with_finder',
      securityQuestion: 'What color is the bottom boot?',
      photoUrl: uploadedPhotoUrl1,
      isPrivacyBlurred: true,
    });
    assert.equal(createItem.status, 201, createItem.text);
    const item = createItem.json?.item as { id: string; ticketId: string; photoUrl: string | null };
    assert.ok(item?.id);
    createdItemIds.push(item.id);

    const itemRow = await db
      .prepare('SELECT photo_storage_path, preview_storage_path FROM items WHERE id = ?')
      .get<{ photo_storage_path: string | null; preview_storage_path: string | null }>(item.id);
    if (itemRow?.photo_storage_path) createdStorageFiles.push(itemRow.photo_storage_path);
    if (itemRow?.preview_storage_path) createdStorageFiles.push(itemRow.preview_storage_path);

    // 4. Owner submits an ownership claim
    const submitClaim = await owner.client.request('POST', `/api/items/${item.id}/claim`, {
      securityAnswer: 'Matte black silicone boot',
      checklistMarksOwn: true,
      checklistVerifiedEmail: true,
      checklistTruthful: true,
    });
    assert.equal(submitClaim.status, 201, submitClaim.text);
    const claimId = String(submitClaim.json?.claimId || '');
    assert.ok(claimId);

    // 5. Critical PIN bypass regression checks:
    // Pending claim cannot complete return
    const pendingComplete = await finder.client.request('POST', `/api/claims/${claimId}/complete-return`, {
      handoverPin: '',
    });
    assert.equal(pendingComplete.status, 409);

    // Poster cannot bypass claim verification via PATCH confirm_returned while a pending claim exists
    const directReturnBlocked = await finder.client.request('PATCH', `/api/items/${item.id}`, {
      action: 'confirm_returned',
    });
    assert.equal(directReturnBlocked.status, 409);

    // 6. Claim workflow: the claimant can never decide their own claim, and the finder (poster of a
    // FOUND item) cannot approve alone; the finder verifies, then a moderator gives final approval.
    const claimantSelfApprove = await owner.client.request('POST', `/api/claims/${claimId}/decision`, {
      decision: 'approve',
    });
    assert.equal(claimantSelfApprove.status, 403, claimantSelfApprove.text);
    const finderApprove = await finder.client.request('POST', `/api/claims/${claimId}/decision`, {
      decision: 'approve',
    });
    assert.equal(finderApprove.status, 403, finderApprove.text);
    const outsiderDecide = await outsider.client.request('POST', `/api/claims/${claimId}/decision`, {
      decision: 'decline',
    });
    assert.equal(outsiderDecide.status, 403, outsiderDecide.text);
    const finderVerify = await finder.client.request('POST', `/api/claims/${claimId}/decision`, {
      decision: 'verify',
    });
    assert.equal(finderVerify.status, 200, finderVerify.text);
    const verifiedRow = await db
      .prepare('SELECT status, finder_verified_at, finder_verified_by_user_id FROM claims WHERE id = ?')
      .get<{ status: string; finder_verified_at: string | null; finder_verified_by_user_id: string | null }>(claimId);
    assert.equal(verifiedRow?.status, 'pending');
    assert.ok(verifiedRow?.finder_verified_at);
    assert.equal(verifiedRow?.finder_verified_by_user_id, finder.userId);

    // A moderator who is not part of the claim approves; nobody but the owner sees the PIN.
    await db.prepare(`UPDATE profiles SET role = 'moderator' WHERE id = ?`).run(outsider.userId);
    const modQueue = await outsider.client.request('GET', '/api/admin/overview');
    assert.equal(modQueue.status, 200, modQueue.text);
    const queued = (modQueue.json?.pendingClaims as Array<{ id: string; canDecide: boolean; finderVerifiedAt: string | null }>) || [];
    const queuedClaim = queued.find((c) => c.id === claimId);
    assert.ok(queuedClaim?.canDecide);
    assert.ok(queuedClaim?.finderVerifiedAt);
    const approveRes = await outsider.client.request('POST', `/api/claims/${claimId}/decision`, {
      decision: 'approve',
    });
    await db.prepare(`UPDATE profiles SET role = 'student' WHERE id = ?`).run(outsider.userId);
    assert.equal(approveRes.status, 200, approveRes.text);
    assert.equal(approveRes.json?.handoverPin, null);
    const approvedRow = await db
      .prepare('SELECT status, approved_at, approved_by_user_id, returned_at FROM claims WHERE id = ?')
      .get<{ status: string; approved_at: string | null; approved_by_user_id: string | null; returned_at: string | null }>(claimId);
    assert.equal(approvedRow?.status, 'approved');
    assert.ok(approvedRow?.approved_at);
    assert.equal(approvedRow?.approved_by_user_id, outsider.userId);
    assert.equal(approvedRow?.returned_at, null, 'approval alone must not mark the item returned');
    const approvedItem = await db.prepare('SELECT status FROM items WHERE id = ?').get<{ status: string }>(item.id);
    assert.equal(approvedItem?.status, 'claim_approved');

    // Owner fetches their claims and sees the 4-digit Handover PIN
    const ownerClaims = await owner.client.request('GET', '/api/my-claims');
    assert.equal(ownerClaims.status, 200);
    const claimsList = (ownerClaims.json?.ownershipClaims as Array<{ id: string; handoverPin: string | null }>) || [];
    const matchedClaim = claimsList.find((c) => c.id === claimId);
    assert.ok(matchedClaim?.handoverPin && /^\d{4}$/.test(matchedClaim.handoverPin));
    const validPin = matchedClaim.handoverPin;

    // Owner cannot self-complete without finder entering PIN
    const ownerSelfComplete = await owner.client.request('POST', `/api/claims/${claimId}/complete-return`, {
      handoverPin: validPin,
    });
    assert.equal(ownerSelfComplete.status, 403);

    // Finder entering wrong PIN fails with 400
    const wrongPin = validPin === '1234' ? '5678' : '1234';
    const badPinRes = await finder.client.request('POST', `/api/claims/${claimId}/complete-return`, {
      handoverPin: wrongPin,
    });
    assert.equal(badPinRes.status, 400);

    // Finder entering valid PIN completes return and sets 7-day purge
    const goodPinRes = await finder.client.request('POST', `/api/claims/${claimId}/complete-return`, {
      handoverPin: validPin,
    });
    assert.equal(goodPinRes.status, 200, goodPinRes.text);
    assert.ok(goodPinRes.json?.purgePhotoAt);
    const returnedRow = await db
      .prepare('SELECT status, returned_at FROM claims WHERE id = ?')
      .get<{ status: string; returned_at: string | null }>(claimId);
    assert.equal(returnedRow?.status, 'returned');
    assert.ok(returnedRow?.returned_at);

    // 7. Duplicate open moderation flag rejected with 409
    const flag1 = await outsider.client.request('POST', `/api/items/${item.id}/flag`, {
      reason: 'Suspicious Listing',
      notes: 'First report for regression verification.',
    });
    assert.equal(flag1.status, 201, flag1.text);
    const flag2 = await outsider.client.request('POST', `/api/items/${item.id}/flag`, {
      reason: 'Suspicious Listing',
      notes: 'Duplicate report while open.',
    });
    assert.equal(flag2.status, 409);

    // 8. Archived item & media protection
    const uploadRes2 = await finder.client.request('POST', '/api/uploads', { dataUrl: validPngDataUrl });
    assert.equal(uploadRes2.status, 201, uploadRes2.text);
    const uploadedPhotoUrl2 = String(uploadRes2.json?.url || '');
    assert.ok(uploadedPhotoUrl2.startsWith('/api/media/file/'));

    const archivedCreate = await finder.client.request('POST', '/api/items', {
      type: 'found',
      title: `Archived Test Umbrella ${suffix}`,
      category: 'Accessories',
      building: 'GL',
      landmark: 'Library Steps',
      eventAt: new Date().toISOString(),
      description: 'Compact navy umbrella.',
      custody: 'with_finder',
      photoUrl: uploadedPhotoUrl2,
    });
    assert.equal(archivedCreate.status, 201, archivedCreate.text);
    const archItem = archivedCreate.json?.item as { id: string; ticketId: string };
    createdItemIds.push(archItem.id);
    const archRow = await db
      .prepare('SELECT photo_storage_path, preview_storage_path FROM items WHERE id = ?')
      .get<{ photo_storage_path: string | null; preview_storage_path: string | null }>(archItem.id);
    if (archRow?.photo_storage_path) createdStorageFiles.push(archRow.photo_storage_path);
    if (archRow?.preview_storage_path) createdStorageFiles.push(archRow.preview_storage_path);

    const fileKey = path.basename(String(archRow?.photo_storage_path || ''));
    const previewKey = path.basename(String(archRow?.preview_storage_path || ''));
    assert.ok(fileKey);
    assert.ok(previewKey);

    // Active unblurred item: guests never receive ?variant=original in DTO and cannot fetch original media
    const guestItemDetail = await makeClient(baseUrl).request('GET', `/api/items/${archItem.id}`);
    assert.equal(guestItemDetail.status, 200);
    const guestItemDto = guestItemDetail.json?.item as { photoUrl: string | null; isPrivacyBlurred: boolean };
    assert.equal(guestItemDto.isPrivacyBlurred, false);
    assert.equal(guestItemDto.photoUrl, `/api/media/item/${archItem.id}?variant=preview`);

    const guestOrigRes = await makeClient(baseUrl).request('GET', `/api/media/item/${archItem.id}?variant=original`);
    assert.equal(guestOrigRes.status, 401);
    const guestDefaultRes = await makeClient(baseUrl).request('GET', `/api/media/item/${archItem.id}`);
    assert.equal(guestDefaultRes.status, 401);
    const guestPreviewItemRes = await makeClient(baseUrl).request(
      'GET',
      `/api/media/item/${archItem.id}?variant=preview`
    );
    assert.equal(guestPreviewItemRes.status, 200);
    assert.equal(guestPreviewItemRes.headers.get('cache-control'), 'private, no-store');

    // Unverified student cannot fetch ?variant=original either (403)
    const unverifiedEmail = `unverified.${suffix}@plm.edu.ph`;
    const unverifiedId = crypto.randomUUID();
    const createdAtNow = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO profiles (id, full_name, nickname, email, college, avatar_url, password_hash, role, is_verified, is_suspended, created_at, updated_at)
         VALUES (?, 'Unverified User', ?, ?, 'CET', '/assets/images/avatar-maki.jpg', 'hash', 'student', 0, 0, ?, ?)`
      )
      .run(unverifiedId, `unver_${suffix}`, unverifiedEmail, createdAtNow, createdAtNow);
    createdUserIds.push(unverifiedId);
    const unverifiedSession = await createSession(unverifiedId, false);

    const unverifiedClient = makeClient(baseUrl);
    const unverifiedOrigRes = await unverifiedClient.request(
      'GET',
      `/api/media/item/${archItem.id}?variant=original`,
      undefined,
      { authorization: `Bearer ${unverifiedSession.rawToken}` }
    );
    assert.equal(unverifiedOrigRes.status, 403);

    // Verified student CAN view active item's original image
    const verifiedOrigRes = await outsider.client.request('GET', `/api/media/item/${archItem.id}?variant=original`);
    assert.equal(verifiedOrigRes.status, 200);
    assert.equal(verifiedOrigRes.headers.get('cache-control'), 'private, no-store');

    // Active preview returns 200 with Cache-Control: private, no-store
    const activePreviewRes = await makeClient(baseUrl).request('GET', `/api/media/preview/${previewKey}`);
    assert.equal(activePreviewRes.status, 200);
    assert.equal(activePreviewRes.headers.get('cache-control'), 'private, no-store');

    // Unattached / non-existent preview key returns 404
    const orphanPreviewRes = await makeClient(baseUrl).request(
      'GET',
      `/api/media/preview/${crypto.randomUUID()}.jpg`
    );
    assert.equal(orphanPreviewRes.status, 404);

    // Profile & item responses never expose passwordHash or password_hash
    const meRes = await finder.client.request('GET', '/api/auth/me');
    assert.equal(meRes.status, 200);
    assert.equal(meRes.text.includes('passwordHash'), false);
    assert.equal(meRes.text.includes('password_hash'), false);

    await db.prepare(`UPDATE items SET status = 'archived' WHERE id = ?`).run(archItem.id);

    // Feed excludes archived items
    const feedRes = await makeClient(baseUrl).request('GET', '/api/items');
    assert.equal(feedRes.status, 200);
    const feedItems = (feedRes.json?.items as Array<{ id: string }>) || [];
    assert.equal(feedItems.some((i) => i.id === archItem.id), false);

    // Guest & unrelated user get 404 on archived item, /api/media/item/:id, /api/media/file/:fileKey, and /api/media/preview/:previewKey
    assert.equal((await makeClient(baseUrl).request('GET', `/api/items/${archItem.id}`)).status, 404);
    assert.equal((await outsider.client.request('GET', `/api/items/${archItem.id}`)).status, 404);
    assert.equal((await makeClient(baseUrl).request('GET', `/api/media/item/${archItem.id}?variant=preview`)).status, 404);
    assert.equal((await outsider.client.request('GET', `/api/media/item/${archItem.id}?variant=original`)).status, 404);
    assert.equal((await outsider.client.request('GET', `/api/media/file/${fileKey}`)).status, 404);
    assert.equal((await makeClient(baseUrl).request('GET', `/api/media/preview/${previewKey}`)).status, 404);
    assert.equal((await outsider.client.request('GET', `/api/media/preview/${previewKey}`)).status, 404);

    // Author can still access their archived item & media with private no-store caching
    assert.equal((await finder.client.request('GET', `/api/items/${archItem.id}`)).status, 200);
    const authorItemPreview = await finder.client.request('GET', `/api/media/item/${archItem.id}?variant=original`);
    assert.equal(authorItemPreview.status, 200);
    assert.equal(authorItemPreview.headers.get('cache-control'), 'private, no-store');
    assert.equal((await finder.client.request('GET', `/api/media/file/${fileKey}`)).status, 200);
    const authorDirectPreview = await finder.client.request('GET', `/api/media/preview/${previewKey}`);
    assert.equal(authorDirectPreview.status, 200);
    assert.equal(authorDirectPreview.headers.get('cache-control'), 'private, no-store');

    // 9. Reference-check & maintenance lock regression
    assert.equal(
      await isMediaStillReferenced({
        excludeItemId: 'non-existent-id',
        originalStoragePath: archRow?.photo_storage_path,
      }),
      true
    );
    assert.equal(
      await isMediaStillReferenced({
        excludeItemId: archItem.id,
        originalStoragePath: archRow?.photo_storage_path,
      }),
      false
    );

    const futureLease = new Date(Date.now() + 60_000).toISOString();
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO maintenance_locks (lock_name, owner_token, locked_until, updated_at)
         VALUES ('lifecycle_maintenance', 'other-worker', ?, ?)
         ON CONFLICT(lock_name) DO UPDATE SET owner_token = excluded.owner_token, locked_until = excluded.locked_until, updated_at = excluded.updated_at`
      )
      .run(futureLease, nowIso);
    const lockedRes = await runLifecycleMaintenance(true);
    assert.equal(lockedRes.skippedLock, true);
    await db.prepare(`DELETE FROM maintenance_locks WHERE lock_name = 'lifecycle_maintenance'`).run();

    // 10. Cron secret protection
    const unauthCron = await makeClient(baseUrl).request('GET', '/api/cron/maintenance');
    assert.equal(unauthCron.status, 401);

    const authCron = await makeClient(baseUrl).request('GET', '/api/cron/maintenance', undefined, {
      authorization: `Bearer ${testCronSecret}`,
    });
    assert.equal(authCron.status, 200);
    assert.equal(authCron.json?.ok, true);
    const runRow = await db.prepare(`SELECT value FROM system_meta WHERE key = 'cron_maintenance_last_run'`).get<{ value: string }>();
    const runRecord = JSON.parse(String(runRow?.value ?? '{}'));
    assert.ok(Date.now() - Date.parse(runRecord.at) < 60_000, 'cron run is recorded with a fresh timestamp');
    assert.equal(runRecord.trigger, 'manual');
    assert.ok(['ok', 'not_configured', 'failed'].includes(runRecord.smtpLogin), 'SMTP login status is recorded');
    assert.ok(!JSON.stringify(runRecord).includes(testCronSecret), 'the record never contains the cron secret');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    for (const rel of createdStorageFiles) {
      const base = path.basename(rel);
      for (const candidate of [path.resolve(ORIGINALS_DIR, base), path.resolve(PREVIEWS_DIR, base)]) {
        if (fs.existsSync(candidate)) {
          fs.unlinkSync(candidate);
        }
      }
    }

    for (const itemId of createdItemIds) {
      await db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
    }
    for (const userId of createdUserIds) {
      await db.prepare('DELETE FROM profiles WHERE id = ?').run(userId);
    }
    for (const email of createdUserEmails) {
      await db.prepare('DELETE FROM otp_codes WHERE email = ?').run(email);
    }
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE '%10.99.%' OR key LIKE '%127.0.0.1%' OR key LIKE '%::1%'`).run();

    process.env = prevEnv;
    resetEnvCache();
  }
});

test('convertQuestionPlaceholders preserves JSONB ?, ?|, ?& operators and quoted/comment text while rewriting bind params', () => {
  assert.equal(
    convertQuestionPlaceholders(`SELECT * FROM audit_logs WHERE metadata ? 'key' AND actor_user_id = ?`),
    `SELECT * FROM audit_logs WHERE metadata ? 'key' AND actor_user_id = $1`
  );
  assert.equal(
    convertQuestionPlaceholders(`SELECT * FROM audit_logs WHERE metadata ? ? AND entity_type = ?`),
    `SELECT * FROM audit_logs WHERE metadata ? $1 AND entity_type = $2`
  );
  assert.equal(
    convertQuestionPlaceholders(`SELECT * FROM docs WHERE payload ?| ARRAY[?, ?] AND tags ?& ?`),
    `SELECT * FROM docs WHERE payload ?| ARRAY[$1, $2] AND tags ?& $3`
  );
  assert.equal(
    convertQuestionPlaceholders(
      `SELECT * FROM docs WHERE (doc->'nested') ? 'flag' AND doc->'nested' ? 'leaf' AND doc->0 ? ? AND col::jsonb ? ? AND "meta" ? 'x' AND arr[1] ? 'y'`
    ),
    `SELECT * FROM docs WHERE (doc->'nested') ? 'flag' AND doc->'nested' ? 'leaf' AND doc->0 ? $1 AND col::jsonb ? $2 AND "meta" ? 'x' AND arr[1] ? 'y'`
  );
  assert.equal(
    convertQuestionPlaceholders(
      `SELECT 'what?' AS q, 'escaped ''?' AS eq, E'it\\'s ? still\\' ?' AS es, "col?" FROM t -- ? comment\n /* outer /* ? nested */ still comment ? */ WHERE a = ? AND b = $tag$?not?$tag$ AND payload ?| $2`
    ),
    `SELECT 'what?' AS q, 'escaped ''?' AS eq, E'it\\'s ? still\\' ?' AS es, "col?" FROM t -- ? comment\n /* outer /* ? nested */ still comment ? */ WHERE a = $1 AND b = $tag$?not?$tag$ AND payload ?| $2`
  );
});

test('getPostgresPoolConfig right-sizes pools, strips SSL URL params before pg parses connectionString, and closes failed pools', async () => {
  const prevEnv = { ...process.env };
  try {
    process.env = { ...VALID_PROD_ENV, VERCEL: '1' };
    resetEnvCache();
    const urlWithVerifyFull = `${VALID_PROD_ENV.SUPABASE_DATABASE_URL!}?sslmode=verify-full&uselibpqcompat=true&application_name=plmahanap`;
    const vercelCfg = getPostgresPoolConfig(urlWithVerifyFull, process.env);
    assert.equal(vercelCfg.max, 2);
    assert.equal(vercelCfg.idleTimeoutMillis, 10_000);
    assert.equal(vercelCfg.allowExitOnIdle, true);
    assert.doesNotMatch(vercelCfg.connectionString, /sslmode=|uselibpqcompat=/);
    assert.match(vercelCfg.connectionString, /application_name=plmahanap/);
    assert.deepEqual(vercelCfg.ssl, { rejectUnauthorized: true });

    // Confirm pg Client respects explicit ssl config without URL param override
    const pgClient = new Client(vercelCfg);
    assert.equal(typeof pgClient.ssl, 'object');
    const clientSsl = pgClient.ssl as unknown as { rejectUnauthorized?: boolean } | null;
    assert.equal(clientSsl?.rejectUnauthorized, true);

    process.env = { ...VALID_PROD_ENV, VERCEL: '' };
    resetEnvCache();
    const nodeCfg = getPostgresPoolConfig(VALID_PROD_ENV.SUPABASE_DATABASE_URL!, process.env);
    assert.equal(nodeCfg.max, 10);
    assert.equal(nodeCfg.idleTimeoutMillis, 20_000);
    assert.equal(nodeCfg.allowExitOnIdle, false);

    const overrideCfg = getPostgresPoolConfig(VALID_PROD_ENV.SUPABASE_DATABASE_URL!, {
      ...process.env,
      VERCEL: '1',
      PG_POOL_MAX: '4',
    });
    assert.equal(overrideCfg.max, 4);

    let endCalls = 0;
    let errorListenerAttached = false;
    await assert.rejects(
      () =>
        connectPostgresPool(vercelCfg, () => ({
          on(event) {
            if (event === 'error') errorListenerAttached = true;
          },
          async query() {
            throw new Error('ECONNREFUSED');
          },
          async end() {
            endCalls += 1;
          },
        })),
      /ECONNREFUSED/
    );
    assert.equal(errorListenerAttached, true);
    assert.equal(endCalls, 1);

    // Reject weak production SSL params even via ssl=false or uselibpqcompat+sslmode=require
    assert.throws(
      () =>
        validateEnvironment({
          ...VALID_PROD_ENV,
          SUPABASE_DATABASE_URL: 'postgresql://postgres:secret@db.plmahanap-prod.supabase.co:5432/postgres?ssl=false',
        }),
      /cannot disable TLS verification/
    );
    assert.throws(
      () =>
        validateEnvironment({
          ...VALID_PROD_ENV,
          SUPABASE_DATABASE_URL:
            'postgresql://postgres:secret@db.plmahanap-prod.supabase.co:5432/postgres?sslmode=require&uselibpqcompat=true',
        }),
      /cannot disable TLS verification/
    );
  } finally {
    process.env = prevEnv;
    resetEnvCache();
  }
});

test('normalizeVercelApiUrl restores /api/* paths and preserves query params from Vercel rewrites', () => {
  assert.equal(normalizeVercelApiUrl('/api?__route=items&status=active'), '/api/items?status=active');
  assert.equal(
    normalizeVercelApiUrl('/api?__route=media/item/123e4567-e89b-12d3-a456-426614174000&variant=preview'),
    '/api/media/item/123e4567-e89b-12d3-a456-426614174000?variant=preview'
  );
  assert.equal(normalizeVercelApiUrl('/api?__route=health'), '/api/health');
  assert.equal(normalizeVercelApiUrl('/api/auth/me?check=1'), '/api/auth/me?check=1');
});

test('storage hardening validates paths, rejects getPublicUrl/direct Storage URLs, and handles partial-upload cleanup failures', async () => {
  const storageSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/storage.ts'), 'utf8');
  assert.doesNotMatch(storageSrc, /getPublicUrl/);

  // 1. Valid vs invalid media URLs
  assert.equal(
    isAllowedMediaUrl('/api/media/preview/550e8400-e29b-41d4-a716-446655440000.jpg'),
    true
  );
  assert.equal(
    isAllowedMediaUrl('/api/media/preview/550e8400-e29b-41d4-a716-446655440000.jpg?token=1'),
    false
  );
  assert.equal(
    isAllowedMediaUrl('https://plmahanap-prod.supabase.co/storage/v1/object/sign/item-previews/previews/test.jpg'),
    false
  );

  // 2. Storage path validation rejects traversal, wrong prefixes, and invalid filenames
  const validOrig = 'originals/550e8400-e29b-41d4-a716-446655440000.png';
  const validPrev = 'previews/550e8400-e29b-41d4-a716-446655440000.jpg';
  assert.equal(validateStorageObjectPath(validOrig, 'originals'), validOrig);
  assert.equal(validateStorageObjectPath(validPrev, 'previews'), validPrev);

  const badOrigPaths = [
    '../secrets/550e8400-e29b-41d4-a716-446655440000.png',
    'originals/../../etc/passwd',
    '/originals/550e8400-e29b-41d4-a716-446655440000.png',
    'previews/550e8400-e29b-41d4-a716-446655440000.jpg',
    'originals/not-a-uuid.png',
    'originals/550e8400-e29b-41d4-a716-446655440000.svg',
  ];
  for (const bad of badOrigPaths) {
    assert.throws(() => validateStorageObjectPath(bad, 'originals'), InvalidStoragePathError);
    await assert.rejects(() => readOriginalStorageBuffer(bad), InvalidStoragePathError);
    await assert.rejects(() => getSignedOriginalUrl(bad), InvalidStoragePathError);
    assert.throws(
      () => collectStorageDeletionCandidates({ originalStoragePath: bad }),
      InvalidStoragePathError
    );
    await assert.rejects(
      () => deleteStoredMediaObject({ originalStoragePath: bad }),
      InvalidStoragePathError
    );
  }

  for (const badPrev of [
    'originals/550e8400-e29b-41d4-a716-446655440000.jpg',
    'previews/550e8400-e29b-41d4-a716-446655440000.png',
    'previews/../evil.jpg',
  ]) {
    await assert.rejects(() => readPreviewStorageBuffer(badPrev), InvalidStoragePathError);
    await assert.rejects(() => getSignedPreviewUrl(badPrev), InvalidStoragePathError);
    await assert.rejects(
      () => deleteStoredMediaObject({ previewStoragePath: badPrev }),
      InvalidStoragePathError
    );
  }

  // 3. Partial-upload cleanup preserves orphanedPath and cleanup error when cleanup fails
  const pngDataUrl = await createValidTestPngDataUrl();
  const rawPng = Buffer.from(pngDataUrl.split(',')[1]!, 'base64');

  let cleanedPath: string | null = null;
  await assert.rejects(
    () =>
      uploadMediaWithBlurredPreview(rawPng, 'image/png', {
        async uploadOriginal() {
          return { error: null };
        },
        async uploadPreview() {
          return { error: { message: 'preview bucket unavailable' } };
        },
        async removeOriginal(storagePath) {
          cleanedPath = storagePath;
          return { error: null };
        },
      }),
    /preview bucket unavailable/
  );
  assert.ok(cleanedPath && /^originals\/[0-9a-f-]+\.png$/i.test(cleanedPath));

  await assert.rejects(
    () =>
      uploadMediaWithBlurredPreview(rawPng, 'image/png', {
        async uploadOriginal() {
          return { error: null };
        },
        async uploadPreview() {
          return { error: { message: 'preview write timeout' } };
        },
        async removeOriginal() {
          return { error: { message: 'cleanup 503' } };
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof PartialUploadCleanupError);
      assert.match(err.orphanedPath, /^originals\/[0-9a-f-]+\.png$/i);
      assert.equal(err.uploadError, 'preview write timeout');
      assert.equal(err.cleanupError, 'cleanup 503');
      return true;
    }
  );
});

test('runLifecycleMaintenance renews active lease, skips in-process overlap, and aborts cleanly if ownership is lost', async () => {
  await getApiExpressApp();
  const suffix = crypto.randomUUID().slice(0, 8);
  const userId = crypto.randomUUID();
  const itemId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const pastIso = new Date(Date.now() - 3600_000).toISOString();
  const futureIso = new Date(Date.now() + 86_400_000).toISOString();

  await db
    .prepare(
      `INSERT INTO profiles (id, full_name, nickname, email, college, avatar_url, password_hash, role, is_verified, is_suspended, created_at, updated_at)
       VALUES (?, 'Maint Tester', ?, ?, 'CISTM', '/assets/images/avatar-maki.jpg', 'hash', 'student', 1, 0, ?, ?)`
    )
    .run(userId, `maint_${suffix}`, `maint.${suffix}@plm.edu.ph`, nowIso, nowIso);

  await db
    .prepare(
      `INSERT INTO items (id, ticket_id, user_id, type, status, title, category, building, landmark, event_at, description, photo_url, auto_archives_at, purge_photo_at, created_at, updated_at)
       VALUES (?, ?, ?, 'found', 'returned', 'Lease Test Item', 'Accessories', 'GV', 'Hallway', ?, 'Desc', '/assets/images/umbrella.jpg', ?, ?, ?, ?)`
    )
    .run(itemId, `T-${suffix}`, userId, nowIso, futureIso, pastIso, nowIso, nowIso);

  try {
    // 1. Overlapping call while run 1 is paused inside beforeEachPurgeItem skips cleanly
    let releasePause!: () => void;
    const pauseGate = new Promise<void>((resolve) => {
      releasePause = resolve;
    });
    let enteredHook!: () => void;
    const hookEntered = new Promise<void>((resolve) => {
      enteredHook = resolve;
    });

    const run1Promise = runLifecycleMaintenance(true, {
      leaseTtlMs: 90,
      async beforeEachPurgeItem() {
        enteredHook();
        await pauseGate;
      },
    });
    await hookEntered;

    const overlappingRun = await runLifecycleMaintenance(true);
    assert.equal(overlappingRun.skippedLock, true);

    // Wait longer than initial 90ms lease TTL so heartbeat renewal must keep the lease alive
    await new Promise((r) => setTimeout(r, 140));
    const lockRow = await db
      .prepare(`SELECT owner_token, locked_until FROM maintenance_locks WHERE lock_name = 'lifecycle_maintenance'`)
      .get<{ owner_token: string; locked_until: string }>();
    assert.ok(lockRow?.owner_token);
    assert.ok(Date.parse(String(lockRow.locked_until)) > Date.now() - 20);

    releasePause();
    const run1Res = await run1Promise;
    assert.equal(run1Res.leaseLost, undefined);
    assert.equal(run1Res.purgedPhotos, 1);

    // 2. If another worker forcibly takes ownership mid-run, maintenance aborts cleanly without mutating the item
    const item2Id = crypto.randomUUID();
    await db
      .prepare(
        `INSERT INTO items (id, ticket_id, user_id, type, status, title, category, building, landmark, event_at, description, photo_url, auto_archives_at, purge_photo_at, created_at, updated_at)
         VALUES (?, ?, ?, 'found', 'returned', 'Stolen Lease Item', 'Accessories', 'GV', 'Hallway', ?, 'Desc', '/assets/images/umbrella.jpg', ?, ?, ?, ?)`
      )
      .run(item2Id, `T2-${suffix}`, userId, nowIso, futureIso, pastIso, nowIso, nowIso);

    try {
      const lostRes = await runLifecycleMaintenance(true, {
        leaseTtlMs: 5_000,
        async beforeEachPurgeItem() {
          await db
            .prepare(`UPDATE maintenance_locks SET owner_token = 'other-worker' WHERE lock_name = 'lifecycle_maintenance'`)
            .run();
        },
      });
      assert.equal(lostRes.leaseLost, true);
      assert.equal(lostRes.purgedPhotos, 0);

      const untouchedItem = await db
        .prepare('SELECT photo_url FROM items WHERE id = ?')
        .get<{ photo_url: string | null }>(item2Id);
      assert.equal(untouchedItem?.photo_url, '/assets/images/umbrella.jpg');
    } finally {
      await db.prepare('DELETE FROM items WHERE id = ?').run(item2Id);
    }

    assert.equal(await renewMaintenanceLock('lifecycle_maintenance', 'non-existent-owner'), false);
  } finally {
    await db.prepare(`DELETE FROM maintenance_locks WHERE lock_name = 'lifecycle_maintenance'`).run();
    await db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
    await db.prepare('DELETE FROM profiles WHERE id = ?').run(userId);
  }
});

test('runMigrationsWithClient holds PostgreSQL advisory lock, rolls back failures, and always unlocks', async () => {
  const tmpMigDir = fs.mkdtempSync(path.join(process.cwd(), 'tmp-mig-test-'));
  try {
    fs.writeFileSync(path.join(tmpMigDir, '001_first.sql'), 'CREATE TABLE t1 (id INT);');
    fs.writeFileSync(path.join(tmpMigDir, '002_second.sql'), 'CREATE UNIQUE INDEX bad_idx ON t1(id);');

    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const client: MigrationClientLike = {
      async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
        queries.push({ sql, params });
        if (sql.startsWith('SELECT version FROM public.schema_migrations')) {
          return { rows: [] as T[] };
        }
        if (sql.includes('bad_idx')) {
          throw new Error('duplicate key value violates unique constraint');
        }
        return { rows: [] as T[] };
      },
    };

    await assert.rejects(
      () => runMigrationsWithClient(client, tmpMigDir),
      /duplicate key value/
    );

    assert.equal(queries[0]?.sql, 'SELECT pg_advisory_lock($1)');
    assert.deepEqual(queries[0]?.params, [MIGRATION_ADVISORY_LOCK_KEY]);
    assert.ok(queries.some((q) => q.sql === 'COMMIT' && queries.indexOf(q) > 0));
    assert.ok(queries.some((q) => q.sql === 'ROLLBACK'));
    const lastQuery = queries[queries.length - 1];
    assert.equal(lastQuery?.sql, 'SELECT pg_advisory_unlock($1)');
    assert.deepEqual(lastQuery?.params, [MIGRATION_ADVISORY_LOCK_KEY]);

    // 002 was NOT recorded after rollback
    const recorded002 = queries.some(
      (q) =>
        q.sql.includes('INSERT INTO public.schema_migrations') &&
        Array.isArray(q.params) &&
        q.params[0] === '002_second'
    );
    assert.equal(recorded002, false);
  } finally {
    fs.rmSync(tmpMigDir, { recursive: true, force: true });
  }
});

test('validateProductionSchemaInspection verifies tables, views, columns, indexes, constraints, RLS, FORCE RLS, effective grants, FKs, migrations, and private buckets', () => {
  const makeValidSnapshot = (): ProductionSchemaInspection => ({
    tables: [...REQUIRED_PRODUCTION_TABLES],
    views: [...REQUIRED_PRODUCTION_VIEWS],
    columns: [...REQUIRED_PRODUCTION_COLUMNS],
    indexes: [...REQUIRED_PRODUCTION_INDEXES],
    constraints: [...REQUIRED_PRODUCTION_CONSTRAINTS],
    functions: [...REQUIRED_PRODUCTION_FUNCTIONS],
    rlsEnabledTables: [...REQUIRED_PRODUCTION_TABLES],
    forceRlsTables: [...REQUIRED_PRODUCTION_TABLES],
    rlsPolicies: [],
    tablePrivileges: [
      { grantee: 'anon', tableName: 'categories', privilegeType: 'SELECT' },
      { grantee: 'anon', tableName: 'campus_locations', privilegeType: 'SELECT' },
      { grantee: 'anon', tableName: 'items_public', privilegeType: 'SELECT' },
      { grantee: 'authenticated', tableName: 'categories', privilegeType: 'SELECT' },
      { grantee: 'authenticated', tableName: 'campus_locations', privilegeType: 'SELECT' },
      { grantee: 'authenticated', tableName: 'items_public', privilegeType: 'SELECT' },
      { grantee: 'authenticated', tableName: 'profiles_public', privilegeType: 'SELECT' },
    ],
    profilesPasswordHashPrivileges: [],
    profilesAuthUserIdPrivileges: [],
    schemaPrivileges: [{ grantee: 'authenticated', privilegeType: 'USAGE' }],
    sequencePrivileges: [],
    functionDetails: REQUIRED_PRODUCTION_FUNCTIONS.map((proname) => ({
      proname,
      prosecdef: true,
      proconfig: ['search_path=pg_catalog, public, pg_temp'],
      grantees: ['authenticated'],
    })),
    viewDetails: [
      {
        viewname: 'profiles_public',
        definition: 'SELECT id, full_name, nickname, college, avatar_url FROM profiles',
        options: ['security_barrier=true'],
      },
      {
        viewname: 'items_public',
        definition: 'SELECT id, ticket_id, photo_url FROM items WHERE status <> archived',
        options: ['security_barrier=true'],
      },
    ],
    foreignKeys: [
      { conname: 'fk_items_user', tableName: 'items', refTableName: 'profiles' },
      { conname: 'fk_claims_item', tableName: 'claims', refTableName: 'items' },
      { conname: 'fk_claims_user', tableName: 'claims', refTableName: 'profiles' },
      { conname: 'fk_media_uploads_user', tableName: 'media_uploads', refTableName: 'profiles' },
    ],
    appliedMigrations: [...REQUIRED_MIGRATION_VERSIONS],
    storageBuckets: [
      { id: 'item-originals', isPublic: false },
      { id: 'item-previews', isPublic: false },
    ],
    storagePolicies: [],
  });

  // Valid snapshot succeeds
  assert.doesNotThrow(() => validateProductionSchemaInspection(makeValidSnapshot()));

  // The real migrated profiles_public view filters on auth_user_id in WHERE — that must pass.
  const realProfilesView = makeValidSnapshot();
  realProfilesView.viewDetails![0].definition =
    'SELECT id, full_name, nickname, email, college FROM profiles p WHERE ((auth_user_id = auth.uid()) OR is_moderator());';
  assert.doesNotThrow(() => validateProductionSchemaInspection(realProfilesView));

  // ...but projecting password_hash or auth_user_id must fail.
  const leakyProfilesView = makeValidSnapshot();
  leakyProfilesView.viewDetails![0].definition = 'SELECT id, auth_user_id, password_hash FROM profiles';
  assert.throws(() => validateProductionSchemaInspection(leakyProfilesView), /must not expose password_hash/);

  // Missing view fails
  const missingView = makeValidSnapshot();
  missingView.views = ['items_public'];
  assert.throws(() => validateProductionSchemaInspection(missingView), /Missing view public\.profiles_public/);

  // Missing FORCE ROW LEVEL SECURITY fails
  const missingForceRls = makeValidSnapshot();
  missingForceRls.forceRlsTables = REQUIRED_PRODUCTION_TABLES.filter((t) => t !== 'sessions');
  assert.throws(() => validateProductionSchemaInspection(missingForceRls), /FORCE ROW LEVEL SECURITY.*public\.sessions/);

  // Unsafe write grant fails
  const unsafeWrite = makeValidSnapshot();
  unsafeWrite.tablePrivileges.push({ grantee: 'authenticated', tableName: 'items', privilegeType: 'INSERT' });
  assert.throws(() => validateProductionSchemaInspection(unsafeWrite), /Unsafe INSERT privilege/);

  // Unsafe SELECT on password_hash or auth_user_id fails
  const unsafeProfileSelect = makeValidSnapshot();
  unsafeProfileSelect.profilesPasswordHashPrivileges.push({
    grantee: 'authenticated',
    privilegeType: 'SELECT',
  });
  assert.throws(() => validateProductionSchemaInspection(unsafeProfileSelect), /password_hash/);

  const unsafeAuthUserSelect = makeValidSnapshot();
  unsafeAuthUserSelect.profilesAuthUserIdPrivileges?.push({
    grantee: 'authenticated',
    privilegeType: 'SELECT',
  });
  assert.throws(() => validateProductionSchemaInspection(unsafeAuthUserSelect), /auth_user_id/);

  // Unsafe schema CREATE or sequence privileges or function misconfiguration fails
  const unsafeSchemaCreate = makeValidSnapshot();
  unsafeSchemaCreate.schemaPrivileges = [{ grantee: 'PUBLIC', privilegeType: 'CREATE' }];
  assert.throws(() => validateProductionSchemaInspection(unsafeSchemaCreate), /CREATE privilege on schema public/);

  const unsafeSeq = makeValidSnapshot();
  unsafeSeq.sequencePrivileges = [{ grantee: 'authenticated', sequenceName: 'items_seq', privilegeType: 'USAGE' }];
  assert.throws(() => validateProductionSchemaInspection(unsafeSeq), /sequence public\.items_seq/);

  const badFn = makeValidSnapshot();
  badFn.functionDetails![0] = {
    proname: 'current_profile_id',
    prosecdef: true,
    proconfig: null,
    grantees: ['PUBLIC', 'authenticated'],
  };
  assert.throws(() => validateProductionSchemaInspection(badFn), /pin search_path/);

  // Missing 001 or 003 migration fails
  const missingMig = makeValidSnapshot();
  missingMig.appliedMigrations = ['002_production_hardening', '003_security_audit_remediation'];
  assert.throws(() => validateProductionSchemaInspection(missingMig), /001_initial_schema/);

  const missing003 = makeValidSnapshot();
  missing003.appliedMigrations = ['001_initial_schema', '002_production_hardening'];
  assert.throws(() => validateProductionSchemaInspection(missing003), /003_security_audit_remediation/);

  // Public item-previews bucket or legacy policy fails
  const publicBucket = makeValidSnapshot();
  publicBucket.storageBuckets = [
    { id: 'item-originals', isPublic: false },
    { id: 'item-previews', isPublic: true },
  ];
  publicBucket.storagePolicies = ['item_previews_public_read'];
  assert.throws(() => validateProductionSchemaInspection(publicBucket), /item-previews.*private.*item_previews_public_read/);

  // Legacy caller-comparison oracle functions & permissive policies fail verification if present
  for (const fn of FORBIDDEN_PRODUCTION_FUNCTIONS) {
    const withOracle = makeValidSnapshot();
    withOracle.functions = [...REQUIRED_PRODUCTION_FUNCTIONS, fn];
    assert.throws(() => validateProductionSchemaInspection(withOracle), new RegExp(fn));
  }

  const withLegacyPolicy = makeValidSnapshot();
  withLegacyPolicy.rlsPolicies = [
    { tablename: 'items', policyname: 'items_verified_student_insert', cmd: 'INSERT', qual: null, withCheck: 'true' },
  ];
  assert.throws(() => validateProductionSchemaInspection(withLegacyPolicy), /items_verified_student_insert/);

  // Strict storage.objects policy parser allows strict non-private bucket allowlists and rejects OR / NOT NULL / LIKE / != bypasses
  const unrelatedPolicySnapshot = makeValidSnapshot();
  unrelatedPolicySnapshot.storagePolicies = ['avatars_public_read'];
  unrelatedPolicySnapshot.storagePolicyDetails = [
    { policyname: 'avatars_public_read', qual: `((bucket_id = 'avatars'::text) AND (role() = 'anon'::text))`, withCheck: null },
  ];
  assert.doesNotThrow(() => validateProductionSchemaInspection(unrelatedPolicySnapshot));

  const affectedPolicies = findAffectedStoragePolicies([
    { policyname: 'avatars_public_read', qual: `(bucket_id = 'avatars'::text)`, withCheck: null },
    { policyname: 'badges_and_avatars', qual: `bucket_id IN ('avatars', 'badges')`, withCheck: null },
    { policyname: 'custom_preview_read', qual: `(bucket_id = 'item-previews'::text)`, withCheck: null },
    { policyname: 'custom_orig_write', qual: null, withCheck: `(bucket_id = 'item-originals'::text)` },
    { policyname: 'or_bypass', qual: `((bucket_id = 'avatars'::text) OR true)`, withCheck: null },
    { policyname: 'not_null_bypass', qual: `(bucket_id IS NOT NULL)`, withCheck: null },
    { policyname: 'neq_bypass', qual: `(bucket_id <> 'other')`, withCheck: null },
    { policyname: 'like_bypass', qual: `(bucket_id LIKE 'item-%')`, withCheck: null },
    { policyname: 'not_in_bypass', qual: `(bucket_id NOT IN ('avatars'))`, withCheck: null },
    { policyname: 'global_unscoped_read', qual: 'true', withCheck: null },
  ]);
  assert.deepEqual(
    affectedPolicies.map((p) => p.policyname),
    [
      'custom_preview_read',
      'custom_orig_write',
      'or_bypass',
      'not_null_bypass',
      'neq_bypass',
      'like_bypass',
      'not_in_bypass',
      'global_unscoped_read',
    ]
  );

  const broadStorageSnapshot = makeValidSnapshot();
  broadStorageSnapshot.storagePolicyDetails = [
    { policyname: 'global_unscoped_read', qual: 'true', withCheck: null },
  ];
  assert.throws(
    () => validateProductionSchemaInspection(broadStorageSnapshot),
    /Unsafe storage\.objects policy 'global_unscoped_read'/
  );
});

test('SQL migrations and local SQLite enforce private previews, least-privilege grants, safe views, zero password-hash oracles, and moderation flag target integrity', async () => {
  const mig001 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/001_initial_schema.sql'), 'utf8');
  const mig002 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/002_production_hardening.sql'), 'utf8');
  const mig003 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/003_security_audit_remediation.sql'), 'utf8');
  const applyMigSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/apply-migrations.ts'), 'utf8');

  // 1. None of the migrations enable public access on item-previews or leave broad storage.objects policies
  assert.doesNotMatch(mig001, /\('item-previews',\s*'item-previews',\s*TRUE/i);
  assert.doesNotMatch(mig002, /\('item-previews',\s*'item-previews',\s*TRUE/i);
  assert.doesNotMatch(mig003, /\('item-previews',\s*'item-previews',\s*TRUE/i);
  for (const sql of [mig001, mig002]) {
    assert.match(sql, /DROP POLICY IF EXISTS item_previews_public_read ON storage\.objects;/);
    assert.match(sql, /DROP POLICY IF EXISTS item_originals_public_read ON storage\.objects;/);
    assert.match(sql, /COALESCE\(qual,\s*''\)\s*~\*\s*'item-\(previews\|originals\)'/);
    assert.match(sql, /COALESCE\(qual,\s*''\)\s*!~\*\s*'\\mbucket_id\\M'/);
  }
  assert.match(mig003, /FORCE ROW LEVEL SECURITY/);
  assert.match(mig003, /REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;/);
  assert.match(mig003, /REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;/);
  assert.match(mig003, /CREATE TABLE IF NOT EXISTS public\.media_uploads/);
  assert.match(mig003, /CREATE TABLE IF NOT EXISTS public\.media_deletion_jobs/);

  // 2. Password-hash oracle & caller-comparison SECURITY DEFINER functions and unused write policies are removed
  for (const sql of [mig001, mig002]) {
    assert.doesNotMatch(sql, /CREATE OR REPLACE FUNCTION public\.profile_immutable_fields_unchanged/i);
    assert.doesNotMatch(sql, /CREATE OR REPLACE FUNCTION public\.owner_item_workflow_unchanged/i);
    assert.doesNotMatch(sql, /CREATE OR REPLACE FUNCTION public\.notification_content_unchanged/i);
    assert.doesNotMatch(sql, /CREATE POLICY profiles_self_update/i);
    assert.doesNotMatch(sql, /password_hash\s*=/i);
    assert.match(sql, /DROP POLICY IF EXISTS profiles_self_update ON public\.profiles;/);
    assert.match(sql, /DROP FUNCTION IF EXISTS public\.profile_immutable_fields_unchanged\(/);
  }

  // 3. Every remaining SECURITY DEFINER function pins pg_catalog, public, pg_temp and grants EXECUTE only to authenticated
  for (const sql of [mig001, mig002]) {
    const secDefMatches = sql.match(/SECURITY DEFINER[\s\S]{0,120}SET search_path = pg_catalog, public, pg_temp/g) || [];
    assert.equal(secDefMatches.length, 3);
    assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION[^;]+TO[^;]*\banon\b/i);
    assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION[^;]+TO[^;]*\bPUBLIC\b/i);
  }

  // 4. Migrations revoke direct writes, enforce security_barrier views, and never emit ?variant=original in items_public
  for (const sql of [mig001, mig002]) {
    assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;/);
    assert.match(sql, /CREATE OR REPLACE VIEW public\.profiles_public\s+WITH \(security_barrier = true\) AS/);
    assert.match(sql, /CREATE OR REPLACE VIEW public\.items_public\s+WITH \(security_barrier = true\) AS/);
    assert.doesNotMatch(sql, /\?variant=original/);
    assert.match(sql, /GRANT SELECT ON public\.items_public TO anon, authenticated;/);
    assert.match(sql, /GRANT SELECT ON public\.profiles_public TO authenticated;/);
  }
  assert.doesNotMatch(mig002, /WHERE to_regclass\('public\.profiles'\) IS NOT NULL/);

  // 5. Migration tracking consistency across 001, 002, 003, scripts/apply-migrations.ts, and REQUIRED_MIGRATION_VERSIONS
  assert.deepEqual(
    [...REQUIRED_MIGRATION_VERSIONS],
    ['001_initial_schema', '002_production_hardening', '003_security_audit_remediation']
  );
  assert.match(mig001, /INSERT INTO public\.schema_migrations \(version, name\)\s+VALUES \('001_initial_schema'/);
  assert.match(mig002, /INSERT INTO public\.schema_migrations \(version, name\)\s+VALUES \(\s*'002_production_hardening'/);
  assert.match(mig003, /INSERT INTO public\.schema_migrations \(version, name\)\s+VALUES \(\s*'003_security_audit_remediation'/);
  assert.match(applyMigSrc, /REVOKE ALL ON public\.schema_migrations FROM PUBLIC, anon, authenticated;/);
  assert.match(applyMigSrc, /INSERT INTO public\.schema_migrations \(version, name\) VALUES \(\$1, \$2\) ON CONFLICT \(version\) DO NOTHING/);

  // 6. 002 never skips required unique indexes on duplicate flags; it resolves duplicates safely & enforces unconditionally
  assert.doesNotMatch(mig002, /WHEN unique_violation/i);
  assert.doesNotMatch(mig002, /Skipped idx_moderation_flags/i);
  assert.match(mig002, /Auto-dismissed duplicate open listing flag during 002_production_hardening/);
  assert.match(mig002, /Cannot apply chk_moderation_flags_target_match/);

  // 7. SQLite chk_moderation_flags_target_match rejects mismatched target_type vs FK columns
  const { DatabaseSync } = await import('node:sqlite');
  const memDb = new DatabaseSync(':memory:');
  memDb.exec(`
    CREATE TABLE moderation_flags (
      id TEXT PRIMARY KEY,
      report_code TEXT NOT NULL UNIQUE,
      target_type TEXT NOT NULL CHECK (target_type IN ('listing', 'chat')),
      item_id TEXT,
      conversation_id TEXT,
      reported_by_user_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      notes TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CONSTRAINT chk_moderation_flags_target_match CHECK (
        (target_type = 'listing' AND item_id IS NOT NULL AND conversation_id IS NULL)
        OR
        (target_type = 'chat' AND conversation_id IS NOT NULL AND item_id IS NULL)
      )
    );
  `);

  assert.throws(() => {
    memDb
      .prepare(
        `INSERT INTO moderation_flags (id, report_code, target_type, item_id, conversation_id, reported_by_user_id, reason, notes, created_at, updated_at)
         VALUES ('1', 'R1', 'listing', NULL, 'c1', 'u1', 'Spam', 'Bad', '2026-01-01', '2026-01-01')`
      )
      .run();
  }, /CHECK constraint failed/);

  assert.doesNotThrow(() => {
    memDb
      .prepare(
        `INSERT INTO moderation_flags (id, report_code, target_type, item_id, conversation_id, reported_by_user_id, reason, notes, created_at, updated_at)
         VALUES ('2', 'R2', 'listing', 'i1', NULL, 'u1', 'Spam', 'Bad', '2026-01-01', '2026-01-01')`
      )
      .run();
  });
});

test('Media authorization matrix & upload ownership binding across all viewer roles, claims, threads, and moderator inspection', async () => {
  const prevEnv = { ...process.env };
  process.env = {
    ...prevEnv,
    NODE_ENV: 'development',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    ALLOW_SIMULATED_OTP: 'true',
  };
  resetEnvCache();

  const app = await getApiExpressApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const suffix = crypto.randomUUID().slice(0, 8);
  const password = 'PlmMatrixPassword!2026';
  const nowIso = new Date().toISOString();

  const createdUserIds: string[] = [];
  const createdItemIds: string[] = [];
  const createdStorageFiles: string[] = [];

  const insertDirectUser = async (opts: {
    prefix: string;
    role: 'student' | 'moderator';
    isVerified: boolean;
    isSuspended?: boolean;
  }) => {
    const id = crypto.randomUUID();
    const email = `${opts.prefix}.${suffix}@plm.edu.ph`;
    const nick = `${opts.prefix}_${suffix}`;
    await db
      .prepare(
        `INSERT INTO profiles (id, full_name, nickname, email, college, avatar_url, password_hash, role, is_verified, is_suspended, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'CISTM', '/assets/images/avatar-maki.jpg', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        `${opts.prefix} Tester`,
        nick,
        email,
        hashPassword(password),
        opts.role,
        opts.isVerified ? 1 : 0,
        opts.isSuspended ? 1 : 0,
        nowIso,
        nowIso
      );
    createdUserIds.push(id);
    const sess = await createSession(id, false);
    const client = makeClient(baseUrl);
    client.cookie = `plmahanap_session=${sess.rawToken}`;
    return { id, email, nick, client, token: sess.rawToken };
  };

  try {
    const poster = await insertDirectUser({ prefix: 'mtx_post', role: 'student', isVerified: true });
    const claimant = await insertDirectUser({ prefix: 'mtx_claim', role: 'student', isVerified: true });
    const otherVerified = await insertDirectUser({ prefix: 'mtx_other', role: 'student', isVerified: true });
    const unverified = await insertDirectUser({ prefix: 'mtx_unver', role: 'student', isVerified: false });
    const suspended = await insertDirectUser({ prefix: 'mtx_susp', role: 'student', isVerified: true, isSuspended: true });
    const moderator = await insertDirectUser({ prefix: 'mtx_mod', role: 'moderator', isVerified: true });
    const anon = makeClient(baseUrl);

    // 1. Suspended user is blocked from re-registering even if unverified or re-signing in
    const suspReReg = await makeClient(baseUrl).request('POST', '/api/auth/register', {
      fullName: 'Suspended Retry',
      nickname: `retry_${suffix}`,
      email: suspended.email,
      college: 'CISTM',
      password,
    });
    assert.equal(suspReReg.status, 403);
    const suspMe = await suspended.client.request('GET', '/api/auth/me');
    assert.equal(suspMe.status, 200);
    assert.equal(suspMe.json?.user, null);
    const suspLogin = await makeClient(baseUrl).request('POST', '/api/auth/login', {
      email: suspended.email,
      password,
    });
    assert.equal(suspLogin.status, 403);

    // 2. Upload ownership isolation before attachment
    const validPng = await createValidTestPngDataUrl();
    const upRes = await poster.client.request('POST', '/api/uploads', { dataUrl: validPng });
    assert.equal(upRes.status, 201, upRes.text);
    const fileUrl = String(upRes.json?.url || '');
    const previewUrl = String(upRes.json?.previewUrl || '');
    const fileKey = path.basename(fileUrl);
    const previewKey = path.basename(previewUrl);
    createdStorageFiles.push(`originals/${fileKey}`, `previews/${previewKey}`);

    // Unattached upload cannot be read by another verified student, unverified user, or anon
    assert.equal((await anon.request('GET', `/api/media/file/${fileKey}`)).status, 401);
    assert.equal((await anon.request('GET', `/api/media/preview/${previewKey}`)).status, 404);
    assert.equal((await unverified.client.request('GET', `/api/media/file/${fileKey}`)).status, 403);
    assert.equal((await otherVerified.client.request('GET', `/api/media/file/${fileKey}`)).status, 404);
    assert.equal((await otherVerified.client.request('GET', `/api/media/preview/${previewKey}`)).status, 404);
    // Poster (uploader) CAN inspect their own pending upload
    assert.equal((await poster.client.request('GET', `/api/media/file/${fileKey}`)).status, 200);
    assert.equal((await poster.client.request('GET', `/api/media/preview/${previewKey}`)).status, 200);

    // Another student CANNOT hijack poster's uploaded file onto an item, avatar, or claim
    const hijackItem = await otherVerified.client.request('POST', '/api/items', {
      type: 'found',
      title: 'Hijacked Photo Item',
      category: 'Electronics',
      building: 'GV',
      landmark: 'Desk',
      eventAt: nowIso,
      description: 'Attempting to attach someone else upload.',
      photoUrl: fileUrl,
    });
    assert.equal(hijackItem.status, 403);

    const hijackAvatar = await otherVerified.client.request('PATCH', '/api/profile', {
      avatarUrl: fileUrl,
    });
    assert.equal(hijackAvatar.status, 403);

    // 3. Create privacy-blurred 'IDs & Cards' item (server forces isPrivacyBlurred=true even if client passes false)
    const idCardCreate = await poster.client.request('POST', '/api/items', {
      type: 'found',
      title: `Lost PLM Student ID ${suffix}`,
      category: 'IDs & Cards',
      building: 'GL',
      landmark: 'Library Entrance',
      eventAt: nowIso,
      description: 'Found a PLM Student ID near turnstile.',
      custody: 'with_finder',
      securityQuestion: 'What is the full student number printed on the back?',
      idPrintedName: 'Juan Dela Cruz',
      photoUrl: fileUrl,
      isPrivacyBlurred: false,
    });
    assert.equal(idCardCreate.status, 201, idCardCreate.text);
    const idItem = idCardCreate.json?.item as { id: string; isPrivacyBlurred: boolean; photoUrl: string | null };
    assert.equal(idItem.isPrivacyBlurred, true);
    assert.equal(idItem.photoUrl, `/api/media/item/${idItem.id}?variant=original`);
    createdItemIds.push(idItem.id);

    // Reusing an already attached fileKey on a second item fails with 409
    const reuseRes = await poster.client.request('POST', '/api/items', {
      type: 'found',
      title: 'Duplicate Media Attachment',
      category: 'Accessories',
      building: 'GV',
      landmark: 'Gate',
      eventAt: nowIso,
      description: 'Trying to reuse already attached media key.',
      photoUrl: fileUrl,
    });
    assert.equal(reuseRes.status, 409);

    // 4. Role matrix on the privacy-blurred item
    for (const viewerClient of [anon, unverified.client, otherVerified.client, claimant.client]) {
      const detail = await viewerClient.request('GET', `/api/items/${idItem.id}`);
      assert.equal(detail.status, 200);
      const dto = detail.json?.item as { photoUrl: string | null; photoBlurredForViewer: boolean };
      assert.equal(dto.photoUrl, `/api/media/item/${idItem.id}?variant=preview`);
      assert.equal(dto.photoBlurredForViewer, true);

      const feed = await viewerClient.request('GET', '/api/items');
      const listed = ((feed.json?.items as Array<{ id: string; photoUrl: string | null }>) || []).find(
        (x) => x.id === idItem.id
      );
      assert.equal(listed?.photoUrl, `/api/media/item/${idItem.id}?variant=preview`);
    }

    // Verified non-owner students & unverified/anon/revoked-suspended cannot download original of blurred item
    assert.equal((await anon.request('GET', `/api/media/item/${idItem.id}?variant=original`)).status, 401);
    assert.equal((await unverified.client.request('GET', `/api/media/item/${idItem.id}?variant=original`)).status, 403);
    assert.equal((await suspended.client.request('GET', `/api/media/item/${idItem.id}?variant=original`)).status, 401);
    assert.equal((await otherVerified.client.request('GET', `/api/media/item/${idItem.id}?variant=original`)).status, 403);
    assert.equal((await otherVerified.client.request('GET', `/api/media/file/${fileKey}`)).status, 403);

    // Owner and Moderator CAN download original of blurred item with strict caching headers
    for (const privClient of [poster.client, moderator.client]) {
      const origRes = await privClient.request('GET', `/api/media/item/${idItem.id}?variant=original`);
      assert.equal(origRes.status, 200);
      assert.equal(origRes.headers.get('cache-control'), 'private, no-store');
      assert.equal(origRes.headers.get('x-content-type-options'), 'nosniff');

      const fileRes = await privClient.request('GET', `/api/media/file/${fileKey}`);
      assert.equal(fileRes.status, 200);
      assert.equal(fileRes.headers.get('cache-control'), 'private, no-store');
    }

    // 5. Claimant uploads proof photo and submits ownership claim on blurred ID item
    const claimUpRes = await claimant.client.request('POST', '/api/uploads', { dataUrl: validPng });
    assert.equal(claimUpRes.status, 201);
    const claimProofUrl = String(claimUpRes.json?.url || '');
    const claimProofKey = path.basename(claimProofUrl);
    createdStorageFiles.push(`originals/${claimProofKey}`, `previews/${path.basename(String(claimUpRes.json?.previewUrl || ''))}`);

    const claimCreate = await claimant.client.request('POST', `/api/items/${idItem.id}/claim`, {
      securityAnswer: '2023-12345',
      checklistMarksOwn: true,
      checklistVerifiedEmail: true,
      checklistTruthful: true,
      proofPhotoUrl: claimProofUrl,
    });
    assert.equal(claimCreate.status, 201, claimCreate.text);
    const threadId = String(claimCreate.json?.threadId || '');
    assert.ok(threadId);

    // /my-claims & /threads sanitize blurred itemPhotoUrl for claimant (preview) while showing original to poster
    const myClaimsRes = await claimant.client.request('GET', '/api/my-claims');
    assert.equal(myClaimsRes.status, 200);
    const myClaimDto = ((myClaimsRes.json?.ownershipClaims as Array<{ itemId: string; itemPhotoUrl: string | null }>) || []).find(
      (c) => c.itemId === idItem.id
    );
    assert.equal(myClaimDto?.itemPhotoUrl, `/api/media/item/${idItem.id}?variant=preview`);

    const claimantThreads = await claimant.client.request('GET', '/api/threads');
    assert.equal(claimantThreads.status, 200);
    const claimantThreadDto = ((claimantThreads.json?.threads as Array<{ id: string; itemPhotoUrl: string | null }>) || []).find(
      (t) => t.id === threadId
    );
    assert.equal(claimantThreadDto?.itemPhotoUrl, `/api/media/item/${idItem.id}?variant=preview`);

    const posterThreads = await poster.client.request('GET', '/api/threads');
    const posterThreadDto = ((posterThreads.json?.threads as Array<{ id: string; itemPhotoUrl: string | null }>) || []).find(
      (t) => t.id === threadId
    );
    assert.equal(posterThreadDto?.itemPhotoUrl, `/api/media/item/${idItem.id}?variant=original`);

    // 6. Moderator cannot inspect unflagged threads; once flagged, moderator inspection does not mark messages read
    assert.equal((await moderator.client.request('GET', `/api/threads/${threadId}/messages`)).status, 403);

    const sendMsg = await claimant.client.request('POST', `/api/threads/${threadId}/messages`, {
      body: 'Here is my proof photo for verification.',
    });
    assert.equal(sendMsg.status, 201);

    const unreadBefore = await db
      .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = ? AND sender_user_id = ? AND is_read = false')
      .get<{ cnt: number }>(threadId, claimant.id);
    assert.ok(Number(unreadBefore?.cnt ?? 0) >= 1);

    const flagChat = await claimant.client.request('POST', `/api/threads/${threadId}/flag`, {
      reason: 'Moderator verification requested',
      notes: 'Checking moderator read isolation.',
    });
    assert.equal(flagChat.status, 201);

    const modReadFlagged = await moderator.client.request('GET', `/api/threads/${threadId}/messages`);
    assert.equal(modReadFlagged.status, 200);

    const unreadAfterMod = await db
      .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = ? AND sender_user_id = ? AND is_read = false')
      .get<{ cnt: number }>(threadId, claimant.id);
    assert.equal(Number(unreadAfterMod?.cnt ?? 0), Number(unreadBefore?.cnt ?? 0));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const rel of createdStorageFiles) {
      const base = path.basename(rel);
      for (const candidate of [path.resolve(ORIGINALS_DIR, base), path.resolve(PREVIEWS_DIR, base)]) {
        if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      }
    }
    for (const itemId of createdItemIds) {
      await db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
    }
    for (const userId of createdUserIds) {
      await db.prepare('DELETE FROM profiles WHERE id = ?').run(userId);
    }
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE '%127.0.0.1%' OR key LIKE '%::1%'`).run();
    process.env = prevEnv;
    resetEnvCache();
  }
});

test('Delayed media deletion queue retries after transient failure and purges aged orphaned uploads', async () => {
  await getApiExpressApp();
  const suffix = crypto.randomUUID().slice(0, 8);
  const uploaderId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const staleIso = new Date(Date.now() - 25 * 3600_000).toISOString();
  let jobId: string | null = null;
  const uploadId = crypto.randomUUID();
  const fakeOrigPath = `originals/${crypto.randomUUID()}.png`;
  const fakePrevPath = `previews/${crypto.randomUUID()}.jpg`;
  const orphanFileKey = `${crypto.randomUUID()}.png`;
  const orphanOrigPath = `originals/${orphanFileKey}`;
  const orphanPrevPath = `previews/${path.basename(orphanFileKey, '.png')}.jpg`;

  await db
    .prepare(
      `INSERT INTO profiles (id, full_name, nickname, email, college, avatar_url, password_hash, role, is_verified, is_suspended, created_at, updated_at)
       VALUES (?, 'Queue Tester', ?, ?, 'CISTM', '/assets/images/avatar-maki.jpg', 'hash', 'student', 1, 0, ?, ?)`
    )
    .run(uploaderId, `q_${suffix}`, `q.${suffix}@plm.edu.ph`, nowIso, nowIso);

  await db
    .prepare(
      `INSERT INTO media_uploads (id, file_key, uploader_user_id, original_storage_path, preview_storage_path, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(uploadId, orphanFileKey, uploaderId, orphanOrigPath, orphanPrevPath, staleIso);

  try {
    jobId = await enqueueMediaDeletionJob({
      entityType: 'media_upload',
      entityId: uploadId,
      originalStoragePath: fakeOrigPath,
      previewStoragePath: fakePrevPath,
    });
    assert.ok(jobId);

    // First attempt fails -> status stays 'pending', attempt_count increments, error recorded
    let failCount = 0;
    const firstPass = await processPendingMediaDeletionJobs({
      limit: 10,
      async deleteMediaFn() {
        failCount += 1;
        throw new Error('Transient object storage 503');
      },
    });
    assert.equal(failCount, 1);
    assert.equal(firstPass.failed, 1);
    const failedRow = await db
      .prepare('SELECT status, attempts, last_error FROM media_deletion_jobs WHERE id = ?')
      .get<{ status: string; attempts: number; last_error: string }>(jobId);
    assert.equal(failedRow?.status, 'failed');
    assert.equal(Number(failedRow?.attempts), 1);
    assert.match(String(failedRow?.last_error), /Transient object storage 503/);

    // Reset next_retry_at so immediate retry runs and completes cleanly
    await db
      .prepare('UPDATE media_deletion_jobs SET next_retry_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 1000).toISOString(), jobId);

    let deletedPaths = 0;
    const secondPass = await processPendingMediaDeletionJobs({
      limit: 10,
      async deleteMediaFn() {
        deletedPaths += 1;
      },
    });
    assert.equal(deletedPaths, 1);
    assert.equal(secondPass.completed, 1);

    const completedRow = await db
      .prepare('SELECT status FROM media_deletion_jobs WHERE id = ?')
      .get<{ status: string }>(jobId);
    assert.equal(completedRow?.status, 'completed');

    // Run lifecycle maintenance -> purges stale >24h pending media_uploads row and queues/executes deletion
    const maint = await runLifecycleMaintenance(true);
    assert.equal(Boolean(maint.skippedLock), false);
    const purgedUpload = await db
      .prepare('SELECT status FROM media_uploads WHERE id = ?')
      .get<{ status: string }>(uploadId);
    assert.equal(purgedUpload?.status, 'purged');
  } finally {
    if (jobId) {
      await db.prepare('DELETE FROM media_deletion_jobs WHERE id = ? OR original_storage_path = ?').run(jobId, orphanOrigPath);
    } else {
      await db.prepare('DELETE FROM media_deletion_jobs WHERE original_storage_path = ?').run(orphanOrigPath);
    }
    await db.prepare('DELETE FROM media_uploads WHERE id = ?').run(uploadId);
    await db.prepare('DELETE FROM profiles WHERE id = ?').run(uploaderId);
  }
});

test('trust proxy ignores spoofed X-Forwarded-For on direct Node deployments and honors single edge proxy hop when enabled', async () => {
  await getApiExpressApp();
  const suffix = crypto.randomUUID().slice(0, 8);
  const directApp = await createConfiguredExpressApp({ trustProxy: false });
  const directServer = http.createServer(directApp);
  await new Promise<void>((resolve) => directServer.listen(0, '127.0.0.1', resolve));

  const proxyApp = await createConfiguredExpressApp({ trustProxy: 1 });
  const proxyServer = http.createServer(proxyApp);
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));

  const directAddr = directServer.address();
  const proxyAddr = proxyServer.address();
  assert.ok(directAddr && typeof directAddr === 'object');
  assert.ok(proxyAddr && typeof proxyAddr === 'object');

  try {
    // 1. trustProxy: false -> rotating spoofed X-Forwarded-For still hits the single 127.0.0.1 bucket
    const directClient = makeClient(`http://127.0.0.1:${directAddr.port}`);
    for (let i = 1; i <= 15; i += 1) {
      const r = await directClient.request(
        'POST',
        '/api/auth/request-reset',
        { email: `spoof.${suffix}.${i}@plm.edu.ph` },
        { 'x-forwarded-for': `203.0.113.${i}` }
      );
      assert.equal(r.status, 200);
    }
    const blockedDirect = await directClient.request(
      'POST',
      '/api/auth/request-reset',
      { email: `spoof.${suffix}.99@plm.edu.ph` },
      { 'x-forwarded-for': '203.0.113.200' }
    );
    assert.equal(blockedDirect.status, 429);

    // Clear 127.0.0.1 bucket before testing single trusted proxy hop
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE '%127.0.0.1%' OR key LIKE '%::1%'`).run();

    // 2. trustProxy: 1 -> distinct rightmost proxy-appended IPs are tracked independently while spoofed left values cannot evade the edge IP
    const proxyClient = makeClient(`http://127.0.0.1:${proxyAddr.port}`);
    for (let i = 1; i <= 15; i += 1) {
      const r = await proxyClient.request(
        'POST',
        '/api/auth/request-reset',
        { email: `edge.${suffix}.${i}@plm.edu.ph` },
        { 'x-forwarded-for': `198.51.100.${i}, 203.0.113.9` }
      );
      assert.equal(r.status, 200);
    }
    // Even if attacker changes leftmost spoofed header, edge IP 203.0.113.9 is blocked on 16th request
    const blockedEdge = await proxyClient.request(
      'POST',
      '/api/auth/request-reset',
      { email: `edge.${suffix}.99@plm.edu.ph` },
      { 'x-forwarded-for': '198.51.100.99, 203.0.113.9' }
    );
    assert.equal(blockedEdge.status, 429);

    // Different real edge IP still succeeds
    const differentEdge = await proxyClient.request(
      'POST',
      '/api/auth/request-reset',
      { email: `edge.${suffix}.100@plm.edu.ph` },
      { 'x-forwarded-for': '203.0.113.10' }
    );
    assert.equal(differentEdge.status, 200);
  } finally {
    await new Promise<void>((resolve) => directServer.close(() => resolve()));
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    await db
      .prepare(`DELETE FROM rate_limits WHERE key LIKE '%127.0.0.1%' OR key LIKE '%::1%' OR key LIKE '%203.0.113.%'`)
      .run();
  }
});



