import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { getApiExpressApp } from './app.ts';
import { db } from './db.ts';
import { resetEnvCache } from './env.ts';
import {
  backupFileName,
  decodeBackup,
  encodeBackup,
  parseBackupFileDate,
  type BackupSnapshot,
} from './backup.ts';
import {
  buildAlertEmail,
  flushPendingEmails,
  getLocalEmailLog,
  shouldEmailForPreferences,
} from './mailer.ts';
import { orderTablesForRestore } from '../scripts/restore-backup.ts';
import { MATCH_SCORE_THRESHOLD, rankMatches, scoreItemMatch, tokenizeForMatch } from '../src/shared/matching.ts';

// ── Pure units ───────────────────────────────────────────────────────────────

test('match scoring needs more than a shared category and ranks real matches first', () => {
  const lost = {
    title: 'Black Hydro Flask tumbler',
    description: 'Has a sticker of a cat and a dent at the bottom',
    building: 'GV',
    eventAt: '2026-12-10T09:00:00.000Z',
  };
  const strong = {
    title: 'Black tumbler with cat sticker',
    description: 'Found under a chair, dent at bottom',
    building: 'GV',
    eventAt: '2026-12-10T15:00:00.000Z',
  };
  const weak = {
    title: 'Pink water bottle',
    description: 'Plastic bottle with a straw',
    building: 'GL',
    eventAt: '2026-10-01T09:00:00.000Z',
  };
  assert.ok(scoreItemMatch(lost, strong).score >= MATCH_SCORE_THRESHOLD + 3);
  assert.ok(scoreItemMatch(lost, weak).score < MATCH_SCORE_THRESHOLD);
  const ranked = rankMatches(lost, [weak, strong]);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0]!.item, strong);
  assert.ok(tokenizeForMatch('The KEYS and keys!!').has('key'));
  assert.ok(!tokenizeForMatch('the and for 2026').size);
});

test('backup files round-trip and their names sort and parse back to dates', () => {
  const when = new Date('2026-12-13T02:00:05.123Z');
  const name = backupFileName(when);
  assert.equal(name, 'backup-2026-12-13T02-00-05-123Z.json.gz');
  assert.equal(parseBackupFileDate(name)?.toISOString(), when.toISOString());
  assert.equal(parseBackupFileDate('notes.txt'), null);

  const snap: BackupSnapshot = {
    format: 'plmahanap-backup',
    version: 1,
    createdAt: when.toISOString(),
    tables: { items: [{ id: 'a', title: 'Umbrella' }], profiles: [] },
  };
  assert.deepEqual(decodeBackup(encodeBackup(snap)), snap);
  assert.throws(() => decodeBackup(encodeBackup({ ...snap, format: 'x' as 'plmahanap-backup' })), /Not a PLMahanap backup/);
  assert.deepEqual(orderTablesForRestore(['messages', 'zzz_new', 'items', 'profiles']), [
    'profiles',
    'items',
    'messages',
    'zzz_new',
  ]);
});

test('email alerts respect contact preference, per-kind toggles and suspension, and escape HTML', () => {
  const base = { preferred_contact: 'PLM Email & In-App Alerts', notif_claim_updates: true, notif_smart_alerts: true, is_suspended: false };
  assert.equal(shouldEmailForPreferences('message', base), true);
  assert.equal(shouldEmailForPreferences('smart_match', base), true);
  assert.equal(shouldEmailForPreferences('message', { ...base, preferred_contact: 'In-App Alerts Only' }), false);
  assert.equal(shouldEmailForPreferences('claim_approved', { ...base, notif_claim_updates: false }), false);
  assert.equal(shouldEmailForPreferences('smart_match', { ...base, notif_smart_alerts: 0 }), false);
  assert.equal(shouldEmailForPreferences('message', { ...base, is_suspended: 1 }), false);
  assert.equal(shouldEmailForPreferences('unknown_kind', base), false);

  const email = buildAlertEmail({ to: 'a@plm.edu.ph', title: '<b>Hi</b>', body: 'x & y', linkPath: '/messages' });
  assert.match(email.html, /&lt;b&gt;Hi&lt;\/b&gt;/);
  assert.match(email.html, /x &amp; y/);
  assert.match(email.text, /\/messages/);
});

// ── End-to-end over HTTP (local SQLite) ──────────────────────────────────────

interface Client {
  cookie: string;
  request(method: string, p: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> | null; text: string }>;
}

function makeClient(baseUrl: string, ip: string): Client {
  const c: Client = {
    cookie: '',
    async request(method, p, body) {
      const headers: Record<string, string> = { 'x-forwarded-for': ip };
      if (c.cookie) headers.cookie = c.cookie;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const resp = await fetch(`${baseUrl}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const setCookie = resp.headers.get('set-cookie');
      if (setCookie?.startsWith('plmahanap_session=')) {
        const pair = setCookie.split(';')[0]!;
        c.cookie = pair.endsWith('=') ? '' : pair;
      }
      const text = await resp.text();
      let json: Record<string, unknown> | null = null;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = null;
      }
      return { status: resp.status, json, text };
    },
  };
  return c;
}

test('withdraw, moderator archive/restore, roles, paging, email alerts and account deletion', async () => {
  const prevEnv = { ...process.env };
  process.env = { ...prevEnv, NODE_ENV: 'development', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ALLOW_SIMULATED_OTP: 'true' };
  resetEnvCache();
  const app = await getApiExpressApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const suffix = crypto.randomUUID().slice(0, 8);
  const password = 'PlmFeatureTest!2026';
  const userIds: string[] = [];
  const emails: string[] = [];

  const register = async (name: string, idx: number) => {
    const email = `${name}.${suffix}@plm.edu.ph`;
    emails.push(email);
    const client = makeClient(baseUrl, `10.88.${idx}.${Math.floor(Math.random() * 200) + 1}`);
    const reg = await client.request('POST', '/api/auth/register', {
      fullName: `${name} Tester`,
      nickname: `${name.slice(0, 6)}_${suffix}`,
      email,
      college: 'CISTM',
      password,
    });
    assert.equal(reg.status, 201, reg.text);
    const ver = await client.request('POST', '/api/auth/verify-otp', { email, code: String(reg.json?.devOtp) });
    assert.equal(ver.status, 200, ver.text);
    const id = String((ver.json?.user as { id: string } | undefined)?.id);
    userIds.push(id);
    return { client, id, email };
  };

  try {
    const poster = await register('poster', 1);
    const claimant = await register('claimant', 2);
    const mod = await register('mod', 3);
    await db.prepare(`UPDATE profiles SET role = 'moderator' WHERE id = ?`).run(mod.id);

    const token = `zq${suffix}`;
    const post = async (title: string, building = 'GV') => {
      const r = await poster.client.request('POST', '/api/items', {
        type: 'found',
        title: `${title} ${token}`,
        category: 'Tumblers',
        building,
        landmark: 'Lobby',
        eventAt: new Date().toISOString(),
        description: `Test item ${token}`,
        custody: 'with_finder',
        securityQuestion: 'What sticker is on the bottom?',
      });
      assert.equal(r.status, 201, r.text);
      return r.json?.item as { id: string; ticketId: string };
    };
    const itemA = await post('Green Tumbler');
    const itemB = await post('Red Tumbler', 'GL');
    const itemC = await post('Blue Tumbler');

    // Paging + server-side filters
    const page1 = await poster.client.request('GET', `/api/items?q=${token}&limit=2&offset=0`);
    assert.equal(page1.status, 200);
    assert.equal((page1.json?.items as unknown[] | undefined)?.length, 2);
    assert.equal(page1.json?.matchCount, 3);
    assert.equal(page1.json?.hasMore, true);
    const page2 = await poster.client.request('GET', `/api/items?q=${token}&limit=2&offset=2`);
    assert.equal((page2.json?.items as unknown[] | undefined)?.length, 1);
    assert.equal(page2.json?.hasMore, false);
    const byBuilding = await poster.client.request('GET', `/api/items?q=${token}&building=GL`);
    assert.deepEqual((byBuilding.json?.items as Array<{ id: string }> | undefined)?.map((i) => i.id), [itemB.id]);
    const wildcard = await poster.client.request('GET', `/api/items?q=${encodeURIComponent('%_!')}`);
    assert.equal(wildcard.status, 200);
    assert.equal(wildcard.json?.matchCount, 0);

    // Claimant files a claim on A, then the poster withdraws A
    const claim = await claimant.client.request('POST', `/api/items/${itemA.id}/claim`, {
      securityAnswer: 'A frog sticker',
      checklistMarksOwn: true,
      checklistVerifiedEmail: true,
      checklistTruthful: true,
    });
    assert.equal(claim.status, 201, claim.text);

    const notOwner = await claimant.client.request('PATCH', `/api/items/${itemA.id}`, { action: 'withdraw' });
    assert.equal(notOwner.status, 403);
    const withdraw = await poster.client.request('PATCH', `/api/items/${itemA.id}`, { action: 'withdraw' });
    assert.equal(withdraw.status, 200, withdraw.text);
    const claimRow = await db
      .prepare('SELECT status FROM claims WHERE id = ?')
      .get<{ status: string }>(String(claim.json?.claimId));
    assert.equal(claimRow?.status, 'declined');
    const afterWithdraw = await poster.client.request('GET', `/api/items?q=${token}`);
    assert.equal(afterWithdraw.json?.matchCount, 2);
    const again = await poster.client.request('PATCH', `/api/items/${itemA.id}`, { action: 'withdraw' });
    assert.equal(again.status, 409);

    // Claimant got an in-app notification and (opted-in by default) an email
    const notif = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND kind = 'listing_withdrawn'`)
      .get<{ cnt: number }>(claimant.id);
    assert.equal(Number(notif?.cnt), 1);
    await flushPendingEmails();
    assert.ok(getLocalEmailLog().some((e) => e.to === claimant.email && /withdrawn/i.test(e.subject)));

    // Moderator archive / restore
    const studentArchive = await claimant.client.request('POST', `/api/admin/items/${itemB.id}/archive`, {});
    assert.equal(studentArchive.status, 403);
    const modArchive = await mod.client.request('POST', `/api/admin/items/${itemB.id}/archive`, { reason: 'Duplicate post' });
    assert.equal(modArchive.status, 200, modArchive.text);
    const posterNotif = await db
      .prepare(`SELECT body FROM notifications WHERE user_id = ? AND kind = 'listing_archived'`)
      .get<{ body: string }>(poster.id);
    assert.match(String(posterNotif?.body), /Duplicate post/);
    const restore = await mod.client.request('POST', `/api/admin/items/${itemB.id}/restore`);
    assert.equal(restore.status, 200, restore.text);
    assert.equal(restore.json?.status, 'unclaimed');
    const restoreTwice = await mod.client.request('POST', `/api/admin/items/${itemB.id}/restore`);
    assert.equal(restoreTwice.status, 409);

    // Role management
    const selfRole = await mod.client.request('POST', `/api/admin/users/${mod.id}/role`, { role: 'student' });
    assert.equal(selfRole.status, 400);
    const badRole = await mod.client.request('POST', `/api/admin/users/${claimant.id}/role`, { role: 'admin' });
    assert.equal(badRole.status, 400);
    const studentPromotes = await claimant.client.request('POST', `/api/admin/users/${poster.id}/role`, { role: 'moderator' });
    assert.equal(studentPromotes.status, 403);
    const promote = await mod.client.request('POST', `/api/admin/users/${claimant.id}/role`, { role: 'moderator' });
    assert.equal(promote.status, 200, promote.text);
    const roleRow = await db.prepare('SELECT role FROM profiles WHERE id = ?').get<{ role: string }>(claimant.id);
    assert.equal(roleRow?.role, 'moderator');
    const demote = await mod.client.request('POST', `/api/admin/users/${claimant.id}/role`, { role: 'student' });
    assert.equal(demote.status, 200);

    // Account deletion
    const noConfirm = await poster.client.request('POST', '/api/profile/delete', { password, confirmText: 'delete' });
    assert.equal(noConfirm.status, 400);
    const wrongPw = await poster.client.request('POST', '/api/profile/delete', { password: 'nope', confirmText: 'DELETE' });
    assert.equal(wrongPw.status, 403);
    const del = await poster.client.request('POST', '/api/profile/delete', { password, confirmText: 'DELETE' });
    assert.equal(del.status, 200, del.text);
    const gone = await db.prepare('SELECT COUNT(*) AS cnt FROM profiles WHERE id = ?').get<{ cnt: number }>(poster.id);
    assert.equal(Number(gone?.cnt), 0);
    const itemsGone = await db
      .prepare('SELECT COUNT(*) AS cnt FROM items WHERE id IN (?, ?, ?)')
      .get<{ cnt: number }>(itemA.id, itemB.id, itemC.id);
    assert.equal(Number(itemsGone?.cnt), 0);
    const me = await poster.client.request('GET', '/api/auth/me');
    assert.equal(me.json?.user, null);
    const relogin = await makeClient(baseUrl, '10.88.9.9').request('POST', '/api/auth/login', { email: poster.email, password });
    assert.notEqual(relogin.status, 200);

    // Health + site info
    const deep = await makeClient(baseUrl, '10.88.9.10').request('GET', '/api/health?deep=1');
    assert.equal(deep.status, 200);
    assert.equal(deep.json?.database, 'ok');
    const info = await makeClient(baseUrl, '10.88.9.11').request('GET', '/api/site-info');
    assert.equal(info.status, 200);
    assert.ok('privacyContactEmail' in (info.json ?? {}));
  } finally {
    await flushPendingEmails();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const id of userIds) await db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
    for (const email of emails) await db.prepare('DELETE FROM otp_codes WHERE email = ?').run(email);
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE '%10.88.%' OR key LIKE 'email:%'`).run();
    process.env = prevEnv;
    resetEnvCache();
  }
});

test('homepage feedback is validated, rate limited, stored, emailed and managed by moderators', async () => {
  const prevEnv = { ...process.env };
  process.env = {
    ...prevEnv,
    NODE_ENV: 'development',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    ALLOW_SIMULATED_OTP: 'true',
    ALERT_EMAIL: 'admin-feedback@example.com',
  };
  resetEnvCache();
  const app = await getApiExpressApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const suffix = crypto.randomUUID().slice(0, 8);
  const subjectTag = `fb-${suffix}`;
  const userIds: string[] = [];
  const emails: string[] = [];

  const register = async (name: string, ip: string) => {
    const email = `${name}.${suffix}@plm.edu.ph`;
    emails.push(email);
    const client = makeClient(baseUrl, ip);
    const reg = await client.request('POST', '/api/auth/register', {
      fullName: `${name} Tester`,
      nickname: `${name.slice(0, 6)}_${suffix}`,
      email,
      college: 'CISTM',
      password: 'PlmFeedbackTest!2026',
    });
    assert.equal(reg.status, 201, reg.text);
    const ver = await client.request('POST', '/api/auth/verify-otp', { email, code: String(reg.json?.devOtp) });
    assert.equal(ver.status, 200, ver.text);
    const id = String((ver.json?.user as { id: string } | undefined)?.id);
    userIds.push(id);
    return { client, id, email };
  };

  try {
    const visitor = makeClient(baseUrl, '10.89.1.1');
    const valid = { kind: 'bug', subject: `Map pin ${subjectTag}`, message: 'The map pin does not move on my phone.' };

    // Validation
    for (const [body, pattern] of [
      [{ ...valid, kind: 'spam' }, /feedback type/i],
      [{ ...valid, subject: 'ab' }, /subject/i],
      [{ ...valid, message: 'short' }, /message/i],
      [{ ...valid, email: 'not-an-email' }, /email/i],
      [{ ...valid, name: 'x'.repeat(81) }, /name/i],
    ] as const) {
      const r = await visitor.request('POST', '/api/feedback', body);
      assert.equal(r.status, 400, r.text);
      assert.match(String(r.json?.error), pattern);
    }

    // Honeypot: fake success, nothing stored
    const trap = await visitor.request('POST', '/api/feedback', { ...valid, subject: `Bot ${subjectTag}`, website: 'http://spam' });
    assert.equal(trap.status, 201);

    // Anonymous submission with a reply address
    const anon = await visitor.request('POST', '/api/feedback', {
      ...valid,
      name: '  Juan  Dela Cruz ',
      email: 'Juan@Example.com',
      pagePath: '/?utm=1',
    });
    assert.equal(anon.status, 201, anon.text);
    await flushPendingEmails();
    const sent = getLocalEmailLog().find((e) => e.subject.includes(subjectTag));
    assert.ok(sent, 'feedback email queued for the admin');
    assert.equal(sent.to, 'admin-feedback@example.com');
    assert.equal(sent.replyTo, 'juan@example.com');
    assert.match(sent.text, /Juan Dela Cruz/);

    // Signed-in submission is linked to the account
    const student = await register('fbstud', '10.89.2.1');
    const linked = await student.client.request('POST', '/api/feedback', {
      kind: 'feature',
      subject: `Dark mode ${subjectTag}`,
      message: 'Please add a dark mode for night classes.',
    });
    assert.equal(linked.status, 201, linked.text);

    const stored = await db
      .prepare('SELECT user_id, name, email, kind, page_url, status FROM feedback WHERE subject LIKE ? ORDER BY created_at')
      .all<Record<string, unknown>>(`%${subjectTag}%`);
    assert.equal(stored.length, 2, 'honeypot submission must not be stored');
    assert.equal(stored[0]?.user_id ?? null, null);
    assert.equal(stored[0]?.name, 'Juan Dela Cruz');
    assert.equal(stored[0]?.email, 'juan@example.com');
    assert.equal(stored[0]?.page_url, '/');
    assert.equal(stored[1]?.user_id, student.id);
    assert.equal(stored[1]?.status, 'new');

    // Per-IP rate limit: 5 an hour. Rejected and honeypot submissions do not count; the signed-in
    // submission may share this IP when the test server does not trust X-Forwarded-For.
    let accepted = 2;
    let limitedStatus = 0;
    for (let i = 0; i < 5 && !limitedStatus; i++) {
      const r = await visitor.request('POST', '/api/feedback', { ...valid, subject: `Extra ${i} ${subjectTag}` });
      if (r.status === 429) limitedStatus = 429;
      else {
        assert.equal(r.status, 201, r.text);
        accepted++;
      }
    }
    assert.equal(limitedStatus, 429);
    assert.ok(accepted >= 5 && accepted <= 6, `accepted ${accepted}`);

    // Moderator access only
    const listByStudent = await student.client.request('GET', '/api/admin/feedback');
    assert.equal(listByStudent.status, 403);
    const listByVisitor = await makeClient(baseUrl, '10.89.3.1').request('GET', '/api/admin/feedback');
    assert.equal(listByVisitor.status, 401);

    const mod = await register('fbmod', '10.89.4.1');
    await db.prepare(`UPDATE profiles SET role = 'moderator' WHERE id = ?`).run(mod.id);
    const list = await mod.client.request('GET', '/api/admin/feedback?status=new');
    assert.equal(list.status, 200, list.text);
    const entries = ((list.json?.feedback ?? []) as Array<Record<string, unknown>>).filter((f) => String(f.subject).includes(subjectTag));
    assert.equal(entries.length, accepted);
    const linkedEntry = entries.find((f) => String(f.subject).startsWith('Dark mode'));
    assert.equal(linkedEntry?.userEmail, student.email);
    assert.ok(Number((list.json?.counts as Record<string, number> | undefined)?.new) >= accepted);

    const badStatus = await mod.client.request('POST', `/api/admin/feedback/${String(linkedEntry?.id)}/status`, { status: 'done' });
    assert.equal(badStatus.status, 400);
    const resolve = await mod.client.request('POST', `/api/admin/feedback/${String(linkedEntry?.id)}/status`, { status: 'resolved' });
    assert.equal(resolve.status, 200, resolve.text);
    const resolvedList = await mod.client.request('GET', '/api/admin/feedback?status=resolved');
    assert.ok(((resolvedList.json?.feedback ?? []) as Array<{ id: string }>).some((f) => f.id === linkedEntry?.id));

    const studentDelete = await student.client.request('DELETE', `/api/admin/feedback/${String(linkedEntry?.id)}`);
    assert.equal(studentDelete.status, 403);
    const del = await mod.client.request('DELETE', `/api/admin/feedback/${String(linkedEntry?.id)}`);
    assert.equal(del.status, 200, del.text);
    const missing = await mod.client.request('DELETE', `/api/admin/feedback/${String(linkedEntry?.id)}`);
    assert.equal(missing.status, 404);
  } finally {
    await flushPendingEmails();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.prepare('DELETE FROM feedback WHERE subject LIKE ?').run(`%${subjectTag}%`);
    for (const id of userIds) await db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
    for (const email of emails) await db.prepare('DELETE FROM otp_codes WHERE email = ?').run(email);
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE '%10.89.%' OR key LIKE 'email:%' OR key LIKE 'feedback:%'`).run();
    process.env = prevEnv;
    resetEnvCache();
  }
});
