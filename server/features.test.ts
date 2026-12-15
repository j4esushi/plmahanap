import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { getApiExpressApp } from './app.ts';
import { db } from './db.ts';
import { resetEnvCache } from './env.ts';
import sharp from 'sharp';
import { deleteStoredMediaObject } from './storage.ts';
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

    // Flagged chat: the queue shows a short preview; the full conversation loads on demand.
    const threadId = String(claim.json?.threadId);
    const longMsg = `Send me your password first or no item. ${'x'.repeat(300)}`;
    for (const body of ['Hi, I think the tumbler is mine.', longMsg]) {
      const sentMsg = await poster.client.request('POST', `/api/threads/${threadId}/messages`, { body });
      assert.equal(sentMsg.status, 201, sentMsg.text);
    }
    const flagChat = await claimant.client.request('POST', `/api/threads/${threadId}/flag`, {
      reason: 'Harassment / Scam',
      notes: 'Asked for my password.',
    });
    assert.equal(flagChat.status, 201, flagChat.text);
    const overview = await mod.client.request('GET', '/api/admin/overview');
    assert.equal(overview.status, 200, overview.text);
    const chatReport = ((overview.json?.moderationReports ?? []) as Array<Record<string, unknown>>).find(
      (r) => r.threadId === threadId
    );
    assert.ok(chatReport, 'flagged chat listed');
    assert.equal(chatReport.transcript, undefined, 'no full transcript in the queue');
    assert.equal(chatReport.reason, 'Harassment / Scam');
    assert.equal(chatReport.reportedUserId, poster.id);
    assert.match(String(chatReport.reportedUserHandle), /^@/);
    assert.equal(chatReport.messageCount, 3, 'the claim opens the chat with one message');
    const preview = chatReport.preview as { senderHandle: string; body: string };
    assert.ok(preview.body.startsWith('Send me your password'), preview.body);
    assert.ok(preview.body.length <= 140, 'preview is shortened');
    const convoByStudent = await claimant.client.request('GET', `/api/admin/reports/${String(chatReport.id)}/conversation`);
    assert.equal(convoByStudent.status, 403);
    const convo = await mod.client.request('GET', `/api/admin/reports/${String(chatReport.id)}/conversation`);
    assert.equal(convo.status, 200, convo.text);
    const convoMsgs = convo.json?.messages as Array<{ body: string; isReporter: boolean }>;
    assert.equal(convoMsgs.length, 3);
    assert.equal(convoMsgs[0]?.isReporter, true);
    assert.equal(convoMsgs[2]?.body, longMsg, 'full message text in the details view');
    assert.equal(convoMsgs[2]?.isReporter, false);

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

    // Resolved (returned/closed) items leave listings, search and nearby suggestions but stay in the database.
    const nearbyBefore = await poster.client.request('GET', `/api/items/${itemB.id}`);
    assert.ok(((nearbyBefore.json ?? {}).similarItems as Array<{ id: string }>).some((i) => i.id === itemC.id));
    await db.prepare(`UPDATE items SET status = 'returned' WHERE id = ?`).run(itemC.id);
    const nearbyAfter = await poster.client.request('GET', `/api/items/${itemB.id}`);
    assert.ok(!((nearbyAfter.json ?? {}).similarItems as Array<{ id: string }>).some((i) => i.id === itemC.id));
    for (const query of [`q=${token}`, `q=${token}&status=all`, `q=${token}&status=active`]) {
      const listed = await poster.client.request('GET', `/api/items?${query}`);
      assert.ok(!((listed.json ?? {}).items as Array<{ id: string }>).some((i) => i.id === itemC.id), query);
    }
    const history = await poster.client.request('GET', `/api/items?q=${token}&status=returned`);
    assert.ok(((history.json ?? {}).items as Array<{ id: string }>).some((i) => i.id === itemC.id), 'kept in Returned history');
    const stillStored = await poster.client.request('GET', `/api/items/${itemC.id}`);
    assert.equal(stillStored.status, 200);
    await db.prepare(`UPDATE items SET status = 'unclaimed' WHERE id = ?`).run(itemC.id);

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
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE '%10.88.%' OR key LIKE 'auth:register:%' OR key LIKE 'email:%'`).run();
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
  const deletedPhotos: Array<{ o: string; p: string | null }> = [];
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
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#c81e1e' } }).png().toBuffer();
    const photo = `data:image/png;base64,${png.toString('base64')}`;
    const valid = { kind: 'bug', subject: `Map pin ${subjectTag}`, message: 'The map pin does not move on my phone.', photo };

    // Validation
    for (const [body, pattern] of [
      [{ ...valid, kind: 'spam' }, /feedback type/i],
      [{ ...valid, subject: 'ab' }, /subject/i],
      [{ ...valid, message: 'short' }, /message/i],
      [{ ...valid, email: 'not-an-email' }, /email/i],
      [{ ...valid, name: 'x'.repeat(81) }, /name/i],
      // A bug report needs a real image.
      [{ ...valid, photo: undefined }, /screenshot or photo/i],
      [{ ...valid, photo: '' }, /screenshot or photo/i],
      [{ ...valid, photo: 'data:text/plain;base64,aGVsbG8=' }, /PNG, JPG, or WebP/i],
      [{ ...valid, photo: `data:image/jpeg;base64,${png.toString('base64')}` }, /do not match/i],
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
      photo, // ignored: only bug reports carry a photo
    });
    assert.equal(linked.status, 201, linked.text);

    const stored = await db
      .prepare('SELECT user_id, name, email, kind, page_url, status, photo_storage_path, preview_storage_path FROM feedback WHERE subject LIKE ? ORDER BY created_at')
      .all<Record<string, unknown>>(`%${subjectTag}%`);
    assert.equal(stored.length, 2, 'honeypot submission must not be stored');
    assert.equal(stored[0]?.user_id ?? null, null);
    assert.equal(stored[0]?.name, 'Juan Dela Cruz');
    assert.equal(stored[0]?.email, 'juan@example.com');
    assert.equal(stored[0]?.page_url, '/');
    assert.equal(stored[1]?.user_id, student.id);
    assert.equal(stored[1]?.status, 'new');
    // The bug report's photo is saved in private storage and tied to the report.
    assert.match(String(stored[0]?.photo_storage_path), /^originals\/[0-9a-f-]{36}\.png$/);
    assert.match(String(stored[0]?.preview_storage_path), /^previews\/[0-9a-f-]{36}\.jpg$/);
    assert.equal(stored[1]?.photo_storage_path ?? null, null);
    assert.match(sent.text, /Photo: attached/);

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
    // Name and email were left blank: the account's nickname and login email are not revealed.
    assert.equal(linkedEntry?.name, null);
    assert.equal(linkedEntry?.email, null);
    assert.equal(linkedEntry?.userEmail, undefined);
    assert.equal(linkedEntry?.userNickname, undefined);
    assert.ok(!JSON.stringify(list.json).includes(student.email), 'account email never sent to the console');
    assert.ok(Number((list.json?.counts as Record<string, number> | undefined)?.new) >= accepted);

    const badStatus = await mod.client.request('POST', `/api/admin/feedback/${String(linkedEntry?.id)}/status`, { status: 'done' });
    assert.equal(badStatus.status, 400);
    // Feedback that is not a bug report has no resolution, only "reviewed".
    const resolveFeature = await mod.client.request('POST', `/api/admin/feedback/${String(linkedEntry?.id)}/status`, { status: 'resolved' });
    assert.equal(resolveFeature.status, 400);
    assert.match(String(resolveFeature.json?.error), /Only bug reports/);
    const reviewFeature = await mod.client.request('POST', `/api/admin/feedback/${String(linkedEntry?.id)}/status`, { status: 'reviewed' });
    assert.equal(reviewFeature.status, 200, reviewFeature.text);
    assert.equal(linkedEntry?.photoUrl, null);

    const bugEntry = entries.find((f) => String(f.subject).startsWith('Map pin'));
    assert.equal(bugEntry?.photoUrl, `/api/admin/feedback/${String(bugEntry?.id)}/photo`);
    const photoByMod = await mod.client.request('GET', String(bugEntry?.photoUrl));
    assert.equal(photoByMod.status, 200);
    assert.ok(photoByMod.text.length > 0);
    assert.equal((await student.client.request('GET', String(bugEntry?.photoUrl))).status, 403);
    assert.equal((await makeClient(baseUrl, '10.89.3.2').request('GET', String(bugEntry?.photoUrl))).status, 401);
    assert.equal((await mod.client.request('GET', `/api/admin/feedback/${String(linkedEntry?.id)}/photo`)).status, 404);

    const resolve = await mod.client.request('POST', `/api/admin/feedback/${String(bugEntry?.id)}/status`, { status: 'resolved' });
    assert.equal(resolve.status, 200, resolve.text);
    const resolvedList = await mod.client.request('GET', '/api/admin/feedback?status=resolved');
    assert.ok(((resolvedList.json?.feedback ?? []) as Array<{ id: string }>).some((f) => f.id === bugEntry?.id));

    // Deleting a bug report queues its photo for removal from storage.
    const bugPaths = await db
      .prepare('SELECT photo_storage_path, preview_storage_path FROM feedback WHERE id = ?')
      .get<{ photo_storage_path: string; preview_storage_path: string | null }>(String(bugEntry?.id));
    if (bugPaths) deletedPhotos.push({ o: bugPaths.photo_storage_path, p: bugPaths.preview_storage_path });
    const delBug = await mod.client.request('DELETE', `/api/admin/feedback/${String(bugEntry?.id)}`);
    assert.equal(delBug.status, 200, delBug.text);
    const job = await db
      .prepare('SELECT id FROM media_deletion_jobs WHERE original_storage_path = ?')
      .get<{ id: string }>(String(bugPaths?.photo_storage_path));
    assert.ok(job, 'photo deletion job queued');

    const studentDelete = await student.client.request('DELETE', `/api/admin/feedback/${String(linkedEntry?.id)}`);
    assert.equal(studentDelete.status, 403);
    const del = await mod.client.request('DELETE', `/api/admin/feedback/${String(linkedEntry?.id)}`);
    assert.equal(del.status, 200, del.text);
    const missing = await mod.client.request('DELETE', `/api/admin/feedback/${String(linkedEntry?.id)}`);
    assert.equal(missing.status, 404);
  } finally {
    await flushPendingEmails();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const remaining = await db
      .prepare('SELECT photo_storage_path AS o, preview_storage_path AS p FROM feedback WHERE subject LIKE ? AND photo_storage_path IS NOT NULL')
      .all<{ o: string; p: string | null }>(`%${subjectTag}%`);
    for (const f of [...remaining, ...deletedPhotos]) {
      await deleteStoredMediaObject({ originalStoragePath: f.o, previewStoragePath: f.p }).catch(() => {});
      await db.prepare('DELETE FROM media_deletion_jobs WHERE original_storage_path = ?').run(f.o);
    }
    await db.prepare('DELETE FROM feedback WHERE subject LIKE ?').run(`%${subjectTag}%`);
    for (const id of userIds) await db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
    for (const email of emails) await db.prepare('DELETE FROM otp_codes WHERE email = ?').run(email);
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE '%10.89.%' OR key LIKE 'auth:register:%' OR key LIKE 'email:%' OR key LIKE 'feedback:%'`).run();
    process.env = prevEnv;
    resetEnvCache();
  }
});

test('open registration, Other category, validated locations and the lost-item match workflow', async () => {
  const sharp = (await import('sharp')).default;
  const prevEnv = { ...process.env };
  process.env = { ...prevEnv, NODE_ENV: 'development', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ALLOW_SIMULATED_OTP: 'true' };
  resetEnvCache();
  const app = await getApiExpressApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Without TRUST_PROXY every test request comes from 127.0.0.1, so start from a clean sign-up limit.
  await db.prepare(`DELETE FROM rate_limits WHERE key LIKE 'auth:register:%'`).run();
  const suffix = crypto.randomUUID().slice(0, 8);
  const password = 'PlmFeatureTest!2026';
  const userIds: string[] = [];
  const emails: string[] = [];
  let ipSeq = 1;

  const register = async (email: string, nick: string) => {
    emails.push(email.toLowerCase());
    const client = makeClient(baseUrl, `10.87.${ipSeq++}.${Math.floor(Math.random() * 200) + 1}`);
    const reg = await client.request('POST', '/api/auth/register', {
      fullName: `${nick} Tester`,
      nickname: `${nick}_${suffix}`.slice(0, 20),
      email,
      college: 'CISTM',
      password,
    });
    assert.equal(reg.status, 201, reg.text);
    const ver = await client.request('POST', '/api/auth/verify-otp', {
      email: email.toLowerCase(),
      code: String(reg.json?.devOtp),
    });
    assert.equal(ver.status, 200, ver.text);
    const id = String((ver.json?.user as { id: string } | undefined)?.id);
    userIds.push(id);
    return { client, id };
  };

  try {
    // Any provider is accepted (Gmail, Outlook/Hotmail, Yahoo, PLM), and emails are stored lowercase.
    const owner = await register(`Owner.${suffix}@Gmail.com`, 'owner');
    const finder = await register(`finder.${suffix}@outlook.com`, 'finder');
    const other = await register(`other.${suffix}@yahoo.com`, 'other');
    const stored = await db.prepare('SELECT email FROM profiles WHERE id = ?').get<{ email: string }>(owner.id);
    assert.equal(stored?.email, `owner.${suffix}@gmail.com`);

    // Duplicate emails are rejected regardless of letter case.
    const dupClient = makeClient(baseUrl, `10.87.${ipSeq++}.7`);
    const dup = await dupClient.request('POST', '/api/auth/register', {
      fullName: 'Dup Tester',
      nickname: `dup_${suffix}`,
      email: `OWNER.${suffix}@GMAIL.COM`,
      college: 'CISTM',
      password,
    });
    assert.equal(dup.status, 409, dup.text);

    // Malformed addresses and weak passwords are rejected by the server, not just the form.
    const bad = await dupClient.request('POST', '/api/auth/register', {
      fullName: 'Bad Tester',
      nickname: `bad_${suffix}`,
      email: 'not-an-email@',
      college: 'CISTM',
      password,
    });
    assert.equal(bad.status, 400, bad.text);
    for (const weak of ['alllowercase1!', 'NoNumbers!!', 'NoSymbols123', 'Sh0rt!']) {
      const r = await dupClient.request('POST', '/api/auth/register', {
        fullName: 'Weak Tester',
        nickname: `weak_${suffix}`,
        email: `weak.${suffix}@gmail.com`,
        college: 'CISTM',
        password: weak,
      });
      assert.equal(r.status, 400, `${weak}: ${r.text}`);
    }
    emails.push(`weak.${suffix}@gmail.com`);

    // Two sign-ups for the same address at the same moment never create two accounts. A second sign-up for a
    // still-unverified address updates that pending registration (that is how "edit details" works), and an
    // INSERT that loses the race hits the lower(email) unique index and gets 409.
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE 'auth:register:%'`).run();
    const raceEmail = `race.${suffix}@hotmail.com`;
    emails.push(raceEmail);
    const raceResults = await Promise.all(
      [raceEmail, raceEmail.toUpperCase()].map((email, i) =>
        makeClient(baseUrl, `10.87.200.${i + 1}`).request('POST', '/api/auth/register', {
          fullName: 'Race Tester',
          nickname: `race${i}_${suffix}`,
          email,
          college: 'CISTM',
          password,
        })
      )
    );
    assert.ok(
      raceResults.every((r) => r.status === 201 || r.status === 409),
      raceResults.map((r) => r.text).join(' | ')
    );
    assert.ok(raceResults.some((r) => r.status === 201));
    const raceRows = await db
      .prepare('SELECT id FROM profiles WHERE lower(email) = ?')
      .all<{ id: string }>(raceEmail);
    assert.equal(raceRows.length, 1);
    userIds.push(String(raceRows[0]!.id));
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE 'auth:register:%'`).run();

    const baseLost = {
      type: 'lost',
      title: `Steel Bottle ${suffix}`,
      eventAt: new Date(Date.now() - 3600_000).toISOString(),
      description: 'Silver steel bottle with a dent near the cap.',
      distinguishingDetails: 'Initials scratched under the cap.',
    };

    // "Other" requires a specific category, and it is stored and shown.
    const missingOther = await owner.client.request('POST', '/api/items', { ...baseLost, category: 'Other', building: 'UAC' });
    assert.equal(missingOther.status, 400, missingOther.text);

    // Locations must come from the list; floors must exist for that place.
    const unknownPlace = await owner.client.request('POST', '/api/items', {
      ...baseLost,
      category: 'Other',
      categoryOther: 'Water Bottle',
      building: '2nd Floor UAC',
    });
    assert.equal(unknownPlace.status, 400, unknownPlace.text);
    const badFloor = await owner.client.request('POST', '/api/items', {
      ...baseLost,
      category: 'Other',
      categoryOther: 'Water Bottle',
      building: 'UAC',
      floor: '2nd Floor',
    });
    assert.equal(badFloor.status, 400, badFloor.text);

    // A pin outside the chosen building snaps to that building's own pin (UAC, not the field).
    const created = await owner.client.request('POST', '/api/items', {
      ...baseLost,
      category: 'Other',
      categoryOther: '  Water   Bottle ',
      building: 'UAC',
      pinX: 56,
      pinY: 51,
    });
    assert.equal(created.status, 201, created.text);
    const lost = created.json?.item as {
      id: string;
      ticketId: string;
      categoryOther: string;
      categoryLabel: string;
      floor: string | null;
      pinX: number;
      pinY: number;
    };
    assert.equal(lost.categoryOther, 'Water Bottle');
    assert.equal(lost.categoryLabel, 'Water Bottle');

    // Item names are limited to 50 characters on create and when changed on edit.
    const tooLongTitle = await owner.client.request('POST', '/api/items', {
      ...baseLost,
      title: 'x'.repeat(51),
      category: 'Tumblers',
      building: 'UAC',
    });
    assert.equal(tooLongTitle.status, 400, tooLongTitle.text);
    assert.match(String(tooLongTitle.json?.error), /50 characters/);
    const longEdit = await owner.client.request('PATCH', `/api/items/${lost.id}`, { title: 'y'.repeat(51) });
    assert.equal(longEdit.status, 400, longEdit.text);
    // A title saved before the limit existed can be kept unchanged while other fields are edited.
    const legacyTitle = `Legacy title from before the limit ${suffix} ${'z'.repeat(20)}`;
    assert.ok(legacyTitle.length > 50);
    await db.prepare('UPDATE items SET title = ? WHERE id = ?').run(legacyTitle, lost.id);
    const keepLegacy = await owner.client.request('PATCH', `/api/items/${lost.id}`, {
      title: legacyTitle,
      description: 'Silver steel bottle with a dent near the cap and a strap.',
    });
    assert.equal(keepLegacy.status, 200, keepLegacy.text);
    assert.equal(((keepLegacy.json ?? {}).item as { title: string }).title, legacyTitle);
    const fitted = await owner.client.request('PATCH', `/api/items/${lost.id}`, { title: `Steel Bottle ${suffix}` });
    assert.equal(fitted.status, 200, fitted.text);
    assert.equal(lost.floor, null);
    assert.deepEqual([lost.pinX, lost.pinY], [33, 77]);

    // A spot that is not a listed building: no building pin needed, but a typed landmark is.
    const spotNoLandmark = await owner.client.request('POST', '/api/items', {
      ...baseLost, category: 'Tumblers', building: 'OTHER_SPOT', pinX: 34, pinY: 45,
    });
    assert.equal(spotNoLandmark.status, 400, spotNoLandmark.text);
    const spotClicked = await owner.client.request('POST', '/api/items', {
      ...baseLost, category: 'Tumblers', building: 'OTHER_SPOT', landmark: 'Parking area near the gazebo', pinX: 34, pinY: 45,
    });
    assert.equal(spotClicked.status, 201, spotClicked.text);
    const clicked = spotClicked.json?.item as { building: string; landmark: string; pinX: number; pinY: number; floor: string | null };
    assert.deepEqual([clicked.building, clicked.landmark, clicked.pinX, clicked.pinY, clicked.floor], ['OTHER_SPOT', 'Parking area near the gazebo', 34, 45, null]);
    // No map click (or a click inside a listed building): no exact pin is stored, nothing is guessed.
    const spotTyped = await owner.client.request('POST', '/api/items', {
      ...baseLost, category: 'Tumblers', building: 'OTHER_SPOT', landmark: 'Muralla gate', pinX: 33, pinY: 77,
    });
    assert.equal(spotTyped.status, 201, spotTyped.text);
    const typed = spotTyped.json?.item as { pinX: number; pinY: number };
    assert.deepEqual([typed.pinX, typed.pinY], [50, 50]);
    const clearLandmark = await owner.client.request('PATCH', `/api/items/${((spotTyped.json?.item ?? {}) as { id?: string }).id}`, { landmark: 'x' });
    assert.equal(clearLandmark.status, 400, clearLandmark.text);

    // Choosing a non-Other category clears the custom text.
    const switched = await owner.client.request('PATCH', `/api/items/${lost.id}`, { category: 'Tumblers', categoryOther: 'ignored' });
    assert.equal(switched.status, 200, switched.text);
    assert.equal(((switched.json?.item ?? {}) as { categoryOther?: string | null }).categoryOther ?? null, null);
    const switchedBack = await owner.client.request('PATCH', `/api/items/${lost.id}`, { category: 'Other', categoryOther: 'Water Bottle' });
    assert.equal(switchedBack.status, 200, switchedBack.text);
    const search = await other.client.request('GET', `/api/items?q=${encodeURIComponent('water bottle')}&type=lost`);
    assert.ok(((search.json?.items ?? []) as Array<{ id: string }>).some((i) => i.id === lost.id), 'custom category is searchable');

    // The reporter cannot say "I Found This" on their own lost item.
    const ownMatch = await owner.client.request('POST', `/api/items/${lost.id}/found-match`, {});
    assert.equal(ownMatch.status, 403, ownMatch.text);

    // A finder reports it with their own photo.
    const png = await sharp({ create: { width: 24, height: 24, channels: 3, background: { r: 200, g: 40, b: 40 } } })
      .png()
      .toBuffer();
    const up = await finder.client.request('POST', '/api/uploads', { dataUrl: `data:image/png;base64,${png.toString('base64')}` });
    // Against a Postgres test database the Supabase Storage fixture is unreachable, so uploads fail there;
    // fall back to a bundled public asset, which the API also accepts as a photo reference.
    const usingStorage = up.status === 201;
    if (!usingStorage) assert.ok(process.env.SUPABASE_DATABASE_URL, up.text);
    const proofUrl = usingStorage ? String(up.json?.url) : '/assets/images/hydro-flask.jpg';
    const match = await finder.client.request('POST', `/api/items/${lost.id}/found-match`, {
      proofPhotoUrl: proofUrl,
      custody: 'with_finder',
      note: 'Found it at the UAC benches.',
    });
    assert.equal(match.status, 201, match.text);
    const claimId = String(match.json?.claimId);

    // The finder (claimant) and outsiders cannot decide; the owner approves.
    const finderSelf = await finder.client.request('POST', `/api/claims/${claimId}/decision`, { decision: 'approve' });
    assert.equal(finderSelf.status, 403, finderSelf.text);
    const outsider = await other.client.request('POST', `/api/claims/${claimId}/decision`, { decision: 'approve' });
    assert.equal(outsider.status, 403, outsider.text);

    // The owner's thread shows the report photo and the finder's photo as separate fields.
    const threads = await owner.client.request('GET', '/api/threads');
    const thread = ((threads.json?.threads ?? []) as Array<{
      claimId: string;
      itemPhotoUrl: string | null;
      proofPhotoUrl: string | null;
      canApproveClaim: boolean;
      itemCategoryLabel: string;
    }>).find((t) => t.claimId === claimId);
    assert.ok(thread);
    assert.equal(thread.itemPhotoUrl, null, 'the lost report had no photo, so none is shown for it');
    assert.equal(thread.proofPhotoUrl, proofUrl);
    assert.equal(thread.canApproveClaim, true);
    assert.equal(thread.itemCategoryLabel, 'Water Bottle');

    const approve = await owner.client.request('POST', `/api/claims/${claimId}/decision`, { decision: 'approve' });
    assert.equal(approve.status, 200, approve.text);
    const row = await db
      .prepare('SELECT status, approved_by_user_id, returned_at FROM claims WHERE id = ?')
      .get<{ status: string; approved_by_user_id: string; returned_at: string | null }>(claimId);
    assert.equal(row?.status, 'approved');
    assert.equal(row?.approved_by_user_id, owner.id);
    assert.equal(row?.returned_at, null);
    const itemAfter = await db.prepare('SELECT status FROM items WHERE id = ?').get<{ status: string }>(lost.id);
    assert.equal(itemAfter?.status, 'claim_approved');

    // FOUND post: the finder checks the claimant's answer and approves.
    const foundPost = await other.client.request('POST', '/api/items', {
      type: 'found',
      title: `Black Umbrella ${suffix}`,
      category: 'Other',
      categoryOther: 'Umbrella',
      building: 'GV',
      floor: '3rd Floor',
      eventAt: new Date(Date.now() - 3600_000).toISOString(),
      description: 'Black folding umbrella left in a classroom.',
      custody: 'with_finder',
      securityQuestion: 'What is printed on the strap?',
    });
    assert.equal(foundPost.status, 201, foundPost.text);
    const found = foundPost.json?.item as { id: string; floor: string | null };
    assert.equal(found.floor, '3rd Floor');
    const ownClaim = await other.client.request('POST', `/api/items/${found.id}/claim`, {
      securityAnswer: 'x',
      checklistMarksOwn: true,
      checklistVerifiedEmail: true,
      checklistTruthful: true,
    });
    assert.ok(ownClaim.status >= 400, 'the finder cannot claim their own found item');
    const claim = await owner.client.request('POST', `/api/items/${found.id}/claim`, {
      securityAnswer: 'A small PLM logo',
      checklistMarksOwn: true,
      checklistVerifiedEmail: true,
      checklistTruthful: true,
    });
    assert.equal(claim.status, 201, claim.text);
    const ownershipId = String(claim.json?.claimId);
    // The finder approves directly; there is no moderator queue any more.
    await db.prepare(`UPDATE profiles SET role = 'moderator' WHERE id = ?`).run(finder.id);
    const overview = await finder.client.request('GET', '/api/admin/overview');
    assert.equal(overview.status, 200, overview.text);
    assert.equal(overview.json?.pendingClaims, undefined);
    const finderApprove = await other.client.request('POST', `/api/claims/${ownershipId}/decision`, { decision: 'approve' });
    assert.equal(finderApprove.status, 200, finderApprove.text);
    const ownershipRow = await db
      .prepare('SELECT status, approved_by_user_id FROM claims WHERE id = ?')
      .get<{ status: string; approved_by_user_id: string }>(ownershipId);
    assert.equal(ownershipRow?.status, 'approved');
    assert.equal(ownershipRow?.approved_by_user_id, other.id);
    const foundAfter = await db.prepare('SELECT status FROM items WHERE id = ?').get<{ status: string }>(found.id);
    assert.equal(foundAfter?.status, 'claim_approved', 'approval alone never marks the item Returned');
  } finally {
    await flushPendingEmails();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const id of userIds) await db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
    for (const email of emails) await db.prepare('DELETE FROM otp_codes WHERE email = ?').run(email);
    await db.prepare(`DELETE FROM rate_limits WHERE key LIKE '%10.87.%' OR key LIKE 'auth:register:%' OR key LIKE 'email:%'`).run();
    process.env = prevEnv;
    resetEnvCache();
  }
});
