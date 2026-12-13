import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  db,
  ITEM_SELECT_SQL,
  checkRateLimit,
  enqueueMediaDeletionJob,
  getNextCodeSequence,
  isUniqueConstraintError,
  isUniqueViolationOn,
  processMediaDeletionJob,
  recordAuditLog,
  recordCustodyLog,
  runLifecycleMaintenance,
  sanitizeItemForViewer,
  withSavepoint,
  withTransaction,
  type JoinedItemRow,
  type ViewerContext,
} from './db.ts';
import { getEnv } from './env.ts';
import { checkSmtpLogin, queueEmailChangedNotice, queueErrorAlert, queueFeedbackEmail, queueNotificationEmail } from './mailer.ts';
import { runBackupIfDue, type BackupRunResult } from './backup.ts';
import { getSupabaseAdmin } from './supabase.ts';
import { waitUntil } from '@vercel/functions';
import { rankMatches } from '../src/shared/matching.ts';
import {
  assertCanAttachMediaUrl,
  authorizeFileKeyAccess,
  authorizePreviewKeyAccess,
  evaluateItemMediaAccess,
  extractFileKeyFromApiUrl,
  markMediaUploadAttached,
  resolveSanitizedMediaVariantUrl,
} from './mediaAuth.ts';
import {
  decryptHandoverPin,
  encryptHandoverPin,
  hashHandoverPin,
  hashPassword,
  parseUuid,
  verifyHandoverPinHash,
  verifyPassword,
} from './crypto.ts';
import {
  InvalidStoragePathError,
  PUBLIC_ASSETS_DIR,
  PartialUploadCleanupError,
  detectImageMimeFromBytes,
  generateBlurredAssetPreview,
  isAllowedMediaUrl,
  readOriginalStorageBuffer,
  readPreviewStorageBuffer,
  uploadMediaWithBlurredPreview,
  deleteStoredMediaObject,
} from './storage.ts';
import {
  attachUser,
  clearSessionCookie,
  consumeOtp,
  createSession,
  getUserById,
  issueOtp,
  requireAuth,
  requireModerator,
  requireSameOriginForCookieAuth,
  setSessionCookie,
  shouldExposeSimulatedOtp,
  syncProfileWithSupabaseAuth,
  type AuthedRequest,
} from './auth.ts';
import {
  DEFAULT_AVATAR_URL,
  DESK_LOCATIONS,
  CATEGORY_OTHER_MAX,
  CATEGORY_OTHER_MIN,
  ITEM_CATEGORIES,
  OTHER_CATEGORY,
  PLM_BUILDINGS,
  VALID_COLLEGE_CODES,
  findBuilding,
  getCategoryDisplayLabel,
  getDistinctLandmark,
  LANDMARK_MAX,
  LANDMARK_MIN,
  OTHER_SPOT_CODE,
  getBuildingByCodeOrName,
  getFloorOptions,
  isPinInsideBuilding,
  normalizeCategoryOther,
  type PlmBuilding,
} from '../src/shared/domain.ts';
import {
  CHAT_FLAG_CODE_PREFIX,
  claimCodePrefix,
  generateChatFlagCode,
  generateClaimCode,
  generateListingReportCode,
  generateTicketId,
  listingReportCodePrefix,
  ticketIdPrefix,
  isValidEmail,
  maskEmailAddress,
  maskPrintedIdName,
  normalizeEmail,
} from '../src/shared/masking.ts';
import { describePasswordIssues } from '../src/shared/password.ts';
import { computePlatformAnalytics } from '../src/shared/filters.ts';
import {
  computeHandoverCompletionMeta,
  getVisibleHandoverPin,
  resolveClaimParticipants,
  validateHandoverPinAttempt,
} from '../src/shared/handover.ts';

// Uploads arrive as base64 JSON; Vercel Functions cap request bodies at 4.5 MB.
const MAX_UPLOAD_IMAGE_BYTES = 3 * 1024 * 1024;

/** Rejects event timestamps more than 5 minutes ahead of server time (allows for clock skew). */
function isFutureEventAt(eventAt: unknown): boolean {
  if (typeof eventAt !== 'string') return false;
  const ms = Date.parse(eventAt);
  return !Number.isNaN(ms) && ms > Date.now() + 5 * 60 * 1000;
}

const FEEDBACK_KIND_LABELS: Record<string, string> = {
  bug: 'Bug report',
  suggestion: 'Suggestion',
  feature: 'Feature request',
  general: 'General feedback',
};

const FEEDBACK_EMAIL_PATTERN = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[a-z]{2,}$/i;

/**
 * Validates an item's category. "Other" requires the person to name the category (2–60 chars);
 * any other category stores no custom name.
 */
function resolveItemCategory(
  category: unknown,
  categoryOther: unknown
): { ok: true; category: string; categoryOther: string | null } | { ok: false; error: string } {
  if (typeof category !== 'string' || !(ITEM_CATEGORIES as readonly string[]).includes(category)) {
    return { ok: false, error: 'Please select a valid item category.' };
  }
  if (category !== OTHER_CATEGORY) return { ok: true, category, categoryOther: null };
  const custom = normalizeCategoryOther(categoryOther);
  if (!custom) {
    return {
      ok: false,
      error: `Please specify the item category (${CATEGORY_OTHER_MIN}–${CATEGORY_OTHER_MAX} characters) when you choose "Other".`,
    };
  }
  return { ok: true, category, categoryOther: custom };
}

/**
 * Validates a campus location so the saved building, floor and map pin always agree:
 * the building must be a listed location, the floor must exist there (none for single-level
 * places), and a pin outside the building's outline is moved to the building's own pin.
 */
function resolveItemLocation(input: {
  building: unknown;
  floor: unknown;
  pinX: unknown;
  pinY: unknown;
  /** false when the floor was carried over from a saved report rather than sent by the user. */
  strictFloor?: boolean;
}):
  | { ok: true; building: PlmBuilding; floor: string | null; pinX: number; pinY: number }
  | { ok: false; error: string } {
  const bld = typeof input.building === 'string' ? findBuilding(input.building) : null;
  if (!bld) return { ok: false, error: 'Please choose a campus location from the list.' };
  const floors = getFloorOptions(bld);
  let floor: string | null = null;
  const wantedFloor = typeof input.floor === 'string' ? input.floor.trim() : '';
  if (wantedFloor) {
    if (floors.includes(wantedFloor)) {
      floor = wantedFloor;
    } else if (input.strictFloor !== false) {
      // e.g. "2nd Floor" at the single-level UAC is not a real place.
      return {
        ok: false,
        error: floors.length
          ? `Please choose a valid floor for ${bld.selectLabel}.`
          : `${bld.selectLabel} has no separate floors. Leave the floor empty.`,
      };
    }
  }
  const x = typeof input.pinX === 'number' && Number.isFinite(input.pinX) ? input.pinX : NaN;
  const y = typeof input.pinY === 'number' && Number.isFinite(input.pinY) ? input.pinY : NaN;
  const pinFits = x >= 0 && x <= 100 && y >= 0 && y <= 100 && isPinInsideBuilding(bld, x, y);
  return {
    ok: true,
    building: bld,
    floor,
    pinX: pinFits ? Math.round(x * 10) / 10 : bld.pinX,
    pinY: pinFits ? Math.round(y * 10) / 10 : bld.pinY,
  };
}

const OTHER_SPOT_LANDMARK_ERROR = `For a spot that is not a listed building, type a landmark or what is nearby (${LANDMARK_MIN}-${LANDMARK_MAX} characters).`;

/** An "Other spot on campus" is only useful with a description of where it is. */
function isValidOtherSpotLandmark(landmark: string): boolean {
  const text = landmark.trim();
  return text.length >= LANDMARK_MIN && text.length <= LANDMARK_MAX && getDistinctLandmark(OTHER_SPOT_CODE, text) !== '';
}

function getClientIp(req: express.Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function toViewerContext(user: AuthedRequest['user']): ViewerContext | null {
  if (!user) return null;
  return {
    id: user.id,
    role: user.role,
    isVerified: user.isVerified,
    isSuspended: user.isSuspended,
  };
}

function safeBearerEquals(authHeader: string, secret: string): boolean {
  const expected = `Bearer ${secret}`;
  const a = crypto.createHash('sha256').update(authHeader).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val ?? '');
}

async function enforceRateLimit(
  res: express.Response,
  key: string,
  limit: number,
  windowMs: number,
  errorMessage: string
): Promise<boolean> {
  const result = await checkRateLimit(key, limit, windowMs);
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    res.status(429).json({ error: `${errorMessage} Try again in ${result.retryAfterSec}s.` });
    return false;
  }
  return true;
}

const asyncHandler =
  (fn: (req: AuthedRequest, res: express.Response, next: express.NextFunction) => Promise<void>) =>
  (req: AuthedRequest, res: express.Response, next: express.NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };


async function createNotification(
  userId: string,
  kind: string,
  title: string,
  body: string,
  linkPath: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO notifications (id, user_id, kind, title, body, link_path, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, false, ?)`
    )
    .run(crypto.randomUUID(), userId, kind, title, body, linkPath, new Date().toISOString());
  // Email copy, if the recipient opted in. Sent only after the surrounding transaction commits.
  queueNotificationEmail(userId, kind, title, body, linkPath);
}

/**
 * Hides a listing from Browse (status 'archived') and closes everything attached to it:
 * pending claims are declined, an approved handover (moderators only) is revoked, and
 * every affected claimant is notified. Must run inside withTransaction.
 */
async function archiveListingAndCloseClaims(params: {
  item: Record<string, unknown>;
  actorUserId: string;
  mode: 'withdrawn' | 'moderator';
  reason?: string | null;
}): Promise<void> {
  const { item, actorUserId, mode } = params;
  const itemId = String(item.id);
  const nowIso = new Date().toISOString();
  const openClaims = await db
    .prepare(`SELECT id, claimant_user_id, status FROM claims WHERE item_id = ? AND status IN ('pending', 'approved')`)
    .all<{ id: string; claimant_user_id: string; status: string }>(itemId);

  for (const claim of openClaims) {
    const nextStatus = claim.status === 'approved' ? 'revoked' : 'declined';
    await db
      .prepare(
        `UPDATE claims SET status = ?, handover_pin_hash = NULL, handover_pin_encrypted = NULL, pin_attempts = 0, updated_at = ? WHERE id = ?`
      )
      .run(nextStatus, nowIso, claim.id);
    if (claim.status === 'approved') {
      await db
        .prepare(
          `UPDATE handover_records SET status = 'revoked', pin_hash = NULL, pin_encrypted = NULL, updated_at = ? WHERE claim_id = ? AND status = 'pending_pin'`
        )
        .run(nowIso, claim.id);
    }
  }

  await db.prepare(`UPDATE items SET status = 'archived', updated_at = ? WHERE id = ?`).run(nowIso, itemId);
  await recordAuditLog({
    actorUserId,
    action: mode === 'withdrawn' ? 'item_withdrawn_by_author' : 'moderator_archive_item',
    entityType: 'item',
    entityId: itemId,
    metadata: { previousStatus: String(item.status), closedClaims: openClaims.length, reason: params.reason ?? null },
  });

  const title = String(item.title);
  const ticket = String(item.ticket_id);
  const notified = new Set<string>();
  for (const claim of openClaims) {
    const claimant = String(claim.claimant_user_id);
    if (notified.has(claimant)) continue;
    notified.add(claimant);
    await createNotification(
      claimant,
      'listing_withdrawn',
      mode === 'withdrawn' ? `${title} was withdrawn by its poster` : `${title} was removed by a moderator`,
      `Listing ${ticket} is no longer active, so your claim was closed. No action is needed from you.`,
      '/my-claims'
    );
  }
  if (mode === 'moderator' && String(item.user_id) !== actorUserId) {
    await createNotification(
      String(item.user_id),
      'listing_archived',
      `A moderator archived your listing ${ticket}`,
      params.reason
        ? `Reason: ${params.reason}`
        : `Your listing "${title}" is now hidden from Browse. Contact a moderator if you think this was a mistake.`,
      `/items/${ticket}`
    );
  }
}

function deriveStoragePathFromUrl(url: string | null | undefined, variant: 'originals' | 'previews'): string | null {
  if (!url || !url.startsWith('/api/media/file/')) return null;
  const fileKey = url.slice('/api/media/file/'.length);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$/i.test(fileKey)) {
    return null;
  }
  if (variant === 'originals') return `originals/${fileKey}`;
  const stem = fileKey.replace(/\.[^.]+$/, '');
  return `previews/${stem}.jpg`;
}

export function createApiRouter(): express.Router {
  const router = express.Router();
  router.use(requireSameOriginForCookieAuth);
  router.use(attachUser);

  router.get('/', (_req, res) => {
    res.json({ ok: true, service: 'PLMahanap API' });
  });

  router.get(
    '/health',
    asyncHandler(async (req, res) => {
      // ?deep=1 also checks the database, for the uptime monitor.
      if (req.query.deep === '1') {
        try {
          await db.prepare('SELECT 1 AS ok').get();
        } catch (err) {
          console.error('Health check: database unreachable:', err instanceof Error ? err.message : 'Unknown error');
          res.status(503).json({ ok: false, database: 'unreachable' });
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, database: 'ok' });
        return;
      }
      res.json({ ok: true });
    })
  );

  router.get('/site-info', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ privacyContactEmail: getEnv().privacyContactEmail });
  });

  // ── FEEDBACK (homepage form) ────────────────────────────────────────────────
  // Anyone may submit; signed-in users are linked so moderators can follow up.
  // Every submission is stored in the private `feedback` table and emailed to ALERT_EMAIL.
  router.post(
    '/feedback',
    asyncHandler(async (req: AuthedRequest, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;

      // Honeypot: real visitors never see or fill this field. Pretend success so bots move on.
      if (typeof body.website === 'string' && body.website.trim() !== '') {
        res.status(201).json({ ok: true });
        return;
      }

      const kind = body.kind;
      if (typeof kind !== 'string' || !FEEDBACK_KIND_LABELS[kind]) {
        res.status(400).json({ error: 'Please choose a feedback type.' });
        return;
      }
      const subject = typeof body.subject === 'string' ? body.subject.replace(/\s+/g, ' ').trim() : '';
      if (subject.length < 3 || subject.length > 120) {
        res.status(400).json({ error: 'Subject must be 3 to 120 characters.' });
        return;
      }
      const message = typeof body.message === 'string' ? body.message.replace(/\r\n/g, '\n').trim() : '';
      if (message.length < 10 || message.length > 4000) {
        res.status(400).json({ error: 'Message must be 10 to 4,000 characters.' });
        return;
      }
      const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
      if (name.length > 80) {
        res.status(400).json({ error: 'Name must be 80 characters or fewer.' });
        return;
      }
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (email && (email.length > 254 || !FEEDBACK_EMAIL_PATTERN.test(email))) {
        res.status(400).json({ error: 'Please enter a valid email address, or leave it blank.' });
        return;
      }
      let pagePath: string | null = null;
      if (typeof body.pagePath === 'string' && body.pagePath.startsWith('/') && !body.pagePath.startsWith('//')) {
        pagePath = body.pagePath.split(/[?#]/)[0].slice(0, 300);
      }
      const userAgent = String(req.headers['user-agent'] || '').slice(0, 300) || null;

      const ipKey = `feedback:ip:${getClientIp(req)}`;
      if (!(await enforceRateLimit(res, ipKey, 5, 60 * 60 * 1000, 'Too many feedback submissions.'))) return;
      if (
        req.user &&
        !(await enforceRateLimit(res, `feedback:user:${req.user.id}`, 10, 24 * 60 * 60 * 1000, 'Too many feedback submissions.'))
      ) {
        return;
      }

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO feedback (id, user_id, name, email, kind, subject, message, page_url, user_agent, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`
        )
        .run(id, req.user?.id ?? null, name || null, email || null, kind, subject, message, pagePath, userAgent, nowIso, nowIso);

      const from = [
        name || null,
        email ? `<${email}>` : null,
        req.user ? `(signed in as @${req.user.nickname})` : null,
      ]
        .filter(Boolean)
        .join(' ');
      queueFeedbackEmail({
        title: `New ${FEEDBACK_KIND_LABELS[kind].toLowerCase()}: ${subject}`,
        body: `From: ${from || 'Anonymous visitor'}\nType: ${FEEDBACK_KIND_LABELS[kind]}\n\n${message}`,
        replyTo: email || null,
      });

      res.status(201).json({ ok: true });
    })
  );

  router.get(
    '/locations',
    asyncHandler(async (_req, res) => {
      const rows = await db
        .prepare('SELECT id, code, label, is_multi_story, pin_x, pin_y, coords_verified FROM campus_locations ORDER BY sort_order ASC')
        .all<Record<string, unknown>>();
      const locations = rows.length
        ? rows.map((r) => ({
            id: String(r.id),
            code: String(r.code),
            label: String(r.label),
            isMultiStory: Boolean(r.is_multi_story),
            pinX: Number(r.pin_x),
            pinY: Number(r.pin_y),
            coordsVerified: Boolean(r.coords_verified),
          }))
        : PLM_BUILDINGS.map((b) => ({
            id: b.id,
            code: b.code,
            label: b.selectLabel,
            isMultiStory: b.isMultiStory,
            pinX: b.pinX,
            pinY: b.pinY,
            coordsVerified: b.coordsVerified,
          }));
      res.json({ locations });
    })
  );

  // ── CRON / LIFECYCLE MAINTENANCE ────────────────────────────────────────────
  router.get(
    '/cron/maintenance',
    asyncHandler(async (req, res) => {
      const env = getEnv();
      const authHeader = String(req.headers.authorization || '');

      if (env.isProduction) {
        if (!env.cronSecret || !safeBearerEquals(authHeader, env.cronSecret)) {
          res.status(401).json({ error: 'Unauthorized cron execution.' });
          return;
        }
      } else if (env.cronSecret && !safeBearerEquals(authHeader, env.cronSecret)) {
        res.status(401).json({ error: 'Unauthorized cron execution.' });
        return;
      }

      const result = await runLifecycleMaintenance(true);

      // Feedback is kept for one year (see the Privacy Policy), then deleted.
      let feedbackPurged = 0;
      try {
        const cutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
        feedbackPurged = (await db.prepare('DELETE FROM feedback WHERE created_at < ?').run(cutoff)).changes;
      } catch (err) {
        console.error('Feedback retention cleanup failed:', err instanceof Error ? err.message : 'Unknown error');
      }

      // Weekly backup piggybacks on the daily cron; a failure is reported but never blocks cleanup.
      let backup: BackupRunResult;
      try {
        backup = await runBackupIfDue({ force: req.query.backup === 'force' });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        console.error('Database backup failed:', message);
        queueErrorAlert({
          signature: 'backup-failed',
          summary: 'Weekly database backup failed',
          details: `The weekly backup did not complete: ${message}\nIt will retry on the next daily run.`,
        });
        backup = { ran: false, reason: 'Backup failed; see server logs.' };
      }
      // Daily check that the Gmail login still works (no email is sent).
      const smtpCheck = await checkSmtpLogin();
      if (smtpCheck.status === 'failed') {
        console.error('SMTP login check failed:', smtpCheck.code);
      }

      // Keep a record of the last run: Vercel's own run logs expire within the hour on smaller plans.
      try {
        const record = JSON.stringify({
          at: new Date().toISOString(),
          trigger: req.headers['user-agent'] && /vercel-cron/i.test(String(req.headers['user-agent'])) ? 'vercel-cron' : 'manual',
          purgedPhotos: result.purgedPhotos,
          archivedItems: result.archivedItems,
          purgeFailures: result.purgeFailures,
          skippedLock: Boolean(result.skippedLock),
          feedbackPurged,
          backupRan: backup.ran,
          backupNote: backup.ran ? null : String(backup.reason ?? '').slice(0, 200),
          smtpLogin: smtpCheck.status,
          smtpErrorCode: smtpCheck.code ?? null,
        });
        await db
          .prepare(
            `INSERT INTO system_meta (key, value) VALUES ('cron_maintenance_last_run', ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`
          )
          .run(record);
      } catch (err) {
        console.error('Could not record maintenance run:', err instanceof Error ? err.message : 'Unknown error');
      }
      res.json({ ok: true, ...result, feedbackPurged, backup });
    })
  );

  // ── AUTH ROUTES ──────────────────────────────────────────────────────────────
  router.get(
    '/auth/me',
    asyncHandler(async (req: AuthedRequest, res) => {
      if (!req.user) {
        res.json({ user: null, unreadMessagesCount: 0, unreadNotificationsCount: 0 });
        return;
      }
      const msgRow = await db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM messages m
           JOIN conversations t ON t.id = m.conversation_id
           WHERE m.is_read = false AND m.sender_user_id != ? AND (t.owner_user_id = ? OR t.finder_user_id = ?)`
        )
        .get<{ cnt: number | string }>(req.user.id, req.user.id, req.user.id);

      const notifRow = await db
        .prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = false')
        .get<{ cnt: number | string }>(req.user.id);

      res.json({
        user: req.user,
        unreadMessagesCount: Number(msgRow?.cnt ?? 0),
        unreadNotificationsCount: Number(notifRow?.cnt ?? 0),
      });
    })
  );

  router.post(
    '/auth/register',
    asyncHandler(async (req, res) => {
      const { fullName, nickname, college, email, password } = req.body ?? {};
      if (
        typeof fullName !== 'string' ||
        typeof nickname !== 'string' ||
        typeof college !== 'string' ||
        typeof email !== 'string' ||
        typeof password !== 'string'
      ) {
        res.status(400).json({ error: 'All registration fields are required.' });
        return;
      }

      const cleanFullName = fullName.trim().slice(0, 120);
      const cleanNickname = nickname.trim().slice(0, 24);
      const cleanCollege = college.trim().toUpperCase();
      const cleanEmail = normalizeEmail(email);

      if (cleanFullName.length < 2 || cleanNickname.length < 2) {
        res.status(400).json({ error: 'Full name and public nickname must be at least 2 characters.' });
        return;
      }
      if (!VALID_COLLEGE_CODES.has(cleanCollege)) {
        res.status(400).json({ error: 'Please select a valid PLM college.' });
        return;
      }
      if (!isValidEmail(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid email address (for example, name@gmail.com).' });
        return;
      }
      const passwordProblem = describePasswordIssues(password);
      if (passwordProblem) {
        res.status(400).json({ error: passwordProblem });
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:register:${getClientIp(req)}`,
          10,
          15 * 60 * 1000,
          'Too many registration attempts.'
        ))
      ) {
        return;
      }

      const existing = await db
        .prepare('SELECT id, is_verified, is_suspended FROM profiles WHERE LOWER(email) = ?')
        .get<{ id: string; is_verified: number | boolean; is_suspended: number | boolean }>(cleanEmail);

      if (existing && Boolean(existing.is_suspended)) {
        res.status(403).json({ error: 'This account has been suspended by platform moderators.' });
        return;
      }
      if (existing && Boolean(existing.is_verified)) {
        res.status(409).json({ error: 'An account with this email address already exists. Sign in instead, or use Forgot Password.' });
        return;
      }

      const pwHash = hashPassword(password);
      const nowIso = new Date().toISOString();
      const profileId = existing ? String(existing.id) : crypto.randomUUID();

      if (existing) {
        await db
          .prepare(`UPDATE profiles SET full_name = ?, nickname = ?, college = ?, password_hash = ?, updated_at = ? WHERE id = ?`)
          .run(cleanFullName, cleanNickname, cleanCollege, pwHash, nowIso, profileId);
      } else {
        try {
          await db
            .prepare(
              `INSERT INTO profiles (id, full_name, nickname, email, college, avatar_url, password_hash, role, is_verified, is_suspended, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'student', false, false, ?, ?)`
            )
            .run(profileId, cleanFullName, cleanNickname, cleanEmail, cleanCollege, DEFAULT_AVATAR_URL, pwHash, nowIso, nowIso);
        } catch (err) {
          // Two sign-ups for the same address raced past the check above; the unique index stops the second.
          if (isUniqueConstraintError(err)) {
            res.status(409).json({
              error: 'An account with this email address is already being registered. Check your inbox for the code or sign in.',
            });
            return;
          }
          throw err;
        }
      }

      const otp = await issueOtp(cleanEmail, 'verify_email');
      res.status(201).json({
        ok: true,
        email: cleanEmail,
        deliveryMode: otp.deliveryMode,
        expiresAt: otp.expiresAt,
        devOtp: shouldExposeSimulatedOtp(otp.deliveryMode) ? otp.code : undefined,
      });
    })
  );

  router.post(
    '/auth/verify-otp',
    asyncHandler(async (req, res) => {
      const { email, code } = req.body ?? {};
      if (typeof email !== 'string' || typeof code !== 'string') {
        res.status(400).json({ error: 'Email and 6-digit OTP code are required.' });
        return;
      }
      const cleanEmail = normalizeEmail(email);
      if (!isValidEmail(cleanEmail) || !/^\d{6}$/.test(code.trim())) {
        res.status(400).json({ error: 'Enter a valid email address and the 6-digit code.' });
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:verify-otp-ip:${getClientIp(req)}`,
          30,
          15 * 60 * 1000,
          'Too many OTP verification attempts.'
        ))
      ) {
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:verify-otp:${cleanEmail}`,
          10,
          15 * 60 * 1000,
          'Too many OTP verification attempts.'
        ))
      ) {
        return;
      }

      const userRow = await db
        .prepare('SELECT id, full_name, college, is_suspended FROM profiles WHERE email = ?')
        .get<{ id: string; full_name: string; college: string; is_suspended: number | boolean }>(cleanEmail);
      if (!userRow) {
        res.status(400).json({ error: 'Invalid or expired 6-digit verification code.' });
        return;
      }
      if (userRow.is_suspended) {
        res.status(403).json({ error: 'This account is suspended.' });
        return;
      }

      const ok = await consumeOtp(cleanEmail, 'verify_email', code);
      if (!ok) {
        res.status(400).json({ error: 'Invalid or expired 6-digit verification code.' });
        return;
      }

      const profileId = String(userRow.id);
      await db
        .prepare('UPDATE profiles SET is_verified = true, updated_at = ? WHERE id = ?')
        .run(new Date().toISOString(), profileId);

      await syncProfileWithSupabaseAuth({
        profileId,
        email: cleanEmail,
        fullName: String(userRow.full_name),
        college: String(userRow.college),
      });

      await recordAuditLog({
        actorUserId: profileId,
        action: 'email_otp_verified',
        entityType: 'profile',
        entityId: profileId,
      });

      const { rawToken, expiresAt } = await createSession(profileId);
      setSessionCookie(req, res, rawToken, expiresAt);
      const user = await getUserById(profileId);
      res.json({ ok: true, user });
    })
  );

  router.post(
    '/auth/resend-otp',
    asyncHandler(async (req, res) => {
      const { email, purpose } = req.body ?? {};
      if (typeof email !== 'string') {
        res.status(400).json({ error: 'Email address is required.' });
        return;
      }
      const cleanEmail = normalizeEmail(email);
      if (!isValidEmail(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:resend-otp-ip:${getClientIp(req)}`,
          15,
          15 * 60 * 1000,
          'Too many OTP resend requests.'
        ))
      ) {
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:resend-otp:${cleanEmail}`,
          5,
          15 * 60 * 1000,
          'Too many OTP resend requests.'
        ))
      ) {
        return;
      }
      const env = getEnv();
      const otpPurpose = purpose === 'password_reset' ? 'password_reset' : 'verify_email';
      const userRow = await db
        .prepare('SELECT id, is_suspended FROM profiles WHERE email = ?')
        .get<{ id: string; is_suspended: number | boolean }>(cleanEmail);
      if (!userRow || Boolean(userRow.is_suspended)) {
        res.json({
          ok: true,
          deliveryMode: env.smtp ? 'smtp' : 'simulated',
          expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
          message: 'If an account with that email exists, a 6-digit code has been sent.',
        });
        return;
      }
      const otp = await issueOtp(cleanEmail, otpPurpose);
      res.json({
        ok: true,
        deliveryMode: otp.deliveryMode,
        expiresAt: otp.expiresAt,
        message: 'If an account with that email exists, a 6-digit code has been sent.',
        devOtp: shouldExposeSimulatedOtp(otp.deliveryMode) ? otp.code : undefined,
      });
    })
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const { email, password, keepSignedIn } = req.body ?? {};
      if (typeof email !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }
      const cleanEmail = normalizeEmail(email);
      if (!isValidEmail(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (password.length > 128) {
        res.status(400).json({ error: 'Incorrect email or password.' });
        return;
      }
      const clientIp = getClientIp(req);
      if (
        !(await enforceRateLimit(
          res,
          `auth:login-ip:${clientIp}`,
          40,
          15 * 60 * 1000,
          'Too many sign-in attempts.'
        ))
      ) {
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:login:${clientIp}:${cleanEmail}`,
          15,
          15 * 60 * 1000,
          'Too many sign-in attempts.'
        ))
      ) {
        return;
      }

      const row = await db
        .prepare('SELECT id, password_hash, is_verified, is_suspended FROM profiles WHERE email = ?')
        .get<{ id: string; password_hash: string; is_verified: number | boolean; is_suspended: number | boolean }>(
          cleanEmail
        );

      if (!row || !verifyPassword(password, String(row.password_hash))) {
        res.status(401).json({ error: 'Incorrect email or password.' });
        return;
      }
      if (row.is_suspended) {
        res.status(403).json({ error: 'Your account has been suspended by platform moderators.' });
        return;
      }
      if (!row.is_verified) {
        const otp = await issueOtp(cleanEmail, 'verify_email');
        res.status(403).json({
          error: 'Your email address is not verified yet. We sent you a new 6-digit code.',
          needsVerification: true,
          email: cleanEmail,
          devOtp: shouldExposeSimulatedOtp(otp.deliveryMode) ? otp.code : undefined,
        });
        return;
      }

      const profileId = String(row.id);
      const persistentSession = keepSignedIn !== false;
      const { rawToken, expiresAt } = await createSession(profileId, persistentSession);
      setSessionCookie(req, res, rawToken, expiresAt, persistentSession);
      const user = await getUserById(profileId);
      res.json({ ok: true, user });
    })
  );

  router.post(
    '/auth/request-reset',
    asyncHandler(async (req, res) => {
      const { email } = req.body ?? {};
      if (typeof email !== 'string' || !isValidEmail(email)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      const cleanEmail = normalizeEmail(email);
      if (
        !(await enforceRateLimit(
          res,
          `auth:request-reset-ip:${getClientIp(req)}`,
          15,
          15 * 60 * 1000,
          'Too many password reset requests.'
        ))
      ) {
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:request-reset:${cleanEmail}`,
          5,
          15 * 60 * 1000,
          'Too many password reset requests.'
        ))
      ) {
        return;
      }
      const env = getEnv();
      const userRow = await db
        .prepare('SELECT id, is_suspended FROM profiles WHERE email = ?')
        .get<{ id: string; is_suspended: number | boolean }>(cleanEmail);
      if (!userRow || Boolean(userRow.is_suspended)) {
        res.json({
          ok: true,
          email: cleanEmail,
          deliveryMode: env.smtp ? 'smtp' : 'simulated',
          expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
          message: 'If an account with that email exists, a 6-digit recovery code has been sent.',
        });
        return;
      }
      const otp = await issueOtp(cleanEmail, 'password_reset');
      res.json({
        ok: true,
        email: cleanEmail,
        deliveryMode: otp.deliveryMode,
        expiresAt: otp.expiresAt,
        message: 'If an account with that email exists, a 6-digit recovery code has been sent.',
        devOtp: shouldExposeSimulatedOtp(otp.deliveryMode) ? otp.code : undefined,
      });
    })
  );

  router.post(
    '/auth/reset-password',
    asyncHandler(async (req, res) => {
      const { email, code, newPassword } = req.body ?? {};
      if (typeof email !== 'string' || typeof code !== 'string' || typeof newPassword !== 'string') {
        res.status(400).json({ error: 'Email, 6-digit recovery code, and new password are required.' });
        return;
      }
      const cleanEmail = normalizeEmail(email);
      if (!isValidEmail(cleanEmail) || !/^\d{6}$/.test(code.trim())) {
        res.status(400).json({ error: 'Enter a valid email address and the 6-digit recovery code.' });
        return;
      }
      const newPasswordProblem = describePasswordIssues(newPassword);
      if (newPasswordProblem) {
        res.status(400).json({ error: `New ${newPasswordProblem.charAt(0).toLowerCase()}${newPasswordProblem.slice(1)}` });
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:reset-password-ip:${getClientIp(req)}`,
          30,
          15 * 60 * 1000,
          'Too many password reset attempts.'
        ))
      ) {
        return;
      }
      if (
        !(await enforceRateLimit(
          res,
          `auth:reset-password:${cleanEmail}`,
          10,
          15 * 60 * 1000,
          'Too many password reset attempts.'
        ))
      ) {
        return;
      }

      const userRow = await db
        .prepare('SELECT id, full_name, college, is_suspended FROM profiles WHERE email = ?')
        .get<{ id: string; full_name: string; college: string; is_suspended: number | boolean }>(cleanEmail);
      if (!userRow || Boolean(userRow.is_suspended)) {
        res.status(400).json({ error: 'Invalid or expired 6-digit recovery code.' });
        return;
      }

      const ok = await consumeOtp(cleanEmail, 'password_reset', code);
      if (!ok) {
        res.status(400).json({ error: 'Invalid or expired 6-digit recovery code.' });
        return;
      }

      const profileId = String(userRow.id);
      const pwHash = hashPassword(newPassword);
      await withTransaction(async () => {
        await db
          .prepare('UPDATE profiles SET password_hash = ?, is_verified = true, updated_at = ? WHERE id = ?')
          .run(pwHash, new Date().toISOString(), profileId);
        await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(profileId);
        await recordAuditLog({
          actorUserId: profileId,
          action: 'password_reset_completed',
          entityType: 'profile',
          entityId: profileId,
        });
      });

      await syncProfileWithSupabaseAuth({
        profileId,
        email: cleanEmail,
        password: newPassword,
        fullName: String(userRow.full_name),
        college: String(userRow.college),
      });

      res.json({ ok: true });
    })
  );

  router.post(
    '/auth/logout',
    asyncHandler(async (req: AuthedRequest, res) => {
      if (req.sessionHash) {
        await db.prepare('DELETE FROM sessions WHERE id = ?').run(req.sessionHash);
      }
      clearSessionCookie(req, res);
      res.json({ ok: true });
    })
  );

  // ── LOGIN EMAIL CHANGE ──────────────────────────────────────────────────────
  // Step 1: the signed-in owner confirms their password and names the new address; a code goes to
  // that address only. The account keeps its current email until step 2 succeeds.
  router.post(
    '/profile/email/request',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const { newEmail, currentPassword } = req.body ?? {};
      if (typeof newEmail !== 'string' || !isValidEmail(newEmail)) {
        res.status(400).json({ error: 'Please enter a valid new email address.' });
        return;
      }
      if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
        res.status(400).json({ error: 'Enter your current password to change your email.' });
        return;
      }
      const cleanEmail = normalizeEmail(newEmail);
      if (
        !(await enforceRateLimit(res, `profile:email-request:${user.id}`, 5, 15 * 60 * 1000, 'Too many email change requests.'))
      ) {
        return;
      }
      const row = await db
        .prepare('SELECT email, password_hash FROM profiles WHERE id = ?')
        .get<{ email: string; password_hash: string }>(user.id);
      if (!row || !verifyPassword(currentPassword, String(row.password_hash))) {
        res.status(403).json({ error: 'Incorrect password.' });
        return;
      }
      if (cleanEmail === normalizeEmail(String(row.email))) {
        res.status(400).json({ error: 'That is already your login email.' });
        return;
      }
      const taken = await db
        .prepare('SELECT id FROM profiles WHERE lower(email) = ? AND id != ?')
        .get<{ id: string }>(cleanEmail, user.id);
      if (taken) {
        // Never merge or take over another account.
        res.status(409).json({ error: 'That email address is already used by another PLMahanap account.' });
        return;
      }
      if (
        !(await enforceRateLimit(res, `profile:email-request-to:${cleanEmail}`, 5, 15 * 60 * 1000, 'Too many codes sent to that address.'))
      ) {
        return;
      }
      const otp = await issueOtp(cleanEmail, 'change_email', { userId: user.id });
      res.json({
        ok: true,
        pendingEmail: cleanEmail,
        deliveryMode: otp.deliveryMode,
        expiresAt: otp.expiresAt,
        message: `We sent a 6-digit code to ${cleanEmail}. Your login email stays the same until you enter it.`,
        devOtp: shouldExposeSimulatedOtp(otp.deliveryMode) ? otp.code : undefined,
      });
    })
  );

  // Step 2: the code proves the owner controls the new address; only then does the email change.
  // The user ID, role, reports, claims and notifications are untouched because they are keyed by ID.
  router.post(
    '/profile/email/confirm',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const { newEmail, code } = req.body ?? {};
      if (typeof newEmail !== 'string' || !isValidEmail(newEmail) || typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
        res.status(400).json({ error: 'Enter the new email address and the 6-digit code.' });
        return;
      }
      const cleanEmail = normalizeEmail(newEmail);
      if (
        !(await enforceRateLimit(res, `profile:email-confirm:${user.id}`, 10, 15 * 60 * 1000, 'Too many attempts. Please wait and try again.'))
      ) {
        return;
      }
      const ok = await consumeOtp(cleanEmail, 'change_email', code.trim(), { userId: user.id });
      if (!ok) {
        res.status(400).json({ error: 'That code is incorrect or has expired. Check the latest email or request a new code.' });
        return;
      }

      const previous = await db
        .prepare('SELECT email, full_name, college FROM profiles WHERE id = ?')
        .get<{ email: string; full_name: string; college: string }>(user.id);
      if (!previous) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      const previousEmail = normalizeEmail(String(previous.email));
      const nowIso = new Date().toISOString();
      try {
        await withTransaction(async () => {
          const taken = await db
            .prepare('SELECT id FROM profiles WHERE lower(email) = ? AND id != ?')
            .get<{ id: string }>(cleanEmail, user.id);
          if (taken) throw Object.assign(new Error('email taken'), { code: '23505' });
          const updated = await db
            .prepare('UPDATE profiles SET email = ?, updated_at = ? WHERE id = ? AND email = ?')
            .run(cleanEmail, nowIso, user.id, previousEmail);
          if (updated.changes !== 1) throw new Error('Login email changed concurrently.');
          // Codes sent to the old address (sign-up or password reset) stop working.
          await db
            .prepare(`UPDATE otp_codes SET used_at = ? WHERE email = ? AND used_at IS NULL`)
            .run(nowIso, previousEmail);
          await db
            .prepare(`UPDATE otp_codes SET used_at = ? WHERE user_id = ? AND purpose = 'change_email' AND used_at IS NULL`)
            .run(nowIso, user.id);
          await recordAuditLog({
            actorUserId: user.id,
            action: 'profile.email_changed',
            entityType: 'profile',
            entityId: user.id,
            metadata: { from: maskEmailAddress(previousEmail), to: maskEmailAddress(cleanEmail) },
          });
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          res.status(409).json({ error: 'That email address is already used by another PLMahanap account.' });
          return;
        }
        throw err;
      }

      // Keep the Supabase Auth mirror in step (best effort; sign-in uses the profile row).
      await syncProfileWithSupabaseAuth({
        profileId: user.id,
        email: cleanEmail,
        fullName: String(previous.full_name),
        college: String(previous.college),
      });
      queueEmailChangedNotice({ previousEmail, maskedNewEmail: maskEmailAddress(cleanEmail) });

      res.json({ ok: true, user: await getUserById(user.id), message: 'Your login email has been updated.' });
    })
  );

  // ── ACCOUNT DELETION (Data Privacy Act: right to erasure) ─────────────────────
  router.post(
    '/profile/delete',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(res, `profile:delete:${user.id}`, 5, 15 * 60 * 1000, 'Too many deletion attempts.'))
      ) {
        return;
      }
      const { password, confirmText } = req.body ?? {};
      if (confirmText !== 'DELETE') {
        res.status(400).json({ error: 'Type DELETE to confirm that you want to delete your account.' });
        return;
      }
      const row = await db
        .prepare('SELECT id, email, role, password_hash, auth_user_id FROM profiles WHERE id = ?')
        .get<{ id: string; email: string; role: string; password_hash: string; auth_user_id: string | null }>(user.id);
      if (!row) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (typeof password !== 'string' || !verifyPassword(password, String(row.password_hash))) {
        res.status(403).json({ error: 'Incorrect password.' });
        return;
      }

      if (row.role === 'moderator') {
        const others = await db
          .prepare(`SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'moderator' AND id != ? AND is_suspended = false`)
          .get<{ cnt: number | string }>(user.id);
        if (Number(others?.cnt ?? 0) === 0) {
          res.status(409).json({
            error: 'You are the only moderator. Make another verified user a moderator before deleting your account.',
          });
          return;
        }
      }

      // Don't strand the other person in the middle of a meetup.
      const activeHandover = await db
        .prepare(
          `SELECT c.id FROM claims c JOIN items i ON i.id = c.item_id
           WHERE c.status = 'approved' AND (c.claimant_user_id = ? OR i.user_id = ?)
           LIMIT 1`
        )
        .get<{ id: string }>(user.id, user.id);
      if (activeHandover) {
        res.status(409).json({
          error:
            'You have a handover meetup in progress. Finish it or revoke the approval in Messages, then delete your account.',
        });
        return;
      }

      // Every stored photo tied to this account: their uploads, their items' photos, and
      // proof photos other people attached to their items (those claims are deleted too).
      const mediaRows = await db
        .prepare(
          `SELECT NULL AS photo_url, original_storage_path, preview_storage_path FROM media_uploads WHERE uploader_user_id = ?
           UNION ALL
           SELECT photo_url, photo_storage_path, preview_storage_path FROM items WHERE user_id = ?
           UNION ALL
           SELECT c.proof_photo_url, c.proof_storage_path, NULL FROM claims c
             JOIN items i ON i.id = c.item_id WHERE i.user_id = ? OR c.claimant_user_id = ?`
        )
        .all<{ photo_url: string | null; original_storage_path: string | null; preview_storage_path: string | null }>(
          user.id,
          user.id,
          user.id,
          user.id
        );

      const jobIds: string[] = [];
      await withTransaction(async () => {
        for (const m of mediaRows) {
          const jobId = await enqueueMediaDeletionJob({
            entityType: 'media_upload',
            photoUrl: m.photo_url,
            originalStoragePath: m.original_storage_path,
            previewStoragePath: m.preview_storage_path,
          });
          if (jobId) jobIds.push(jobId);
        }
        await db.prepare('DELETE FROM otp_codes WHERE email = ?').run(String(row.email));
        // ON DELETE CASCADE removes sessions, items, claims, chats, messages, notifications and
        // reports made by this user; audit/custody logs keep the event with the actor set to NULL.
        await db.prepare('DELETE FROM profiles WHERE id = ?').run(user.id);
        await recordAuditLog({
          actorUserId: null,
          action: 'account_deleted_by_user',
          entityType: 'profile',
          entityId: user.id,
          metadata: { deletedMediaJobs: jobIds.length },
        });
      });

      clearSessionCookie(req, res);
      res.json({ ok: true });

      // Best-effort cleanup after responding; anything left is retried by the daily cron.
      const cleanup = (async () => {
        for (const jobId of jobIds) {
          await processMediaDeletionJob(jobId).catch(() => undefined);
        }
        if (row.auth_user_id) {
          const admin = getSupabaseAdmin();
          await admin?.auth.admin.deleteUser(String(row.auth_user_id)).catch(() => undefined);
        }
      })();
      try {
        waitUntil(cleanup);
      } catch {
        // Outside Vercel the promise just runs.
      }
    })
  );

  // ── PROFILE ROUTES ───────────────────────────────────────────────────────────
  router.patch(
    '/profile',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `profile:update:${user.id}`,
          20,
          15 * 60 * 1000,
          'Too many profile updates.'
        ))
      ) {
        return;
      }
      // Note: Role, isVerified, and isSuspended are strictly ignored here (cannot self-escalate).
      const { nickname, college, preferredContact, notifClaimUpdates, notifSmartAlerts, avatarUrl } = req.body ?? {};

      const nextNick =
        typeof nickname === 'string' && nickname.trim().length >= 2 ? nickname.trim().slice(0, 24) : user.nickname;
      const nextCollege =
        typeof college === 'string' && VALID_COLLEGE_CODES.has(college.trim().toUpperCase())
          ? college.trim().toUpperCase()
          : user.college;
      const nextContact =
        preferredContact === 'In-App Alerts Only' || preferredContact === 'PLM Email & In-App Alerts'
          ? preferredContact
          : user.preferredContact;
      const nextClaimAlerts =
        typeof notifClaimUpdates === 'boolean' ? notifClaimUpdates : user.notifClaimUpdates;
      const nextSmartAlerts =
        typeof notifSmartAlerts === 'boolean' ? notifSmartAlerts : user.notifSmartAlerts;

      let nextAvatar = user.avatarUrl;
      let nextAvatarFileKey: string | null = null;
      if (typeof avatarUrl === 'string' && avatarUrl.trim().length > 0 && avatarUrl !== user.avatarUrl) {
        if (!isAllowedMediaUrl(avatarUrl)) {
          res.status(400).json({ error: 'Unsupported avatar image URL.' });
          return;
        }
        const attachCheck = await assertCanAttachMediaUrl({
          user: toViewerContext(user)!,
          mediaUrl: avatarUrl,
          entityType: 'profile',
          entityId: user.id,
          existingPhotoUrl: user.avatarUrl,
        });
        if (!attachCheck.ok) {
          res.status(attachCheck.status).json({ error: attachCheck.error });
          return;
        }
        nextAvatar = avatarUrl;
        nextAvatarFileKey = attachCheck.fileKey;
      }

      const oldAvatarFileKey = extractFileKeyFromApiUrl(user.avatarUrl);
      const replacedUploadedAvatar =
        oldAvatarFileKey && nextAvatar !== user.avatarUrl ? user.avatarUrl : null;
      let oldAvatarJobId: string | null = null;
      const nowIso = new Date().toISOString();

      await withTransaction(async () => {
        await db
          .prepare(
            `UPDATE profiles SET nickname = ?, college = ?, preferred_contact = ?, notif_claim_updates = ?, notif_smart_alerts = ?, avatar_url = ?, updated_at = ? WHERE id = ?`
          )
          .run(
            nextNick,
            nextCollege,
            nextContact,
            nextClaimAlerts,
            nextSmartAlerts,
            nextAvatar,
            nowIso,
            user.id
          );
        if (nextAvatarFileKey) {
          await markMediaUploadAttached({
            fileKey: nextAvatarFileKey,
            entityType: 'profile',
            entityId: user.id,
          });
        }
        if (replacedUploadedAvatar && oldAvatarFileKey) {
          await db
            .prepare(`UPDATE media_uploads SET status = 'purged', purged_at = ? WHERE file_key = ?`)
            .run(nowIso, oldAvatarFileKey);
          oldAvatarJobId = await enqueueMediaDeletionJob({
            entityType: 'media_upload',
            entityId: user.id,
            photoUrl: replacedUploadedAvatar,
          });
        }
      });

      if (oldAvatarJobId) {
        await processMediaDeletionJob(oldAvatarJobId).catch(() => {});
      }

      const updatedUser = await getUserById(user.id);
      res.json({ ok: true, user: updatedUser });
    })
  );

  // ── UPLOAD & AUTHORIZED MEDIA PROXY ROUTES ──────────────────────────────────
  router.post(
    '/uploads',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      if (
        !(await enforceRateLimit(
          res,
          `upload:${req.user!.id}`,
          20,
          15 * 60 * 1000,
          'Upload rate limit reached.'
        ))
      ) {
        return;
      }
      const { dataUrl } = req.body ?? {};
      if (typeof dataUrl !== 'string') {
        res.status(400).json({ error: 'Image data is required.' });
        return;
      }

      const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (!match) {
        res.status(400).json({ error: 'Only PNG, JPG, or WebP images are allowed.' });
        return;
      }

      const declaredMime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : (match[1].toLowerCase() as 'image/png' | 'image/jpeg' | 'image/webp');
      const buf = Buffer.from(match[2], 'base64');
      if (buf.length === 0 || buf.length > MAX_UPLOAD_IMAGE_BYTES) {
        res.status(413).json({ error: 'Image file must be 3MB or smaller after compression.' });
        return;
      }

      const detectedMime = detectImageMimeFromBytes(buf);
      if (!detectedMime || detectedMime !== declaredMime) {
        res.status(400).json({ error: 'Uploaded file contents do not match a valid PNG, JPEG, or WebP image.' });
        return;
      }

      try {
        const stored = await uploadMediaWithBlurredPreview(buf, detectedMime);
        const fileKey = stored.originalStoragePath.replace(/^originals\//, '');
        try {
          await db
            .prepare(
              `INSERT INTO media_uploads
               (id, file_key, original_storage_path, preview_storage_path, uploader_user_id, status, created_at)
               VALUES (?, ?, ?, ?, ?, 'pending', ?)`
            )
            .run(
              crypto.randomUUID(),
              fileKey,
              stored.originalStoragePath,
              stored.previewStoragePath,
              req.user!.id,
              new Date().toISOString()
            );
        } catch (dbErr) {
          await deleteStoredMediaObject({
            originalStoragePath: stored.originalStoragePath,
            previewStoragePath: stored.previewStoragePath,
          }).catch(() => {});
          throw dbErr;
        }

        res.status(201).json({
          url: stored.originalApiUrl,
          previewUrl: stored.previewApiUrl,
          storagePath: stored.originalStoragePath,
          previewStoragePath: stored.previewStoragePath,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Upload failure';
        console.error('Media upload failed:', msg);
        if (err instanceof PartialUploadCleanupError) {
          await recordAuditLog({
            actorUserId: req.user!.id,
            action: 'upload_partial_cleanup_failed',
            entityType: 'storage',
            entityId: err.orphanedPath,
            metadata: {
              orphanedPath: err.orphanedPath,
              uploadError: err.uploadError,
              cleanupError: err.cleanupError,
            },
          }).catch(() => {});
        }
        res.status(502).json({ error: 'Cloud image upload failed. Please verify storage configuration.' });
      }
    })
  );

  router.get(
    '/media/item/:id',
    asyncHandler(async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const itemId = parseUuid(req.params.id);
      if (!itemId) {
        res.status(400).json({ error: 'Invalid item media ID.' });
        return;
      }

      const rawVariant = typeof req.query.variant === 'string' ? req.query.variant : undefined;
      if (rawVariant !== undefined && rawVariant !== 'preview' && rawVariant !== 'original') {
        res.status(400).json({ error: 'Invalid media variant.' });
        return;
      }
      const variant: 'preview' | 'original' = rawVariant === 'preview' ? 'preview' : 'original';

      const item = await db
        .prepare(
          'SELECT id, user_id, status, photo_url, preview_photo_url, photo_storage_path, preview_storage_path, is_privacy_blurred FROM items WHERE id = ?'
        )
        .get<{
          id: string;
          user_id: string;
          status: string;
          photo_url: string | null;
          preview_photo_url: string | null;
          photo_storage_path: string | null;
          preview_storage_path: string | null;
          is_privacy_blurred: number | boolean;
        }>(itemId);

      const decision = evaluateItemMediaAccess({
        item: item
          ? {
              id: String(item.id),
              userId: String(item.user_id),
              status: String(item.status),
              isPrivacyBlurred: Boolean(item.is_privacy_blurred),
              hasPhoto: Boolean(item.photo_url),
            }
          : null,
        variant,
        viewer: toViewerContext(req.user),
      });

      if (!decision.allowed || !item || !item.photo_url) {
        res.status(decision.allowed ? 404 : decision.status).json({
          error: decision.allowed ? 'Item image not found.' : decision.error,
        });
        return;
      }

      if (variant === 'preview') {
        if (item.preview_storage_path) {
          try {
            const prevBuf = await readPreviewStorageBuffer(String(item.preview_storage_path));
            if (prevBuf) {
              res.setHeader('Content-Type', 'image/jpeg');
              res.send(prevBuf);
              return;
            }
          } catch (err) {
            if (!(err instanceof InvalidStoragePathError)) throw err;
          }
        }
        if (item.photo_url.startsWith('/assets/')) {
          const blurredAsset = await generateBlurredAssetPreview(item.photo_url);
          if (blurredAsset) {
            res.setHeader('Content-Type', 'image/jpeg');
            res.send(blurredAsset);
            return;
          }
        }
        res.status(404).json({ error: 'Preview image unavailable.' });
        return;
      }

      // Serving original image (privacy-blurred restricted to author/moderator; unblurred restricted to verified non-suspended users)
      if (item.photo_storage_path) {
        try {
          const orig = await readOriginalStorageBuffer(String(item.photo_storage_path));
          if (orig) {
            res.setHeader('Content-Type', orig.mime);
            res.send(orig.buffer);
            return;
          }
        } catch (err) {
          if (!(err instanceof InvalidStoragePathError)) throw err;
        }
      }

      if (item.photo_url.startsWith('/assets/')) {
        const cleanRel = item.photo_url.replace(/^\/assets\//, '');
        const resolved = path.resolve(PUBLIC_ASSETS_DIR, cleanRel);
        if (resolved.startsWith(PUBLIC_ASSETS_DIR + path.sep) && fs.existsSync(resolved)) {
          res.sendFile(resolved);
          return;
        }
      }

      res.status(404).json({ error: 'Original image unavailable.' });
    })
  );

  router.get(
    '/media/file/:fileKey',
    asyncHandler(async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const fileKey = req.params.fileKey || '';
      const decision = await authorizeFileKeyAccess(fileKey, toViewerContext(req.user));
      if (!decision.allowed) {
        res.status(decision.status).json({ error: decision.error });
        return;
      }

      const orig = await readOriginalStorageBuffer(`originals/${fileKey}`);
      if (!orig) {
        res.status(404).json({ error: 'Media object not found.' });
        return;
      }

      res.setHeader('Content-Type', orig.mime);
      res.send(orig.buffer);
    })
  );

  router.get(
    '/media/preview/:fileKey',
    asyncHandler(async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const fileKey = req.params.fileKey || '';
      const decision = await authorizePreviewKeyAccess(fileKey, toViewerContext(req.user));
      if (!decision.allowed) {
        res.status(decision.status).json({ error: decision.error });
        return;
      }

      const prevBuf = await readPreviewStorageBuffer(`previews/${fileKey}`);
      if (!prevBuf) {
        res.status(404).json({ error: 'Preview media object not found.' });
        return;
      }

      res.setHeader('Content-Type', 'image/jpeg');
      res.send(prevBuf);
    })
  );

  // ── ITEMS ROUTES ─────────────────────────────────────────────────────────────
  router.get(
    '/items',
    asyncHandler(async (req: AuthedRequest, res) => {
      // Filtering and paging happen in SQL so the feed scales past a few hundred listings.
      const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      const type = str(req.query.type);
      const status = str(req.query.status) || 'all';
      const category = str(req.query.category);
      const building = str(req.query.building);
      const custody = str(req.query.custody);
      const q = str(req.query.q).toLowerCase().slice(0, 80);
      const limit = Math.min(60, Math.max(1, Number.parseInt(str(req.query.limit), 10) || 24));
      const offset = Math.min(10_000, Math.max(0, Number.parseInt(str(req.query.offset), 10) || 0));

      const where: string[] = [`i.status != 'archived'`];
      const params: unknown[] = [];
      if (type === 'lost' || type === 'found') {
        where.push('i.type = ?');
        params.push(type);
      }
      if (status === 'active') {
        where.push(`i.status IN ('unclaimed', 'missing', 'verification_pending', 'claim_approved')`);
      } else if (status === 'returned') {
        where.push(`i.status IN ('returned', 'closed')`);
      }
      if (category && category !== 'all') {
        where.push('i.category = ?');
        params.push(category);
      }
      if (building && building !== 'all') {
        where.push('i.building = ?');
        params.push(getBuildingByCodeOrName(building).id);
      }
      if (custody === 'With Finder' || custody === 'with_finder') {
        where.push(`i.custody = 'with_finder'`);
      } else if (custody === 'Surrendered' || custody === 'surrendered') {
        where.push(`i.custody = 'surrendered'`);
      }
      if (q) {
        const like = `%${q.replace(/[!%_]/g, (c) => `!${c}`)}%`;
        const labelMatches = PLM_BUILDINGS.filter((b) =>
          `${b.selectLabel} ${b.name} ${b.code}`.toLowerCase().includes(q)
        ).map((b) => b.id);
        const textMatch = `LOWER(i.title || ' ' || i.ticket_id || ' ' || i.landmark || ' ' || i.building || ' ' || i.category || ' ' || COALESCE(i.category_other, '') || ' ' || i.description) LIKE ? ESCAPE '!'`;
        if (labelMatches.length > 0) {
          where.push(`(${textMatch} OR i.building IN (${labelMatches.map(() => '?').join(', ')}))`);
          params.push(like, ...labelMatches);
        } else {
          where.push(textMatch);
          params.push(like);
        }
      }
      const whereSql = where.join(' AND ');

      const rows = await db
        .prepare(`${ITEM_SELECT_SQL} WHERE ${whereSql} ORDER BY i.created_at DESC, i.id DESC LIMIT ? OFFSET ?`)
        .all<JoinedItemRow>(...params, limit, offset);
      const matchRow = await db
        .prepare(`SELECT COUNT(*) AS cnt FROM items i WHERE ${whereSql}`)
        .get<{ cnt: number | string }>(...params);
      const countRows = await db
        .prepare(
          `SELECT category, COUNT(*) AS cnt FROM items
           WHERE status IN ('unclaimed', 'missing', 'verification_pending', 'claim_approved')
           GROUP BY category`
        )
        .all<{ category: string; cnt: number | string }>();
      const totalRow = await db
        .prepare(`SELECT COUNT(*) AS cnt FROM items WHERE status != 'archived'`)
        .get<{ cnt: number | string }>();

      const viewer = toViewerContext(req.user);
      const categoryCounts: Record<string, number> = {};
      for (const cat of ITEM_CATEGORIES) categoryCounts[cat] = 0;
      for (const r of countRows) categoryCounts[String(r.category)] = Number(r.cnt);
      const matchCount = Number(matchRow?.cnt ?? 0);

      res.json({
        items: rows.map((r) => sanitizeItemForViewer(r, viewer)),
        categoryCounts,
        totalCount: Number(totalRow?.cnt ?? 0),
        matchCount,
        offset,
        limit,
        hasMore: offset + rows.length < matchCount,
      });
    })
  );

  router.get(
    '/items/:idOrTicket',
    asyncHandler(async (req: AuthedRequest, res) => {
      const rawParam = req.params.idOrTicket;
      const uuid = parseUuid(rawParam);
      const row = uuid
        ? await db.prepare(`${ITEM_SELECT_SQL} WHERE i.id = ?`).get<JoinedItemRow>(uuid)
        : await db.prepare(`${ITEM_SELECT_SQL} WHERE UPPER(i.ticket_id) = UPPER(?)`).get<JoinedItemRow>(rawParam);

      if (!row) {
        res.status(404).json({ error: 'Item report not found.' });
        return;
      }

      if (
        row.status === 'archived' &&
        (!req.user || (String(row.user_id) !== req.user.id && req.user.role !== 'moderator'))
      ) {
        res.status(404).json({ error: 'Item report not found.' });
        return;
      }

      const viewer = toViewerContext(req.user);
      const item = sanitizeItemForViewer(row, viewer);

      // "Possible matches": open opposite-type reports in the same category, ranked by
      // building/date/word overlap; topped up with nearby recent listings.
      const matchCandidates = await db
        .prepare(
          `${ITEM_SELECT_SQL}
           WHERE i.id != ? AND i.type != ? AND i.category = ?
             AND i.status IN ('unclaimed', 'missing', 'verification_pending')
           ORDER BY i.created_at DESC
           LIMIT 100`
        )
        .all<JoinedItemRow>(String(row.id), String(row.type), String(row.category));
      const rankedMatches = rankMatches(
        {
          title: String(row.title),
          // A custom "Other" category name (e.g. "Water Bottle") counts as matching words.
          description: `${String(row.description)} ${row.category_other ?? ''}`,
          building: String(row.building),
          eventAt: toIso(row.event_at),
        },
        matchCandidates.map((r) => ({
          row: r,
          title: String(r.title),
          description: `${String(r.description)} ${r.category_other ?? ''}`,
          building: String(r.building),
          eventAt: toIso(r.event_at),
        })),
        4
      ).map((m) => m.item.row);
      const similarRows: JoinedItemRow[] = [...rankedMatches];
      if (similarRows.length < 4) {
        const nearby = await db
          .prepare(
            `${ITEM_SELECT_SQL}
             WHERE i.id != ? AND i.status != 'archived'
             ORDER BY (CASE WHEN i.building = ? THEN 0 ELSE 1 END), i.created_at DESC
             LIMIT 8`
          )
          .all<JoinedItemRow>(String(row.id), String(row.building));
        for (const r of nearby) {
          if (similarRows.length >= 4) break;
          if (!similarRows.some((x) => String(x.id) === String(r.id))) similarRows.push(r);
        }
      }

      let viewerClaim: Record<string, unknown> | null = null;
      let viewerThreadId: string | null = null;
      if (req.user) {
        const claimRow = await db
          .prepare(
            `SELECT id, claim_code, kind, status, handover_pin_encrypted, created_at FROM claims
             WHERE item_id = ? AND claimant_user_id = ? ORDER BY created_at DESC LIMIT 1`
          )
          .get<Record<string, unknown>>(String(row.id), req.user.id);
        if (claimRow) {
          const viewerIsOwner = String(claimRow.kind) === 'ownership_claim';
          const claimId = String(claimRow.id);
          const decryptedPin = viewerIsOwner
            ? decryptHandoverPin(
                claimId,
                req.user.id,
                claimRow.handover_pin_encrypted ? String(claimRow.handover_pin_encrypted) : null
              )
            : null;

          viewerClaim = {
            id: claimId,
            claimCode: String(claimRow.claim_code),
            kind: String(claimRow.kind),
            status: String(claimRow.status),
            handoverPin: getVisibleHandoverPin({
              claimStatus: String(claimRow.status),
              decryptedPin,
              viewerIsOwner,
            }),
          };
        }
        const threadRow = await db
          .prepare(
            'SELECT id FROM conversations WHERE item_id = ? AND (owner_user_id = ? OR finder_user_id = ?) ORDER BY created_at DESC LIMIT 1'
          )
          .get<{ id: string }>(String(row.id), req.user.id, req.user.id);
        viewerThreadId = threadRow ? String(threadRow.id) : null;
      }

      res.json({
        item,
        similarItems: similarRows.map((r) => sanitizeItemForViewer(r, viewer)),
        viewerClaim,
        viewerThreadId,
      });
    })
  );

  router.post(
    '/items',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `item:create:${user.id}`,
          15,
          15 * 60 * 1000,
          'Too many report submissions.'
        ))
      ) {
        return;
      }
      const {
        type,
        title,
        category,
        categoryOther,
        building,
        floor,
        landmark,
        pinX,
        pinY,
        eventAt,
        description,
        distinguishingDetails,
        custody,
        deskLocation,
        handoverNotes,
        idPrintedName,
        securityQuestion,
        photoUrl,
        isPrivacyBlurred,
      } = req.body ?? {};
      if (isFutureEventAt(eventAt)) {
        res.status(400).json({ error: 'The date and time of the event cannot be in the future.' });
        return;
      }

      if (type !== 'lost' && type !== 'found') {
        res.status(400).json({ error: 'Report type must be lost or found.' });
        return;
      }
      if (typeof title !== 'string' || title.trim().length < 2 || title.trim().length > 120) {
        res.status(400).json({ error: 'Item name must be between 2 and 120 characters.' });
        return;
      }
      const categoryCheck = resolveItemCategory(category, categoryOther);
      if (!categoryCheck.ok) {
        res.status(400).json({ error: categoryCheck.error });
        return;
      }
      if (typeof description !== 'string' || description.trim().length < 4 || description.trim().length > 2000) {
        res.status(400).json({ error: 'Description must be between 4 and 2000 characters.' });
        return;
      }

      const locationCheck = resolveItemLocation({ building, floor, pinX, pinY });
      if (!locationCheck.ok) {
        res.status(400).json({ error: locationCheck.error });
        return;
      }
      const bld = locationCheck.building;
      const cleanFloor = locationCheck.floor;
      const cleanLandmark =
        typeof landmark === 'string' && landmark.trim() ? landmark.trim().slice(0, 140) : bld.selectLabel;
      if (bld.code === OTHER_SPOT_CODE && !isValidOtherSpotLandmark(cleanLandmark)) {
        res.status(400).json({ error: OTHER_SPOT_LANDMARK_ERROR });
        return;
      }
      const cleanPinX = locationCheck.pinX;
      const cleanPinY = locationCheck.pinY;
      const cleanCategoryOther = categoryCheck.categoryOther;
      const cleanEventAt =
        typeof eventAt === 'string' && !Number.isNaN(Date.parse(eventAt))
          ? new Date(eventAt).toISOString()
          : new Date().toISOString();

      let cleanCustody: 'with_finder' | 'surrendered' | null = null;
      let cleanDeskLocation: string | null = null;
      let cleanSecQuestion: string | null = null;
      let cleanIdPrintedName: string | null = null;
      let cleanIdMask: string | null = null;

      if (type === 'found') {
        cleanCustody = custody === 'surrendered' ? 'surrendered' : 'with_finder';
        if (cleanCustody === 'surrendered') {
          cleanDeskLocation =
            typeof deskLocation === 'string' && deskLocation.trim()
              ? deskLocation.trim().slice(0, 120)
              : DESK_LOCATIONS[0];
        } else {
          cleanSecQuestion =
            typeof securityQuestion === 'string' && securityQuestion.trim().length >= 5
              ? securityQuestion.trim().slice(0, 240)
              : 'Describe a unique mark, sticker, or item detail not visible in the public photo.';
        }
        if (category === 'IDs & Cards' && typeof idPrintedName === 'string' && idPrintedName.trim()) {
          cleanIdPrintedName = idPrintedName.trim().slice(0, 120);
          cleanIdMask = maskPrintedIdName(cleanIdPrintedName, user.college);
        }
      }

      let cleanPhotoUrl: string | null = null;
      let uploadedFileKey: string | null = null;
      if (typeof photoUrl === 'string' && photoUrl.trim().length > 0) {
        if (!isAllowedMediaUrl(photoUrl)) {
          res.status(400).json({ error: 'Unsupported item image URL.' });
          return;
        }
        const attachCheck = await assertCanAttachMediaUrl({
          user: toViewerContext(user)!,
          mediaUrl: photoUrl,
          entityType: 'item',
        });
        if (!attachCheck.ok) {
          res.status(attachCheck.status).json({ error: attachCheck.error });
          return;
        }
        cleanPhotoUrl = photoUrl;
        uploadedFileKey = attachCheck.fileKey;
      }

      const origStoragePath = deriveStoragePathFromUrl(cleanPhotoUrl, 'originals');
      const prevStoragePath = deriveStoragePathFromUrl(cleanPhotoUrl, 'previews');
      const cleanPreviewUrl = prevStoragePath
        ? `/api/media/preview/${path.basename(prevStoragePath)}`
        : null;

      const baseSeq = await getNextCodeSequence('items', ticketIdPrefix(type), 142);
      const nowIso = new Date().toISOString();
      const autoArchivesAt = new Date(Date.now() + 45 * 86400000).toISOString();
      const status = type === 'found' ? 'unclaimed' : 'missing';
      const shouldBlur = Boolean(isPrivacyBlurred) || category === 'IDs & Cards';
      const newItemId = crypto.randomUUID();
      let ticketId = generateTicketId(type, baseSeq);

      await withTransaction(async () => {
        const insertStmt = db.prepare(
          `INSERT INTO items (
            id, ticket_id, user_id, type, status, title, category, category_other, building, floor, landmark,
            pin_x, pin_y, event_at, description, distinguishing_details, custody,
            desk_location, handover_notes, id_printed_name, id_name_mask, security_question,
            photo_url, preview_photo_url, photo_storage_path, preview_storage_path,
            is_privacy_blurred, auto_archives_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        let created = false;
        for (let attempt = 0; attempt < 25; attempt += 1) {
          ticketId = generateTicketId(type, baseSeq + attempt);
          try {
            await withSavepoint(() => insertStmt.run(
              newItemId,
              ticketId,
              user.id,
              type,
              status,
              title.trim(),
              category,
              cleanCategoryOther,
              bld.id,
              cleanFloor,
              cleanLandmark,
              cleanPinX,
              cleanPinY,
              cleanEventAt,
              description.trim(),
              typeof distinguishingDetails === 'string' && distinguishingDetails.trim()
                ? distinguishingDetails.trim().slice(0, 500)
                : null,
              cleanCustody,
              cleanDeskLocation,
              typeof handoverNotes === 'string' && handoverNotes.trim()
                ? handoverNotes.trim().slice(0, 500)
                : null,
              cleanIdPrintedName,
              cleanIdMask,
              cleanSecQuestion,
              cleanPhotoUrl,
              cleanPreviewUrl,
              origStoragePath,
              prevStoragePath,
              shouldBlur,
              autoArchivesAt,
              nowIso,
              nowIso
            ));
            created = true;
            break;
          } catch (err) {
            if (!isUniqueViolationOn(err, 'ticket_id') || attempt === 24) throw err;
          }
        }
        if (!created) throw new Error('Failed to generate unique ticket ID.');

        if (uploadedFileKey) {
          await markMediaUploadAttached({
            fileKey: uploadedFileKey,
            entityType: 'item',
            entityId: newItemId,
          });
        }

        if (cleanCustody === 'surrendered') {
          await recordCustodyLog({
            itemId: newItemId,
            actorUserId: user.id,
            action: 'surrendered_on_report',
            custodyState: 'surrendered',
            deskLocation: cleanDeskLocation,
            notes: `Initial drop-off logged at ${cleanDeskLocation || DESK_LOCATIONS[0]}.`,
          });
        }

        await recordAuditLog({
          actorUserId: user.id,
          action: 'item_reported',
          entityType: 'item',
          entityId: newItemId,
          metadata: { ticketId, type, building: bld.id, category },
        });
      });

      // Smart match alerts: score open opposite-type reports in the same category by building,
      // date and shared words, then alert only the strongest few (never on category alone).
      try {
        const oppositeType = type === 'found' ? 'lost' : 'found';
        const sinceIso = new Date(Date.now() - 60 * 86400000).toISOString();
        const candidates = await db
          .prepare(
            `SELECT i.id, i.ticket_id, i.title, i.description, i.category_other, i.building, i.event_at, i.user_id,
                    u.notif_smart_alerts AS owner_wants_alerts
             FROM items i
             JOIN profiles u ON u.id = i.user_id
             WHERE i.type = ? AND i.category = ? AND i.status IN ('unclaimed', 'missing', 'verification_pending')
               AND i.user_id != ? AND i.created_at >= ? AND u.is_suspended = false
             ORDER BY i.created_at DESC
             LIMIT 200`
          )
          .all<Record<string, unknown>>(oppositeType, category, user.id, sinceIso);
        const ranked = rankMatches(
          {
            title: String(title ?? ''),
            description: `${String(description ?? '')} ${cleanCategoryOther ?? ''}`,
            building: bld.id,
            eventAt: typeof eventAt === 'string' ? eventAt : nowIso,
          },
          candidates.map((c) => ({
            ticketId: String(c.ticket_id),
            userId: String(c.user_id),
            wantsAlerts: Boolean(c.owner_wants_alerts),
            title: String(c.title),
            description: `${String(c.description)} ${c.category_other ? String(c.category_other) : ''}`,
            building: String(c.building),
            eventAt: toIso(c.event_at),
          }))
        );
        const alerted = new Set<string>();
        for (const { item: match } of ranked) {
          if (!match.wantsAlerts || alerted.has(match.userId)) continue;
          alerted.add(match.userId);
          await createNotification(
            match.userId,
            'smart_match',
            type === 'found' ? `Possible match for your lost ${match.title}` : `Someone may be looking for the ${match.title} you found`,
            `A ${String(title).trim()} (${ticketId}) was just posted in ${category} near ${bld.selectLabel}. It looks similar to your report ${match.ticketId}.`,
            `/items/${ticketId}`
          );
        }
        if (ranked.length > 0 && user.notifSmartAlerts) {
          const best = ranked[0]!.item;
          await createNotification(
            user.id,
            'smart_match',
            ranked.length === 1 ? 'We found a possible match for your report' : `We found ${ranked.length} possible matches for your report`,
            `${best.ticketId} (${best.title}) looks similar to your ${type} report ${ticketId}. Take a look.`,
            `/items/${best.ticketId}`
          );
        }
      } catch (err) {
        // Matching is a convenience; never fail the report because of it.
        console.error('Smart match scan failed:', err instanceof Error ? err.message : 'Unknown error');
      }

      const inserted = await db.prepare(`${ITEM_SELECT_SQL} WHERE i.id = ?`).get<JoinedItemRow>(newItemId);
      res.status(201).json({
        ok: true,
        item: sanitizeItemForViewer(inserted!, toViewerContext(user)),
      });
    })
  );

  router.patch(
    '/items/:id',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `item:update:${user.id}`,
          30,
          15 * 60 * 1000,
          'Too many report update requests.'
        ))
      ) {
        return;
      }
      const itemId = parseUuid(req.params.id);
      if (!itemId) {
        res.status(400).json({ error: 'Invalid item ID.' });
        return;
      }
      const existing = await db.prepare('SELECT * FROM items WHERE id = ?').get<Record<string, unknown>>(itemId);
      if (!existing) {
        res.status(404).json({ error: 'Item report not found.' });
        return;
      }
      if (String(existing.user_id) !== user.id && user.role !== 'moderator') {
        res.status(403).json({ error: 'Only the report author or a moderator can update this post.' });
        return;
      }

      const {
        action,
        custody,
        deskLocation,
        handoverNotes,
        title,
        category,
        categoryOther,
        building,
        floor,
        landmark,
        pinX,
        pinY,
        eventAt,
        description,
        distinguishingDetails,
        idPrintedName,
        securityQuestion,
        photoUrl,
        isPrivacyBlurred,
      } = req.body ?? {};
      if (isFutureEventAt(eventAt)) {
        res.status(400).json({ error: 'The date and time of the event cannot be in the future.' });
        return;
      }
      const nowIso = new Date().toISOString();

      if (action === 'withdraw') {
        if (String(existing.user_id) !== user.id) {
          res.status(403).json({ error: 'Only the person who posted this report can withdraw it.' });
          return;
        }
        if (existing.status === 'claim_approved') {
          res.status(409).json({
            error: 'A handover meetup is already approved. Revoke the approval in Messages before withdrawing this post.',
          });
          return;
        }
        if (existing.status === 'returned' || existing.status === 'closed' || existing.status === 'archived') {
          res.status(409).json({ error: 'This post is already returned, closed, or withdrawn.' });
          return;
        }
        await withTransaction(() =>
          archiveListingAndCloseClaims({ item: existing, actorUserId: user.id, mode: 'withdrawn' })
        );
      } else if (action === 'surrender_to_desk') {
        if (existing.type !== 'found') {
          res.status(400).json({ error: 'Only Found item reports can be surrendered to a Lost & Found Desk.' });
          return;
        }
        if (
          existing.status === 'claim_approved' ||
          existing.status === 'returned' ||
          existing.status === 'closed' ||
          existing.status === 'archived'
        ) {
          res.status(409).json({
            error: 'Cannot change custody while a meetup is approved or after the item is returned or closed.',
          });
          return;
        }
        const nextDesk =
          typeof deskLocation === 'string' && deskLocation.trim()
            ? deskLocation.trim().slice(0, 120)
            : DESK_LOCATIONS[0];
        const nextNotes =
          typeof handoverNotes === 'string' && handoverNotes.trim()
            ? handoverNotes.trim().slice(0, 500)
            : 'Surrendered to the Campus Lost & Found Desk.';

        await withTransaction(async () => {
          await db
            .prepare(
              `UPDATE items SET custody = 'surrendered', desk_location = ?, handover_notes = ?, status = 'unclaimed', updated_at = ? WHERE id = ?`
            )
            .run(nextDesk, nextNotes, nowIso, itemId);
          await recordCustodyLog({
            itemId,
            actorUserId: user.id,
            action: 'surrendered_to_desk',
            custodyState: 'surrendered',
            deskLocation: nextDesk,
            notes: nextNotes,
          });
        });
      } else if (action === 'close_found_myself') {
        if (existing.type !== 'lost') {
          res.status(400).json({ error: 'Only Lost item reports can be closed as found by owner.' });
          return;
        }
        if (
          existing.status === 'claim_approved' ||
          existing.status === 'returned' ||
          existing.status === 'archived'
        ) {
          res.status(409).json({
            error: 'Cannot close this post while a meetup is approved or after it is returned or archived.',
          });
          return;
        }
        await withTransaction(async () => {
          await db.prepare(`UPDATE items SET status = 'closed', updated_at = ? WHERE id = ?`).run(nowIso, itemId);
          await recordAuditLog({
            actorUserId: user.id,
            action: 'lost_report_closed_by_owner',
            entityType: 'item',
            entityId: itemId,
          });
        });
      } else if (action === 'confirm_returned') {
        if (existing.status === 'closed' || existing.status === 'archived') {
          res.status(409).json({ error: 'Cannot mark a closed or archived listing as Returned.' });
          return;
        }
        if (existing.status === 'returned') {
          res.status(409).json({ error: 'This listing is already marked as Returned.' });
          return;
        }
        const activeClaim = await db
          .prepare(`SELECT id, status FROM claims WHERE item_id = ? AND status IN ('approved', 'pending') LIMIT 1`)
          .get<{ id: string; status: string }>(itemId);
        if (activeClaim) {
          res.status(409).json({
            error:
              activeClaim.status === 'approved'
                ? 'This claim uses a 4-digit Handover PIN. Please have the finder enter the owner’s PIN in Messages to confirm return.'
                : 'Resolve pending ownership claims or found-match submissions before marking this listing as Returned.',
          });
          return;
        }
        const purgeAt = new Date(Date.now() + 7 * 86400000).toISOString();
        await withTransaction(async () => {
          const itemUpdate = await db
            .prepare(
              `UPDATE items SET status = 'returned', picked_up_at = COALESCE(picked_up_at, ?), purge_photo_at = ?, updated_at = ? WHERE id = ? AND status NOT IN ('returned', 'closed', 'archived')`
            )
            .run(nowIso, purgeAt, nowIso, itemId);
          if (itemUpdate.changes === 0) {
            throw new Error('Listing status changed concurrently.');
          }
          await recordCustodyLog({
            itemId,
            actorUserId: user.id,
            action: 'confirmed_returned',
            custodyState: existing.custody ? String(existing.custody) : null,
            deskLocation: existing.desk_location ? String(existing.desk_location) : null,
            notes: 'Marked as Returned by post author/moderator.',
          });
        });
      } else {
        if (
          existing.status === 'claim_approved' ||
          existing.status === 'returned' ||
          existing.status === 'closed' ||
          existing.status === 'archived'
        ) {
          res.status(409).json({
            error: 'Locked, returned, closed, or archived listings cannot be edited.',
          });
          return;
        }

        const nextTitle =
          typeof title === 'string' && title.trim().length >= 2 ? title.trim().slice(0, 120) : String(existing.title);
        const categoryCheck =
          category === undefined
            ? resolveItemCategory(
                String(existing.category),
                categoryOther === undefined ? existing.category_other : categoryOther
              )
            : resolveItemCategory(category, categoryOther);
        if (!categoryCheck.ok) {
          res.status(400).json({ error: categoryCheck.error });
          return;
        }
        const nextCategory = categoryCheck.category;
        const nextCategoryOther = categoryCheck.categoryOther;
        const locationChanged = building !== undefined || floor !== undefined || pinX !== undefined || pinY !== undefined;
        let nextBuilding = getBuildingByCodeOrName(String(existing.building)).id;
        let nextFloor: string | null = existing.floor ? String(existing.floor) : null;
        let nextPinX = Number(existing.pin_x);
        let nextPinY = Number(existing.pin_y);
        if (locationChanged) {
          const locationCheck = resolveItemLocation({
            building: building === undefined ? String(existing.building) : building,
            floor: floor === undefined ? existing.floor : floor,
            strictFloor: floor !== undefined,
            pinX: pinX === undefined ? Number(existing.pin_x) : pinX,
            pinY: pinY === undefined ? Number(existing.pin_y) : pinY,
          });
          if (!locationCheck.ok) {
            res.status(400).json({ error: locationCheck.error });
            return;
          }
          nextBuilding = locationCheck.building.id;
          nextFloor = locationCheck.floor;
          nextPinX = locationCheck.pinX;
          nextPinY = locationCheck.pinY;
        }
        const buildingChanged = nextBuilding !== getBuildingByCodeOrName(String(existing.building)).id;
        // An old landmark describes the old building, so it is not carried over to a new one.
        const nextLandmark =
          typeof landmark === 'string' && landmark.trim()
            ? landmark.trim().slice(0, 140)
            : buildingChanged
              ? getBuildingByCodeOrName(nextBuilding).selectLabel
              : String(existing.landmark);
        if (nextBuilding === OTHER_SPOT_CODE && !isValidOtherSpotLandmark(nextLandmark)) {
          res.status(400).json({ error: OTHER_SPOT_LANDMARK_ERROR });
          return;
        }
        const nextEventAt =
          typeof eventAt === 'string' && !Number.isNaN(Date.parse(eventAt))
            ? new Date(eventAt).toISOString()
            : toIso(existing.event_at);
        const nextDescription =
          typeof description === 'string' && description.trim().length >= 4
            ? description.trim().slice(0, 2000)
            : String(existing.description);
        const nextDist =
          distinguishingDetails === null
            ? null
            : typeof distinguishingDetails === 'string'
              ? distinguishingDetails.trim().slice(0, 500) || null
              : existing.distinguishing_details
                ? String(existing.distinguishing_details)
                : null;

        let nextCustody: string | null = existing.custody ? String(existing.custody) : null;
        let nextDeskLocation: string | null = existing.desk_location ? String(existing.desk_location) : null;
        let nextSecurityQuestion: string | null = existing.security_question ? String(existing.security_question) : null;
        let nextIdPrintedName: string | null = existing.id_printed_name ? String(existing.id_printed_name) : null;
        let nextIdMask: string | null = existing.id_name_mask ? String(existing.id_name_mask) : null;

        if (existing.type === 'found') {
          if (custody === 'surrendered' || custody === 'with_finder') {
            nextCustody = custody;
          } else if (!nextCustody) {
            nextCustody = 'with_finder';
          }

          if (nextCustody === 'surrendered') {
            nextDeskLocation =
              typeof deskLocation === 'string' && deskLocation.trim()
                ? deskLocation.trim().slice(0, 120)
                : nextDeskLocation || DESK_LOCATIONS[0];
            nextSecurityQuestion = null;
          } else {
            nextDeskLocation = null;
            nextSecurityQuestion =
              typeof securityQuestion === 'string' && securityQuestion.trim().length >= 5
                ? securityQuestion.trim().slice(0, 240)
                : nextSecurityQuestion ||
                  'Describe a unique mark, sticker, or item detail not visible in the public photo.';
          }

          if (nextCategory === 'IDs & Cards') {
            if (typeof idPrintedName === 'string' && idPrintedName.trim()) {
              nextIdPrintedName = idPrintedName.trim().slice(0, 120);
              nextIdMask = maskPrintedIdName(nextIdPrintedName, user.college);
            }
          } else {
            nextIdPrintedName = null;
            nextIdMask = null;
          }
        }

        const keepsExistingProxyPhoto =
          typeof photoUrl === 'string' &&
          (photoUrl.trim() === `/api/media/item/${itemId}` ||
            photoUrl.trim().startsWith(`/api/media/item/${itemId}?`));

        let nextPhotoUrl: string | null = existing.photo_url ? String(existing.photo_url) : null;
        let nextUploadedFileKey: string | null = null;
        if (photoUrl === null) {
          nextPhotoUrl = null;
        } else if (typeof photoUrl === 'string' && !keepsExistingProxyPhoto) {
          if (!isAllowedMediaUrl(photoUrl)) {
            res.status(400).json({ error: 'Unsupported item image URL.' });
            return;
          }
          const attachCheck = await assertCanAttachMediaUrl({
            user: toViewerContext(user)!,
            mediaUrl: photoUrl,
            entityType: 'item',
            entityId: itemId,
            existingPhotoUrl: existing.photo_url ? String(existing.photo_url) : null,
          });
          if (!attachCheck.ok) {
            res.status(attachCheck.status).json({ error: attachCheck.error });
            return;
          }
          nextPhotoUrl = photoUrl;
          nextUploadedFileKey = attachCheck.fileKey;
        }

        const nextOrigPath =
          photoUrl === null
            ? null
            : nextPhotoUrl === existing.photo_url
              ? (existing.photo_storage_path ? String(existing.photo_storage_path) : null)
              : deriveStoragePathFromUrl(nextPhotoUrl, 'originals');
        const nextPrevPath =
          photoUrl === null
            ? null
            : nextPhotoUrl === existing.photo_url
              ? (existing.preview_storage_path ? String(existing.preview_storage_path) : null)
              : deriveStoragePathFromUrl(nextPhotoUrl, 'previews');
        const nextPreviewUrl =
          nextPrevPath ? `/api/media/preview/${path.basename(nextPrevPath)}` : null;

        const nextBlur =
          nextCategory === 'IDs & Cards'
            ? true
            : typeof isPrivacyBlurred === 'boolean'
              ? isPrivacyBlurred
              : Boolean(existing.is_privacy_blurred);

        let replacementDeletionJobId: string | null = null;
        const oldPhotoUrl = existing.photo_url ? String(existing.photo_url) : null;
        const oldOrigPath = existing.photo_storage_path ? String(existing.photo_storage_path) : null;
        const oldPrevPath = existing.preview_storage_path ? String(existing.preview_storage_path) : null;

        await withTransaction(async () => {
          await db
            .prepare(
              `UPDATE items SET
                title = ?,
                category = ?,
                category_other = ?,
                building = ?,
                floor = ?,
                landmark = ?,
                pin_x = ?,
                pin_y = ?,
                event_at = ?,
                description = ?,
                distinguishing_details = ?,
                custody = ?,
                desk_location = ?,
                id_printed_name = ?,
                id_name_mask = ?,
                security_question = ?,
                photo_url = ?,
                preview_photo_url = ?,
                photo_storage_path = ?,
                preview_storage_path = ?,
                is_privacy_blurred = ?,
                updated_at = ?
               WHERE id = ?`
            )
            .run(
              nextTitle,
              nextCategory,
              nextCategoryOther,
              nextBuilding,
              nextFloor,
              nextLandmark,
              nextPinX,
              nextPinY,
              nextEventAt,
              nextDescription,
              nextDist,
              nextCustody,
              nextDeskLocation,
              nextIdPrintedName,
              nextIdMask,
              nextSecurityQuestion,
              nextPhotoUrl,
              nextPreviewUrl,
              nextOrigPath,
              nextPrevPath,
              nextBlur,
              nowIso,
              itemId
            );

          if (nextUploadedFileKey) {
            await markMediaUploadAttached({
              fileKey: nextUploadedFileKey,
              entityType: 'item',
              entityId: itemId,
            });
          }

          if (oldPhotoUrl && oldPhotoUrl !== nextPhotoUrl && !oldPhotoUrl.startsWith('/assets/')) {
            const oldFileKey = extractFileKeyFromApiUrl(oldPhotoUrl);
            if (oldFileKey) {
              await db
                .prepare(`UPDATE media_uploads SET status = 'purged', purged_at = ? WHERE file_key = ?`)
                .run(nowIso, oldFileKey);
            }
            replacementDeletionJobId = await enqueueMediaDeletionJob({
              entityType: 'item',
              entityId: itemId,
              photoUrl: oldPhotoUrl,
              originalStoragePath: oldOrigPath,
              previewStoragePath: oldPrevPath,
            });
          }
        });

        if (replacementDeletionJobId) {
          await processMediaDeletionJob(replacementDeletionJobId).catch((err) => {
            console.error(
              `Deferred cleanup for replaced item photo ${itemId}:`,
              err instanceof Error ? err.message : 'Purge error'
            );
          });
        }
      }

      const updated = await db.prepare(`${ITEM_SELECT_SQL} WHERE i.id = ?`).get<JoinedItemRow>(itemId);
      res.json({
        ok: true,
        item: sanitizeItemForViewer(updated!, toViewerContext(user)),
      });
    })
  );

  router.post(
    '/items/:id/desk-pickup',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `desk:pickup:${user.id}`,
          10,
          15 * 60 * 1000,
          'Too many desk pickup confirmations.'
        ))
      ) {
        return;
      }
      const itemId = parseUuid(req.params.id);
      if (!itemId) {
        res.status(400).json({ error: 'Invalid item ID.' });
        return;
      }
      const existing = await db.prepare('SELECT * FROM items WHERE id = ?').get<Record<string, unknown>>(itemId);
      if (
        !existing ||
        (existing.status === 'archived' && String(existing.user_id) !== user.id && user.role !== 'moderator')
      ) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }
      if (existing.type !== 'found' || existing.custody !== 'surrendered') {
        res.status(400).json({ error: 'Desk pickup confirmation is only available for items surrendered to a Lost & Found Desk.' });
        return;
      }
      if (
        existing.status === 'returned' ||
        existing.status === 'closed' ||
        existing.status === 'archived' ||
        existing.status === 'claim_approved'
      ) {
        res.status(409).json({ error: 'This item is already locked or marked as picked up / closed.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const purgeAt = new Date(Date.now() + 7 * 86400000).toISOString();
      await withTransaction(async () => {
        await db
          .prepare(
            `UPDATE items SET status = 'returned', picked_up_by_user_id = ?, picked_up_at = ?, purge_photo_at = ?, updated_at = ? WHERE id = ?`
          )
          .run(user.id, nowIso, purgeAt, nowIso, itemId);
        await recordCustodyLog({
          itemId,
          actorUserId: user.id,
          action: 'desk_pickup_confirmed',
          custodyState: 'surrendered',
          deskLocation: existing.desk_location ? String(existing.desk_location) : DESK_LOCATIONS[0],
          notes: `Picked up from Lost & Found Desk by @${user.nickname} • ${user.college}.`,
        });
        await recordAuditLog({
          actorUserId: user.id,
          action: 'desk_pickup_confirmed',
          entityType: 'item',
          entityId: itemId,
        });
      });

      if (String(existing.user_id) !== user.id) {
        await createNotification(
          String(existing.user_id),
          'returned',
          `${String(existing.title)} picked up from Lost & Found Desk`,
          `Picked up by @${user.nickname} • ${user.college}. Thank you for surrendering this item!`,
          `/items/${String(existing.ticket_id)}`
        );
      }

      const updated = await db.prepare(`${ITEM_SELECT_SQL} WHERE i.id = ?`).get<JoinedItemRow>(itemId);
      res.json({
        ok: true,
        item: sanitizeItemForViewer(updated!, toViewerContext(user)),
      });
    })
  );

  router.post(
    '/items/:id/flag',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `flag:listing:${user.id}`,
          10,
          15 * 60 * 1000,
          'Too many moderation reports submitted.'
        ))
      ) {
        return;
      }
      const itemId = parseUuid(req.params.id);
      if (!itemId) {
        res.status(400).json({ error: 'Invalid item ID.' });
        return;
      }
      const item = await db
        .prepare('SELECT id, user_id, status, title, ticket_id FROM items WHERE id = ?')
        .get<{ id: string; user_id: string; status: string; title: string; ticket_id: string }>(itemId);
      if (
        !item ||
        (item.status === 'archived' && String(item.user_id) !== user.id && user.role !== 'moderator')
      ) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }
      const existingOpenFlag = await db
        .prepare(
          `SELECT id FROM moderation_flags
           WHERE target_type = 'listing' AND item_id = ? AND reported_by_user_id = ? AND status = 'open'
           LIMIT 1`
        )
        .get<{ id: string }>(item.id, user.id);
      if (existingOpenFlag) {
        res.status(409).json({ error: 'You already have an open moderation report for this listing.' });
        return;
      }
      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 120)
          : 'Flagged Listing';
      const notes =
        typeof req.body?.notes === 'string' && req.body.notes.trim()
          ? req.body.notes.trim().slice(0, 600)
          : `Flagged ${item.ticket_id} for moderator review.`;
      const baseCodeSeq = await getNextCodeSequence('moderation_flags', listingReportCodePrefix(), 88);
      const nowIso = new Date().toISOString();
      let code = generateListingReportCode(baseCodeSeq);
      const flagId = crypto.randomUUID();

      const insertReportStmt = db.prepare(
        `INSERT INTO moderation_flags (id, report_code, target_type, item_id, reported_by_user_id, reason, notes, status, created_at, updated_at)
         VALUES (?, ?, 'listing', ?, ?, ?, ?, 'open', ?, ?)`
      );

      for (let attempt = 0; attempt < 25; attempt += 1) {
        code = generateListingReportCode(baseCodeSeq + attempt);
        try {
          await withSavepoint(() => insertReportStmt.run(flagId, code, item.id, user.id, reason, notes, nowIso, nowIso));
          break;
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/open_listing_flag|idx_moderation_flags_open_listing/i.test(msg)) {
              res.status(409).json({ error: 'You already have an open moderation report for this listing.' });
              return;
            }
            if (isUniqueViolationOn(err, 'report_code') && attempt < 24) continue;
          }
          throw err;
        }
      }

      await recordAuditLog({
        actorUserId: user.id,
        action: 'listing_flagged',
        entityType: 'moderation_flag',
        entityId: flagId,
        metadata: { reportCode: code, itemId: item.id },
      });

      res.status(201).json({ ok: true, reportCode: code });
    })
  );

  // ── MY REPORTS ───────────────────────────────────────────────────────────────
  router.get(
    '/my-reports',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const rows = await db
        .prepare(`${ITEM_SELECT_SQL} WHERE i.user_id = ? ORDER BY i.created_at DESC`)
        .all<JoinedItemRow>(user.id);
      const items = rows.map((r) => sanitizeItemForViewer(r, toViewerContext(user)));
      res.json({ items });
    })
  );

  // ── CLAIMS & FOUND MATCHES ───────────────────────────────────────────────────
  router.get(
    '/my-claims',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const rows = await db
        .prepare(
          `SELECT
            c.*,
            i.ticket_id,
            i.user_id AS item_poster_id,
            i.title AS item_title,
            i.category AS item_category,
            i.category_other AS item_category_other,
            i.building AS item_building,
            i.landmark AS item_landmark,
            i.photo_url AS item_photo_url,
            i.is_privacy_blurred AS item_is_blurred,
            i.status AS item_status,
            owner_u.nickname AS poster_nickname,
            owner_u.college AS poster_college,
            t.id AS thread_id
           FROM claims c
           JOIN items i ON i.id = c.item_id
           JOIN profiles owner_u ON owner_u.id = i.user_id
           LEFT JOIN conversations t ON t.claim_id = c.id
           WHERE c.claimant_user_id = ?
           ORDER BY c.created_at DESC`
        )
        .all<Record<string, unknown>>(user.id);

      const ownershipClaims: Array<Record<string, unknown>> = [];
      const foundMatches: Array<Record<string, unknown>> = [];
      const history: Array<Record<string, unknown>> = [];
      const viewer = toViewerContext(user);

      for (const r of rows) {
        const claimId = String(r.id);
        const itemId = String(r.item_id);
        const kind = String(r.kind);
        const viewerIsOwner = kind === 'ownership_claim';
        const decryptedPin = viewerIsOwner
          ? decryptHandoverPin(
              claimId,
              user.id,
              r.handover_pin_encrypted ? String(r.handover_pin_encrypted) : null
            )
          : null;

        const bld = getBuildingByCodeOrName(String(r.item_building));
        const itemPhoto = resolveSanitizedMediaVariantUrl({
          itemId,
          itemUserId: String(r.item_poster_id),
          itemStatus: String(r.item_status),
          photoUrl: r.item_photo_url ? String(r.item_photo_url) : null,
          isPrivacyBlurred: Boolean(r.item_is_blurred),
          viewer,
        });

        const dto = {
          id: claimId,
          claimCode: String(r.claim_code),
          itemId,
          ticketId: String(r.ticket_id),
          itemTitle: String(r.item_title),
          itemCategoryLabel: getCategoryDisplayLabel(
            String(r.item_category ?? ''),
            r.item_category_other ? String(r.item_category_other) : null
          ),
          itemBuilding: bld.code,
          itemBuildingLabel: bld.selectLabel,
          itemLandmark: String(r.item_landmark),
          itemPhotoUrl: itemPhoto,
          itemStatus: String(r.item_status),
          posterNickname: String(r.poster_nickname),
          posterCollege: String(r.poster_college),
          kind,
          isOwner: viewerIsOwner,
          status: String(r.status),
          finderVerifiedAt: r.finder_verified_at ? toIso(r.finder_verified_at) : null,
          approvedAt: r.approved_at ? toIso(r.approved_at) : null,
          rejectedAt: r.rejected_at ? toIso(r.rejected_at) : null,
          returnedAt: r.returned_at ? toIso(r.returned_at) : null,
          custody: r.custody ? String(r.custody) : null,
          deskLocation: r.desk_location ? String(r.desk_location) : null,
          handoverPin: getVisibleHandoverPin({
            claimStatus: String(r.status),
            decryptedPin,
            viewerIsOwner,
          }),
          threadId: r.thread_id ? String(r.thread_id) : null,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };

        if (dto.status === 'returned' || dto.status === 'declined' || dto.status === 'not_my_item' || dto.status === 'revoked') {
          history.push(dto);
        } else if (dto.kind === 'ownership_claim') {
          ownershipClaims.push(dto);
        } else {
          foundMatches.push(dto);
        }
      }

      res.json({ ownershipClaims, foundMatches, history });
    })
  );

  router.post(
    '/items/:id/claim',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `claim:create:${user.id}`,
          15,
          15 * 60 * 1000,
          'Too many claim submissions.'
        ))
      ) {
        return;
      }
      const itemId = parseUuid(req.params.id);
      if (!itemId) {
        res.status(400).json({ error: 'Invalid item ID.' });
        return;
      }
      const item = await db.prepare('SELECT * FROM items WHERE id = ?').get<Record<string, unknown>>(itemId);
      if (!item || (item.status === 'archived' && String(item.user_id) !== user.id && user.role !== 'moderator')) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }
      if (item.type !== 'found' || item.custody !== 'with_finder') {
        res.status(400).json({ error: 'Verification claims apply only to found items currently held by a finder.' });
        return;
      }
      if (String(item.user_id) === user.id) {
        res.status(400).json({ error: 'You cannot submit an ownership claim on your own post.' });
        return;
      }
      if (item.status !== 'unclaimed' && item.status !== 'verification_pending') {
        res.status(409).json({ error: 'Claims are currently locked for this item.' });
        return;
      }

      const existingAttempt = await db
        .prepare(`SELECT id FROM claims WHERE item_id = ? AND claimant_user_id = ? AND kind = 'ownership_claim'`)
        .get(itemId, user.id);
      if (existingAttempt) {
        res.status(409).json({ error: '1 verification attempt allowed per item. You already submitted a claim.' });
        return;
      }

      const { securityAnswer, checklistMarksOwn, checklistVerifiedEmail, checklistTruthful, proofPhotoUrl } = req.body ?? {};
      if (typeof securityAnswer !== 'string' || securityAnswer.trim().length < 3 || securityAnswer.trim().length > 1000) {
        res.status(400).json({ error: 'Please answer the finder’s security question (3–1000 characters).' });
        return;
      }
      if (!checklistMarksOwn || !checklistVerifiedEmail || !checklistTruthful) {
        res.status(400).json({ error: 'Please confirm all three Proof-of-Ownership checklist items.' });
        return;
      }

      let cleanProofUrl: string | null = null;
      let proofFileKey: string | null = null;
      if (proofPhotoUrl !== undefined && proofPhotoUrl !== null && proofPhotoUrl !== '') {
        if (!isAllowedMediaUrl(proofPhotoUrl)) {
          res.status(400).json({ error: 'Unsupported proof photo URL.' });
          return;
        }
        const attachCheck = await assertCanAttachMediaUrl({
          user: toViewerContext(user)!,
          mediaUrl: proofPhotoUrl,
          entityType: 'claim',
        });
        if (!attachCheck.ok) {
          res.status(attachCheck.status).json({ error: attachCheck.error });
          return;
        }
        cleanProofUrl = proofPhotoUrl;
        proofFileKey = attachCheck.fileKey;
      }
      const proofStoragePath = deriveStoragePathFromUrl(cleanProofUrl, 'originals');

      const baseClaimSeq = await getNextCodeSequence('claims', claimCodePrefix(), 90);
      const nowIso = new Date().toISOString();
      const claimId = crypto.randomUUID();
      const threadId = crypto.randomUUID();
      let claimCode = generateClaimCode(baseClaimSeq);

      try {
        await withTransaction(async () => {
          const insertClaimStmt = db.prepare(
            `INSERT INTO claims (
              id, claim_code, item_id, claimant_user_id, kind, status, security_answer,
              checklist_marks_own, checklist_verified_email, checklist_truthful,
              proof_photo_url, proof_storage_path, custody, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'ownership_claim', 'pending', ?, true, true, true, ?, ?, 'with_finder', ?, ?)`
          );

          let inserted = false;
          for (let attempt = 0; attempt < 25; attempt += 1) {
            claimCode = generateClaimCode(baseClaimSeq + attempt);
            try {
              await withSavepoint(() => insertClaimStmt.run(
                claimId,
                claimCode,
                itemId,
                user.id,
                securityAnswer.trim(),
                cleanProofUrl,
                proofStoragePath,
                nowIso,
                nowIso
              ));
              inserted = true;
              break;
            } catch (err) {
              if (!isUniqueViolationOn(err, 'claim_code') || attempt === 24) throw err;
            }
          }
          if (!inserted) throw new Error('Failed to create unique claim code.');

          if (proofFileKey) {
            await markMediaUploadAttached({ fileKey: proofFileKey, entityType: 'claim', entityId: claimId });
          }

          await db
            .prepare(`UPDATE items SET status = 'verification_pending', updated_at = ? WHERE id = ? AND status = 'unclaimed'`)
            .run(nowIso, itemId);

          await db
            .prepare(
              `INSERT INTO conversations (id, item_id, claim_id, owner_user_id, finder_user_id, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(threadId, itemId, claimId, user.id, String(item.user_id), nowIso, nowIso);

          await db
            .prepare(
              `INSERT INTO messages (id, conversation_id, sender_user_id, body, is_read, created_at)
               VALUES (?, ?, ?, ?, false, ?)`
            )
            .run(
              crypto.randomUUID(),
              threadId,
              user.id,
              `Verification answer submitted: "${securityAnswer.trim()}"`,
              nowIso
            );

          await recordAuditLog({
            actorUserId: user.id,
            action: 'ownership_claim_submitted',
            entityType: 'claim',
            entityId: claimId,
            metadata: { itemId, claimCode },
          });
        });
      } catch (err) {
        if (isUniqueConstraintError(err) && !isUniqueViolationOn(err, 'claim_code')) {
          res.status(409).json({ error: 'You have already submitted an ownership claim for this item.' });
          return;
        }
        throw err;
      }

      await createNotification(
        String(item.user_id),
        'verification_pending',
        `New ownership claim on ${String(item.title)}`,
        `@${user.nickname} • ${user.college} answered your security question for ${String(item.ticket_id)}. Open Messages to verify or reject the answer; a moderator gives final approval.`,
        '/messages'
      );

      res.status(201).json({ ok: true, claimCode, claimId, threadId });
    })
  );

  router.post(
    '/items/:id/found-match',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `match:create:${user.id}`,
          15,
          15 * 60 * 1000,
          'Too many found-match submissions.'
        ))
      ) {
        return;
      }
      const itemId = parseUuid(req.params.id);
      if (!itemId) {
        res.status(400).json({ error: 'Invalid item ID.' });
        return;
      }
      const item = await db.prepare('SELECT * FROM items WHERE id = ?').get<Record<string, unknown>>(itemId);
      if (!item || (item.status === 'archived' && String(item.user_id) !== user.id && user.role !== 'moderator')) {
        res.status(404).json({ error: 'Lost item report not found.' });
        return;
      }
      if (item.type !== 'lost') {
        res.status(400).json({ error: 'Found-match reports can only be submitted on Lost item posts.' });
        return;
      }
      if (String(item.user_id) === user.id) {
        res.status(403).json({ error: 'You cannot submit a found match on your own lost post.' });
        return;
      }
      if (item.status !== 'missing' && item.status !== 'verification_pending') {
        res.status(409).json({ error: 'This lost item ticket is already resolved or locked.' });
        return;
      }

      const existingMatch = await db
        .prepare(
          `SELECT id FROM claims WHERE item_id = ? AND claimant_user_id = ? AND kind = 'found_match' AND status IN ('pending', 'approved') LIMIT 1`
        )
        .get<{ id: string }>(itemId, user.id);
      if (existingMatch) {
        res.status(409).json({ error: 'You already have an active found-match report on this lost item.' });
        return;
      }

      const { proofPhotoUrl, custody, deskLocation, note } = req.body ?? {};
      if (!isAllowedMediaUrl(proofPhotoUrl)) {
        res.status(400).json({ error: 'Please attach a photo of the recovered item.' });
        return;
      }
      const attachCheck = await assertCanAttachMediaUrl({
        user: toViewerContext(user)!,
        mediaUrl: proofPhotoUrl,
        entityType: 'claim',
      });
      if (!attachCheck.ok) {
        res.status(attachCheck.status).json({ error: attachCheck.error });
        return;
      }
      const proofStoragePath = deriveStoragePathFromUrl(proofPhotoUrl, 'originals');
      const cleanCustody = custody === 'surrendered' ? 'surrendered' : 'with_finder';
      const cleanDesk =
        cleanCustody === 'surrendered'
          ? typeof deskLocation === 'string' && deskLocation.trim()
            ? deskLocation.trim().slice(0, 120)
            : DESK_LOCATIONS[0]
          : null;
      const cleanNote =
        typeof note === 'string' && note.trim()
          ? note.trim().slice(0, 1000)
          : 'I found a matching item on campus.';

      const baseMatchSeq = await getNextCodeSequence('claims', claimCodePrefix(), 90);
      const nowIso = new Date().toISOString();
      const claimId = crypto.randomUUID();
      const threadId = crypto.randomUUID();
      let claimCode = generateClaimCode(baseMatchSeq);

      await withTransaction(async () => {
        const insertMatchStmt = db.prepare(
          `INSERT INTO claims (
            id, claim_code, item_id, claimant_user_id, kind, status, security_answer,
            checklist_marks_own, checklist_verified_email, checklist_truthful,
            proof_photo_url, proof_storage_path, custody, desk_location, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'found_match', 'pending', ?, true, true, true, ?, ?, ?, ?, ?, ?)`
        );

        let inserted = false;
        for (let attempt = 0; attempt < 25; attempt += 1) {
          claimCode = generateClaimCode(baseMatchSeq + attempt);
          try {
            await withSavepoint(() => insertMatchStmt.run(
              claimId,
              claimCode,
              itemId,
              user.id,
              cleanNote,
              proofPhotoUrl,
              proofStoragePath,
              cleanCustody,
              cleanDesk,
              nowIso,
              nowIso
            ));
            inserted = true;
            break;
          } catch (err) {
            if (!isUniqueViolationOn(err, 'claim_code') || attempt === 24) throw err;
          }
        }
        if (!inserted) throw new Error('Failed to create unique found-match claim code.');

        if (attachCheck.fileKey) {
          await markMediaUploadAttached({ fileKey: attachCheck.fileKey, entityType: 'claim', entityId: claimId });
        }

        await db
          .prepare(
            `INSERT INTO conversations (id, item_id, claim_id, owner_user_id, finder_user_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(threadId, itemId, claimId, String(item.user_id), user.id, nowIso, nowIso);

        await db
          .prepare(
            `INSERT INTO messages (id, conversation_id, sender_user_id, body, is_read, created_at)
             VALUES (?, ?, ?, ?, false, ?)`
          )
          .run(crypto.randomUUID(), threadId, user.id, cleanNote, nowIso);

        await recordAuditLog({
          actorUserId: user.id,
          action: 'found_match_submitted',
          entityType: 'claim',
          entityId: claimId,
          metadata: { itemId, claimCode, custody: cleanCustody },
        });
      });

      await createNotification(
        String(item.user_id),
        'smart_match',
        `Someone found a match for ${String(item.title)}!`,
        `@${user.nickname} • ${user.college} submitted a photo match for ${String(item.ticket_id)}.`,
        '/messages'
      );

      res.status(201).json({ ok: true, claimCode, claimId, threadId });
    })
  );

  router.post(
    '/claims/:id/decision',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const claimId = parseUuid(req.params.id);
      if (!claimId) {
        res.status(400).json({ error: 'Invalid claim ID.' });
        return;
      }
      const claim = await db
        .prepare(
          `SELECT c.*, i.user_id AS item_owner_id, i.title AS item_title, i.ticket_id, i.type AS item_type, i.status AS item_status
           FROM claims c JOIN items i ON i.id = c.item_id WHERE c.id = ?`
        )
        .get<Record<string, unknown>>(claimId);

      if (!claim) {
        res.status(404).json({ error: 'Claim not found.' });
        return;
      }
      const { decision } = req.body ?? {};
      const isClaimant = String(claim.claimant_user_id) === user.id;
      const isPoster = String(claim.item_owner_id) === user.id;
      const isModerator = user.role === 'moderator';
      const isOwnershipClaim = String(claim.kind) !== 'found_match';
      // Nobody decides their own claim, whatever their role.
      if (isClaimant) {
        res.status(403).json({ error: 'You cannot approve or reject your own claim.' });
        return;
      }
      if (!isPoster && !isModerator) {
        res.status(403).json({ error: 'Only the item owner or a moderator can decide this claim.' });
        return;
      }
      // A claim on a FOUND post is decided against the finder's own report, so the finder may verify the
      // claimant's answer but final approval comes from a moderator who is neither the finder nor the claimant.
      // On a LOST post the poster is the owner, so the owner approves the finder's match.
      if (decision === 'approve' && isOwnershipClaim && (isPoster || !isModerator)) {
        res.status(403).json({
          error:
            'The finder cannot approve an ownership claim alone. Mark the answer as verified and a PLMahanap moderator will give final approval.',
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const itemId = String(claim.item_id);
      const participants = resolveClaimParticipants(
        String(claim.kind),
        String(claim.item_owner_id),
        String(claim.claimant_user_id)
      );

      if (decision === 'verify') {
        if (!isOwnershipClaim || !isPoster) {
          res.status(403).json({ error: 'Only the finder can verify an ownership claim on their found post.' });
          return;
        }
        if (claim.status !== 'pending') {
          res.status(409).json({ error: 'Only a pending claim can be verified.' });
          return;
        }
        if (claim.finder_verified_at) {
          res.json({ ok: true, status: 'pending', finderVerified: true });
          return;
        }
        const verifyRes = await db
          .prepare(
            `UPDATE claims SET finder_verified_at = ?, finder_verified_by_user_id = ?, updated_at = ?
             WHERE id = ? AND status = 'pending' AND finder_verified_at IS NULL`
          )
          .run(nowIso, user.id, nowIso, claimId);
        if (verifyRes.changes === 0) {
          res.status(409).json({ error: 'This claim state changed concurrently.' });
          return;
        }
        await recordAuditLog({
          actorUserId: user.id,
          action: 'claim_finder_verified',
          entityType: 'claim',
          entityId: claimId,
          metadata: { itemId },
        });
        const mods = await db
          .prepare(`SELECT id FROM profiles WHERE role = 'moderator' AND is_suspended = false AND id NOT IN (?, ?)`)
          .all<{ id: string }>(user.id, String(claim.claimant_user_id));
        for (const m of mods) {
          await createNotification(
            String(m.id),
            'moderation',
            `Claim ready for approval: ${String(claim.ticket_id)}`,
            `The finder verified claim ${String(claim.claim_code)} for ${String(claim.item_title)}. Review and approve or reject it.`,
            '/admin'
          );
        }
        await createNotification(
          String(claim.claimant_user_id),
          'verification_pending',
          `Finder verified your answer for ${String(claim.item_title)}`,
          `A PLMahanap moderator will now review claim ${String(claim.claim_code)} and give final approval.`,
          '/my-claims'
        );
        res.json({ ok: true, status: 'pending', finderVerified: true });
        return;
      }

      if (decision === 'approve') {
        if (claim.item_status === 'returned' || claim.item_status === 'closed' || claim.item_status === 'archived') {
          res.status(409).json({ error: 'This listing is already returned or closed.' });
          return;
        }
        if (claim.status === 'approved' || claim.status === 'returned') {
          res.status(409).json({ error: 'This claim has already been approved or returned.' });
          return;
        }
        if (claim.status !== 'pending' && claim.status !== 'revoked') {
          res.status(409).json({ error: 'Only pending or revoked claims can be approved.' });
          return;
        }
        const otherApproved = await db
          .prepare(`SELECT id FROM claims WHERE item_id = ? AND status = 'approved' AND id != ? LIMIT 1`)
          .get<{ id: string }>(itemId, claimId);
        if (otherApproved || claim.item_status === 'claim_approved') {
          res.status(409).json({ error: 'Another claim is already approved and locked for this listing.' });
          return;
        }

        const pin = String(crypto.randomInt(1000, 10000));
        const pinHash = hashHandoverPin(claimId, pin);
        const pinEncrypted = encryptHandoverPin(claimId, participants.ownerUserId, pin);

        let conflictMessage: string | null = null;
        try {
          await withTransaction(async () => {
            const claimRes = await db
              .prepare(
                `UPDATE claims
                 SET status = 'approved', handover_pin_hash = ?, handover_pin_encrypted = ?, pin_attempts = 0,
                     approved_at = ?, approved_by_user_id = ?, rejected_at = NULL, rejected_by_user_id = NULL, updated_at = ?
                 WHERE id = ? AND status IN ('pending', 'revoked')`
              )
              .run(pinHash, pinEncrypted, nowIso, user.id, nowIso, claimId);
            if (claimRes.changes === 0) {
              conflictMessage = 'This claim state changed concurrently.';
              return;
            }

            const itemRes = await db
              .prepare(
                `UPDATE items SET status = 'claim_approved', updated_at = ?
                 WHERE id = ? AND status NOT IN ('returned', 'closed', 'archived', 'claim_approved')`
              )
              .run(nowIso, itemId);
            if (itemRes.changes === 0) {
              throw Object.assign(new Error('Another claim is already approved or the listing is locked.'), {
                code: '23505',
              });
            }

            await db
              .prepare(
                `INSERT INTO handover_records (
                  id, item_id, claim_id, owner_user_id, finder_user_id, pin_hash, pin_encrypted, attempts_count, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'pending_pin', ?, ?)
                ON CONFLICT (claim_id) DO UPDATE SET
                  owner_user_id = excluded.owner_user_id,
                  finder_user_id = excluded.finder_user_id,
                  pin_hash = excluded.pin_hash,
                  pin_encrypted = excluded.pin_encrypted,
                  attempts_count = 0,
                  status = 'pending_pin',
                  verified_at = NULL,
                  updated_at = excluded.updated_at`
              )
              .run(
                crypto.randomUUID(),
                itemId,
                claimId,
                participants.ownerUserId,
                participants.finderUserId,
                pinHash,
                pinEncrypted,
                nowIso,
                nowIso
              );

            await recordAuditLog({
              actorUserId: user.id,
              action: 'claim_approved_pin_issued',
              entityType: 'claim',
              entityId: claimId,
              metadata: { itemId },
            });
          });
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            res.status(409).json({ error: 'Another claim was approved concurrently for this item.' });
            return;
          }
          throw err;
        }
        if (conflictMessage) {
          res.status(409).json({ error: conflictMessage });
          return;
        }

        if (String(claim.kind) === 'found_match') {
          await createNotification(
            String(claim.claimant_user_id),
            'claim_approved',
            `Match confirmed for ${String(claim.item_title)}`,
            `The owner confirmed your match for ${String(claim.ticket_id)}. Ask the owner for their 4-digit Handover PIN at meetup.`,
            '/messages'
          );
        } else {
          await createNotification(
            String(claim.claimant_user_id),
            'claim_approved',
            `Claim approved for ${String(claim.item_title)}`,
            `Your 4-digit Handover PIN is ready in Messages and My Claims for ${String(claim.ticket_id)}.`,
            '/messages'
          );
          if (String(claim.item_owner_id) !== user.id) {
            await createNotification(
              String(claim.item_owner_id),
              'claim_approved',
              `Claim approved for ${String(claim.item_title)}`,
              `A moderator approved claim ${String(claim.claim_code)}. Meet the owner, then enter their Handover PIN in Messages to mark the item Returned.`,
              '/messages'
            );
          }
        }

        res.json({
          ok: true,
          status: 'approved',
          handoverPin: participants.ownerUserId === user.id ? pin : null,
        });
        return;
      }

      if (decision === 'decline' || decision === 'not_my_item') {
        if (claim.item_status === 'returned' || claim.item_status === 'closed' || claim.item_status === 'archived') {
          res.status(409).json({ error: 'This listing is already returned or closed.' });
          return;
        }
        if (claim.status === 'approved') {
          res.status(409).json({ error: 'Use Revoke Approval to cancel an approved handover meetup.' });
          return;
        }
        if (claim.status !== 'pending' && claim.status !== 'revoked') {
          res.status(409).json({ error: 'This claim has already been decided.' });
          return;
        }
        if (decision === 'not_my_item' && isOwnershipClaim) {
          res.status(400).json({ error: 'Use Reject for an ownership claim.' });
          return;
        }
        const nextStatus = decision === 'not_my_item' ? 'not_my_item' : 'declined';
        await withTransaction(async () => {
          await db
            .prepare(
              `UPDATE claims SET status = ?, handover_pin_hash = NULL, handover_pin_encrypted = NULL, pin_attempts = 0,
                 rejected_at = ?, rejected_by_user_id = ?, updated_at = ? WHERE id = ?`
            )
            .run(nextStatus, nowIso, user.id, nowIso, claimId);
          const otherPending = await db
            .prepare(`SELECT id FROM claims WHERE item_id = ? AND id != ? AND status = 'pending' LIMIT 1`)
            .get<{ id: string }>(itemId, claimId);
          const revertItemStatus =
            claim.item_type === 'lost' ? 'missing' : otherPending ? 'verification_pending' : 'unclaimed';
          await db
            .prepare(`UPDATE items SET status = ?, updated_at = ? WHERE id = ?`)
            .run(revertItemStatus, nowIso, itemId);
          await recordAuditLog({
            actorUserId: user.id,
            action: `claim_${nextStatus}`,
            entityType: 'claim',
            entityId: claimId,
          });
          await createNotification(
            String(claim.claimant_user_id),
            'claim_declined',
            String(claim.kind) === 'found_match'
              ? `Match not confirmed for ${String(claim.item_title)}`
              : `Claim not accepted for ${String(claim.item_title)}`,
            String(claim.kind) === 'found_match'
              ? `The owner says the item you submitted for ${String(claim.ticket_id)} is not theirs. Thank you for helping!`
              : `Your claim for ${String(claim.ticket_id)} was not approved. If you believe this is your item, message the finder or report it to a moderator.`,
            `/items/${String(claim.ticket_id)}`
          );
        });
        res.json({ ok: true, status: nextStatus });
        return;
      }

      if (decision === 'revoke') {
        if (claim.item_status === 'returned' || claim.item_status === 'closed' || claim.item_status === 'archived') {
          res.status(409).json({ error: 'This listing is already returned or closed.' });
          return;
        }
        if (claim.status !== 'approved') {
          res.status(409).json({ error: 'Only an approved handover meetup can be revoked.' });
          return;
        }
        await withTransaction(async () => {
          await db
            .prepare(
              `UPDATE claims SET status = 'revoked', handover_pin_hash = NULL, handover_pin_encrypted = NULL, pin_attempts = 0, updated_at = ? WHERE id = ?`
            )
            .run(nowIso, claimId);
          await db
            .prepare(
              `UPDATE handover_records SET status = 'revoked', pin_hash = NULL, pin_encrypted = NULL, updated_at = ? WHERE claim_id = ?`
            )
            .run(nowIso, claimId);
          const otherPending = await db
            .prepare(`SELECT id FROM claims WHERE item_id = ? AND id != ? AND status = 'pending' LIMIT 1`)
            .get<{ id: string }>(itemId, claimId);
          const revertItemStatus =
            claim.item_type === 'lost' ? 'missing' : otherPending ? 'verification_pending' : 'unclaimed';
          await db
            .prepare(`UPDATE items SET status = ?, updated_at = ? WHERE id = ?`)
            .run(revertItemStatus, nowIso, itemId);
          await recordAuditLog({
            actorUserId: user.id,
            action: 'claim_approval_revoked',
            entityType: 'claim',
            entityId: claimId,
          });
        });
        await createNotification(
          String(claim.claimant_user_id),
          'verification_pending',
          `Handover approval revoked for ${String(claim.item_title)}`,
          `The previous Handover PIN was invalidated and ${String(claim.ticket_id)} has been reopened.`,
          '/messages'
        );
        res.json({ ok: true, status: 'revoked' });
        return;
      }

      res.status(400).json({ error: 'Invalid decision action.' });
    })
  );

  router.post(
    '/claims/:id/complete-return',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const claimId = parseUuid(req.params.id);
      if (!claimId) {
        res.status(400).json({ error: 'Invalid claim ID.' });
        return;
      }
      const claim = await db
        .prepare(
          `SELECT c.*, i.user_id AS item_owner_id, i.title AS item_title, i.ticket_id, i.custody AS item_custody, i.status AS item_status
           FROM claims c JOIN items i ON i.id = c.item_id WHERE c.id = ?`
        )
        .get<Record<string, unknown>>(claimId);

      if (!claim) {
        res.status(404).json({ error: 'Claim not found.' });
        return;
      }
      const participants = resolveClaimParticipants(
        String(claim.kind),
        String(claim.item_owner_id),
        String(claim.claimant_user_id)
      );
      const isClaimant = String(claim.claimant_user_id) === user.id;
      const isPoster = String(claim.item_owner_id) === user.id;
      const isFinder = participants.finderUserId === user.id;
      if (!isClaimant && !isPoster && user.role !== 'moderator') {
        res.status(403).json({ error: 'Unauthorized to complete return for this claim.' });
        return;
      }
      if (claim.status === 'returned' || claim.item_status === 'returned') {
        res.status(409).json({ error: 'This item has already been marked as Returned.' });
        return;
      }
      if (claim.item_status === 'closed' || claim.item_status === 'archived') {
        res.status(409).json({ error: 'This listing is closed or archived and cannot complete handover.' });
        return;
      }
      if (claim.status !== 'approved') {
        res.status(409).json({
          error: 'Only an approved claim with an active 4-digit Handover PIN can complete return.',
        });
        return;
      }

      if (
        !(await enforceRateLimit(
          res,
          `pin-attempt:${claimId}:${user.id}`,
          6,
          15 * 60 * 1000,
          'Too many Handover PIN attempts.'
        ))
      ) {
        return;
      }

      const { handoverPin } = req.body ?? {};
      const hasStoredHash = Boolean(claim.handover_pin_hash);
      const attemptsCount = Number(claim.pin_attempts ?? 0);
      const cleanEntered = typeof handoverPin === 'string' ? handoverPin : '';
      const pinMatched = hasStoredHash
        ? verifyHandoverPinHash(claimId, cleanEntered, String(claim.handover_pin_hash))
        : false;

      const check = validateHandoverPinAttempt({
        hasStoredPinHash: hasStoredHash,
        pinMatched,
        enteredPin: cleanEntered,
        viewerIsFinder: isFinder,
        viewerIsModerator: user.role === 'moderator',
        attemptsCount,
        maxAttempts: 5,
      });

      if (!check.ok) {
        if (check.status === 400 && (isFinder || user.role === 'moderator')) {
          const nowIso = new Date().toISOString();
          await withTransaction(async () => {
            await db
              .prepare(`UPDATE claims SET pin_attempts = pin_attempts + 1, updated_at = ? WHERE id = ? AND status = 'approved'`)
              .run(nowIso, claimId);
            const updatedClaim = await db
              .prepare('SELECT pin_attempts FROM claims WHERE id = ?')
              .get<{ pin_attempts: number }>(claimId);
            const nextAttempts = Number(updatedClaim?.pin_attempts ?? attemptsCount + 1);
            const nextRecordStatus = nextAttempts >= 5 ? 'locked' : 'pending_pin';
            await db
              .prepare('UPDATE handover_records SET attempts_count = ?, status = ?, updated_at = ? WHERE claim_id = ?')
              .run(nextAttempts, nextRecordStatus, nowIso, claimId);
          });
        }
        res.status(check.status).json({ error: check.error });
        return;
      }

      const meta = computeHandoverCompletionMeta({
        kind: String(claim.kind),
        itemPosterId: String(claim.item_owner_id),
        claimantUserId: String(claim.claimant_user_id),
      });

      const itemId = String(claim.item_id);
      let completedConcurrently = false;
      await withTransaction(async () => {
        const claimDone = await db
          .prepare(
            `UPDATE claims SET status = 'returned', handover_pin_hash = NULL, handover_pin_encrypted = NULL, returned_at = ?, updated_at = ?
             WHERE id = ? AND status = 'approved' AND handover_pin_hash IS NOT NULL`
          )
          .run(meta.pickedUpAtIso, meta.pickedUpAtIso, claimId);
        if (claimDone.changes === 0) {
          completedConcurrently = true;
          return;
        }
        await db
          .prepare(
            `UPDATE handover_records SET status = 'completed', pin_hash = NULL, pin_encrypted = NULL, verified_at = ?, updated_at = ? WHERE claim_id = ?`
          )
          .run(meta.pickedUpAtIso, meta.pickedUpAtIso, claimId);
        await db
          .prepare(
            `UPDATE items SET status = 'returned', picked_up_by_user_id = ?, picked_up_at = ?, purge_photo_at = ?, updated_at = ? WHERE id = ?`
          )
          .run(meta.pickedUpByUserId, meta.pickedUpAtIso, meta.purgePhotoAtIso, meta.pickedUpAtIso, itemId);
        await recordCustodyLog({
          itemId,
          actorUserId: user.id,
          action: 'handover_pin_verified_return',
          custodyState: claim.item_custody ? String(claim.item_custody) : 'with_finder',
          deskLocation: claim.desk_location ? String(claim.desk_location) : null,
          notes: '4-digit Handover PIN verified; photo auto-purge scheduled in 7 days.',
        });
        await recordAuditLog({
          actorUserId: user.id,
          action: 'handover_completed',
          entityType: 'claim',
          entityId: claimId,
          metadata: { itemId, purgePhotoAt: meta.purgePhotoAtIso },
        });
      });

      if (completedConcurrently) {
        res.status(409).json({ error: 'This claim was modified or already completed concurrently.' });
        return;
      }

      const peerId = isClaimant ? String(claim.item_owner_id) : String(claim.claimant_user_id);
      await createNotification(
        peerId,
        'returned',
        `${String(claim.item_title)} marked as Returned`,
        `Handover confirmed for ${String(claim.ticket_id)}. Uploaded photos will auto-purge in 7 days.`,
        `/items/${String(claim.ticket_id)}`
      );

      res.json({
        ok: true,
        status: 'returned',
        pickedUpAt: meta.pickedUpAtIso,
        purgePhotoAt: meta.purgePhotoAtIso,
      });
    })
  );

  // ── CONVERSATIONS & MESSAGING ROUTES ─────────────────────────────────────────
  router.get(
    '/threads',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const viewer = toViewerContext(user);
      const rows = await db
        .prepare(
          `SELECT
            t.*,
            i.ticket_id,
            i.title AS item_title,
            i.category AS item_category,
            i.category_other AS item_category_other,
            i.type AS item_type,
            i.building AS item_building,
            i.floor AS item_floor,
            i.landmark AS item_landmark,
            i.photo_url AS item_photo_url,
            i.is_privacy_blurred AS item_is_blurred,
            i.status AS item_status,
            i.user_id AS item_poster_id,
            c.claim_code,
            c.kind AS claim_kind,
            c.status AS claim_status,
            c.finder_verified_at AS claim_finder_verified_at,
            c.security_answer,
            c.proof_photo_url,
            c.custody AS claim_custody,
            c.handover_pin_encrypted,
            ou.nickname AS owner_nickname,
            ou.college AS owner_college,
            fu.nickname AS finder_nickname,
            fu.college AS finder_college,
            (SELECT lm.body FROM messages lm WHERE lm.conversation_id = t.id ORDER BY lm.created_at DESC LIMIT 1) AS last_msg_body,
            (SELECT lm.created_at FROM messages lm WHERE lm.conversation_id = t.id ORDER BY lm.created_at DESC LIMIT 1) AS last_msg_at,
            (SELECT COUNT(*) FROM messages um
              WHERE um.conversation_id = t.id AND um.sender_user_id != ? AND um.is_read = false) AS unread_cnt
           FROM conversations t
           JOIN items i ON i.id = t.item_id
           LEFT JOIN claims c ON c.id = t.claim_id
           JOIN profiles ou ON ou.id = t.owner_user_id
           JOIN profiles fu ON fu.id = t.finder_user_id
           WHERE t.owner_user_id = ? OR t.finder_user_id = ?
           ORDER BY t.updated_at DESC`
        )
        .all<Record<string, unknown>>(user.id, user.id, user.id);

      const threads = rows.map((r) => {
        const convId = String(r.id);
        const itemId = String(r.item_id);
        const itemStatus = String(r.item_status);
        const itemPosterId = String(r.item_poster_id);
        const isUserOwner = String(r.owner_user_id) === user.id;
        const peerNickname = isUserOwner ? String(r.finder_nickname) : String(r.owner_nickname);
        const peerCollege = isUserOwner ? String(r.finder_college) : String(r.owner_college);
        const peerRoleLabel = isUserOwner ? 'Finder' : 'Owner';
        const bld = getBuildingByCodeOrName(String(r.item_building));


        const claimId = r.claim_id ? String(r.claim_id) : null;
        const decryptedPin =
          isUserOwner && claimId
            ? decryptHandoverPin(
                claimId,
                user.id,
                r.handover_pin_encrypted ? String(r.handover_pin_encrypted) : null
              )
            : null;

        const itemPhoto = resolveSanitizedMediaVariantUrl({
          itemId,
          itemUserId: itemPosterId,
          itemStatus,
          photoUrl: r.item_photo_url ? String(r.item_photo_url) : null,
          isPrivacyBlurred: Boolean(r.item_is_blurred),
          viewer,
        });
        const canSeeArchivedProof =
          itemStatus !== 'archived' || itemPosterId === user.id || user.role === 'moderator';

        return {
          id: convId,
          itemId,
          ticketId: String(r.ticket_id),
          itemTitle: String(r.item_title),
          itemCategoryLabel: getCategoryDisplayLabel(
            String(r.item_category ?? ''),
            r.item_category_other ? String(r.item_category_other) : null
          ),
          itemType: String(r.item_type),
          itemLocation: [
            bld.selectLabel + (r.item_floor ? ', ' + String(r.item_floor) : ''),
            getDistinctLandmark(bld.code, r.item_landmark ? String(r.item_landmark) : ''),
          ]
            .filter(Boolean)
            .join(' · '),
          itemPhotoUrl: itemPhoto,
          itemStatus,
          isOwner: isUserOwner,
          isFinder: !isUserOwner,
          // On a LOST post the poster is the owner and confirms the finder's match. On a FOUND post the poster
          // is the finder: they may only verify the answer or reject; a moderator gives final approval.
          canApproveClaim: itemPosterId === user.id && String(r.claim_kind || 'ownership_claim') === 'found_match',
          canVerifyClaim: itemPosterId === user.id && String(r.claim_kind || 'ownership_claim') !== 'found_match',
          finderVerifiedAt: r.claim_finder_verified_at ? toIso(r.claim_finder_verified_at) : null,
          claimId,
          claimCode: r.claim_code ? String(r.claim_code) : null,
          claimKind: r.claim_kind ? String(r.claim_kind) : 'ownership_claim',
          claimStatus: r.claim_status ? String(r.claim_status) : 'pending',
          securityAnswer: r.security_answer ? String(r.security_answer) : null,
          proofPhotoUrl: r.proof_photo_url && canSeeArchivedProof ? String(r.proof_photo_url) : null,
          claimCustody: r.claim_custody ? String(r.claim_custody) : null,
          handoverPin: getVisibleHandoverPin({
            claimStatus: String(r.claim_status || ''),
            decryptedPin,
            viewerIsOwner: isUserOwner,
          }),
          peerNickname,
          peerCollege,
          peerRoleLabel,
          isFlagged: Boolean(r.is_flagged),
          lastMessage: r.last_msg_body != null ? String(r.last_msg_body) : '',
          lastMessageAt: r.last_msg_at != null ? toIso(r.last_msg_at) : toIso(r.updated_at),
          unreadCount: Number(r.unread_cnt ?? 0),
        };
      });

      res.json({ threads });
    })
  );

  router.get(
    '/threads/:id/messages',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const threadId = parseUuid(req.params.id);
      if (!threadId) {
        res.status(400).json({ error: 'Invalid conversation ID.' });
        return;
      }
      const thread = await db
        .prepare('SELECT owner_user_id, finder_user_id, is_flagged FROM conversations WHERE id = ?')
        .get<{ owner_user_id: string; finder_user_id: string; is_flagged: number | boolean }>(threadId);

      if (!thread) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      const isParticipant =
        String(thread.owner_user_id) === user.id || String(thread.finder_user_id) === user.id;
      const canModeratorInspectFlagged = user.role === 'moderator' && Boolean(thread.is_flagged);
      if (!isParticipant && !canModeratorInspectFlagged) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      if (isParticipant) {
        await db
          .prepare('UPDATE messages SET is_read = true WHERE conversation_id = ? AND sender_user_id != ?')
          .run(threadId, user.id);
      }

      const msgs = await db
        .prepare(
          `SELECT m.id, m.sender_user_id, m.body, m.is_read, m.created_at, u.nickname AS sender_nickname
           FROM messages m JOIN profiles u ON u.id = m.sender_user_id
           WHERE m.conversation_id = ? ORDER BY m.created_at ASC`
        )
        .all<Record<string, unknown>>(threadId);

      res.json({
        messages: msgs.map((m) => ({
          id: String(m.id),
          senderUserId: String(m.sender_user_id),
          senderNickname: String(m.sender_nickname),
          isMine: String(m.sender_user_id) === user.id,
          body: String(m.body),
          createdAt: toIso(m.created_at),
        })),
      });
    })
  );

  router.post(
    '/threads/:id/messages',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `msg:send:${user.id}`,
          45,
          5 * 60 * 1000,
          'Messaging rate limit reached.'
        ))
      ) {
        return;
      }
      const threadId = parseUuid(req.params.id);
      if (!threadId) {
        res.status(400).json({ error: 'Invalid conversation ID.' });
        return;
      }
      const thread = await db
        .prepare(
          `SELECT t.id, t.owner_user_id, t.finder_user_id, t.item_id, i.status AS item_status
           FROM conversations t JOIN items i ON i.id = t.item_id WHERE t.id = ?`
        )
        .get<{ id: string; owner_user_id: string; finder_user_id: string; item_id: string; item_status: string }>(threadId);

      if (!thread) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      if (String(thread.owner_user_id) !== user.id && String(thread.finder_user_id) !== user.id) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      if (thread.item_status === 'returned' || thread.item_status === 'closed' || thread.item_status === 'archived') {
        res.status(409).json({ error: 'This item is already marked as resolved. Verification chat is closed.' });
        return;
      }

      const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
      if (!body || body.length > 2000) {
        res.status(400).json({ error: 'Message must be between 1 and 2000 characters.' });
        return;
      }

      const msgId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      await db
        .prepare('INSERT INTO messages (id, conversation_id, sender_user_id, body, is_read, created_at) VALUES (?, ?, ?, ?, false, ?)')
        .run(msgId, threadId, user.id, body, nowIso);

      await db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(nowIso, threadId);

      const peerId = String(thread.owner_user_id) === user.id ? String(thread.finder_user_id) : String(thread.owner_user_id);
      await createNotification(
        peerId,
        'message',
        `New message from @${user.nickname}`,
        body.slice(0, 110),
        '/messages'
      );

      res.status(201).json({
        ok: true,
        message: {
          id: msgId,
          senderUserId: user.id,
          senderNickname: user.nickname,
          isMine: true,
          body,
          createdAt: nowIso,
        },
      });
    })
  );

  router.post(
    '/threads/:id/flag',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (
        !(await enforceRateLimit(
          res,
          `flag:chat:${user.id}`,
          10,
          15 * 60 * 1000,
          'Too many chat moderation reports.'
        ))
      ) {
        return;
      }
      const threadId = parseUuid(req.params.id);
      if (!threadId) {
        res.status(400).json({ error: 'Invalid conversation ID.' });
        return;
      }
      const thread = await db
        .prepare('SELECT id, item_id, owner_user_id, finder_user_id FROM conversations WHERE id = ?')
        .get<{ id: string; item_id: string; owner_user_id: string; finder_user_id: string }>(threadId);

      if (!thread) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      if (String(thread.owner_user_id) !== user.id && String(thread.finder_user_id) !== user.id) {
        res.status(403).json({ error: 'Only conversation participants can flag a chat.' });
        return;
      }

      const existingOpenChatFlag = await db
        .prepare(
          `SELECT id FROM moderation_flags
           WHERE target_type = 'chat' AND conversation_id = ? AND reported_by_user_id = ? AND status = 'open'
           LIMIT 1`
        )
        .get<{ id: string }>(threadId, user.id);
      if (existingOpenChatFlag) {
        res.status(409).json({ error: 'You already have an open moderation report for this conversation.' });
        return;
      }

      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 120)
          : 'Suspicious Behavior / Policy Violation';
      const notes =
        typeof req.body?.notes === 'string' && req.body.notes.trim()
          ? req.body.notes.trim().slice(0, 600)
          : `Flagged by @${user.nickname} • ${user.college} for moderator review.`;

      const nowIso = new Date().toISOString();
      const baseChatSeq = await getNextCodeSequence('moderation_flags', CHAT_FLAG_CODE_PREFIX, 19);
      let code = generateChatFlagCode(baseChatSeq);
      const flagId = crypto.randomUUID();
      const insertChatFlagStmt = db.prepare(
        `INSERT INTO moderation_flags (id, report_code, target_type, item_id, conversation_id, reported_by_user_id, reason, notes, status, created_at, updated_at)
         VALUES (?, ?, 'chat', ?, ?, ?, ?, ?, 'open', ?, ?)`
      );

      await withTransaction(async () => {
        await db
          .prepare(
            `UPDATE conversations SET is_flagged = true, flag_reason = ?, flagged_by_user_id = ?, flag_status = 'open', updated_at = ? WHERE id = ?`
          )
          .run(reason, user.id, nowIso, threadId);

        for (let attempt = 0; attempt < 25; attempt += 1) {
          code = generateChatFlagCode(baseChatSeq + attempt);
          try {
            await withSavepoint(() => insertChatFlagStmt.run(flagId, code, null, threadId, user.id, reason, notes, nowIso, nowIso));
            break;
          } catch (err) {
            if (!isUniqueViolationOn(err, 'report_code') || attempt === 24) throw err;
          }
        }
      });

      await recordAuditLog({
        actorUserId: user.id,
        action: 'chat_flagged',
        entityType: 'moderation_flag',
        entityId: flagId,
        metadata: { reportCode: code, conversationId: threadId },
      });

      const mods = await db.prepare(`SELECT id FROM profiles WHERE role = 'moderator'`).all<{ id: string }>();
      for (const m of mods) {
        await createNotification(String(m.id), 'moderation', `Flagged chat ${code}`, `${reason} — reported by @${user.nickname}.`, '/admin');
      }

      res.status(201).json({ ok: true, reportCode: code });
    })
  );

  // ── NOTIFICATIONS ────────────────────────────────────────────────────────────
  router.get(
    '/notifications',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const rows = await db
        .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
        .all<Record<string, unknown>>(user.id);

      res.json({
        notifications: rows.map((n) => ({
          id: String(n.id),
          kind: String(n.kind),
          title: String(n.title),
          body: String(n.body),
          linkPath: String(n.link_path),
          isRead: Boolean(n.is_read),
          createdAt: toIso(n.created_at),
        })),
      });
    })
  );

  router.post(
    '/notifications/read-all',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      await db.prepare('UPDATE notifications SET is_read = true WHERE user_id = ?').run(req.user!.id);
      res.json({ ok: true });
    })
  );

  router.post(
    '/notifications/:id/read',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const notifId = parseUuid(req.params.id);
      if (!notifId) {
        res.status(400).json({ error: 'Invalid notification ID.' });
        return;
      }
      await db
        .prepare('UPDATE notifications SET is_read = true WHERE id = ? AND user_id = ?')
        .run(notifId, req.user!.id);
      res.json({ ok: true });
    })
  );

  // ── MODERATOR / ADMIN CONSOLE ────────────────────────────────────────────────
  router.get(
    '/admin/overview',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const viewer = toViewerContext(user);

      const itemRows = await db.prepare(`${ITEM_SELECT_SQL} ORDER BY i.created_at DESC LIMIT 500`).all<JoinedItemRow>();
      const items = itemRows.map((r) => sanitizeItemForViewer(r, viewer));

      const userRows = await db
        .prepare('SELECT id, full_name, nickname, email, college, role, is_verified, is_suspended, created_at FROM profiles ORDER BY created_at ASC LIMIT 500')
        .all<Record<string, unknown>>();

      const claimRows = await db.prepare('SELECT id, status FROM claims LIMIT 1000').all<{ id: string; status: string }>();

      const analytics = computePlatformAnalytics(
        items,
        userRows.map((u) => ({ id: String(u.id), college: String(u.college), isVerified: Boolean(u.is_verified) })),
        claimRows.map((c) => ({ id: String(c.id), status: String(c.status) }))
      );

      const modReportsRaw = await db
        .prepare(
          `SELECT
            mr.*,
            ru.nickname AS reporter_nickname,
            ru.college AS reporter_college,
            i.ticket_id,
            i.title AS item_title,
            iu.nickname AS item_author_nickname,
            t.owner_user_id,
            t.finder_user_id
           FROM moderation_flags mr
           JOIN profiles ru ON ru.id = mr.reported_by_user_id
           LEFT JOIN conversations t ON t.id = mr.conversation_id
           LEFT JOIN items i ON i.id = COALESCE(mr.item_id, t.item_id)
           LEFT JOIN profiles iu ON iu.id = i.user_id
           ORDER BY mr.created_at DESC`
        )
        .all<Record<string, unknown>>();

      const moderationReports = await Promise.all(
        modReportsRaw.map(async (mr) => {
          let transcript: Array<{ senderHandle: string; body: string }> = [];
          let reportedUserId: string | null = null;
          if (mr.conversation_id) {
            const msgRows = await db
              .prepare(
                `SELECT m.body, u.id AS sender_id, u.nickname, u.college
                 FROM messages m JOIN profiles u ON u.id = m.sender_user_id
                 WHERE m.conversation_id = ? ORDER BY m.created_at ASC LIMIT 6`
              )
              .all<{ body: string; sender_id: string; nickname: string; college: string }>(String(mr.conversation_id));
            transcript = msgRows.map((m) => ({
              senderHandle: `@${m.nickname} (${m.college})`,
              body: m.body,
            }));
            const nonReporter = msgRows.find((m) => String(m.sender_id) !== String(mr.reported_by_user_id));
            reportedUserId = nonReporter
              ? String(nonReporter.sender_id)
              : String(mr.finder_user_id) !== String(mr.reported_by_user_id)
                ? String(mr.finder_user_id)
                : String(mr.owner_user_id);
          }

          return {
            id: String(mr.id),
            reportCode: String(mr.report_code),
            targetType: String(mr.target_type),
            itemId: mr.item_id ? String(mr.item_id) : null,
            ticketId: mr.ticket_id ? String(mr.ticket_id) : null,
            itemTitle: mr.item_title ? String(mr.item_title) : null,
            itemAuthorNickname: mr.item_author_nickname ? String(mr.item_author_nickname) : null,
            threadId: mr.conversation_id ? String(mr.conversation_id) : null,
            reporterHandle: `@${String(mr.reporter_nickname)} • ${String(mr.reporter_college)}`,
            reason: String(mr.reason),
            notes: String(mr.notes),
            status: String(mr.status),
            transcript,
            reportedUserId,
            createdAt: toIso(mr.created_at),
          };
        })
      );

      const custodyLogsRaw = await db
        .prepare(
          `SELECT cl.*, i.ticket_id, i.title AS item_title, p.nickname AS actor_nickname, p.college AS actor_college
           FROM custody_logs cl
           JOIN items i ON i.id = cl.item_id
           LEFT JOIN profiles p ON p.id = cl.actor_user_id
           ORDER BY cl.created_at DESC LIMIT 40`
        )
        .all<Record<string, unknown>>();

      // Ownership claims on FOUND posts need a moderator's final approval (the finder can only verify).
      const pendingClaimRows = await db
        .prepare(
          `SELECT c.id, c.claim_code, c.security_answer, c.finder_verified_at, c.created_at, c.claimant_user_id,
                  i.ticket_id, i.title AS item_title, i.category, i.category_other, i.security_question, i.custody AS item_custody,
                  i.user_id AS finder_user_id,
                  cu.nickname AS claimant_nickname, cu.college AS claimant_college,
                  fu.nickname AS finder_nickname, fu.college AS finder_college
           FROM claims c
           JOIN items i ON i.id = c.item_id
           JOIN profiles cu ON cu.id = c.claimant_user_id
           JOIN profiles fu ON fu.id = i.user_id
           WHERE c.kind = 'ownership_claim' AND c.status = 'pending'
             AND i.status NOT IN ('returned', 'closed', 'archived', 'claim_approved')
           ORDER BY c.finder_verified_at IS NULL, c.created_at ASC
           LIMIT 100`
        )
        .all<Record<string, unknown>>();
      const pendingClaims = pendingClaimRows.map((c) => ({
        id: String(c.id),
        claimCode: String(c.claim_code),
        ticketId: String(c.ticket_id),
        itemTitle: String(c.item_title),
        itemCategoryLabel: getCategoryDisplayLabel(String(c.category), c.category_other ? String(c.category_other) : null),
        securityQuestion: c.security_question ? String(c.security_question) : null,
        securityAnswer: c.security_answer ? String(c.security_answer) : null,
        custody: c.item_custody ? String(c.item_custody) : null,
        claimantHandle: `@${String(c.claimant_nickname)} • ${String(c.claimant_college)}`,
        finderHandle: `@${String(c.finder_nickname)} • ${String(c.finder_college)}`,
        finderVerifiedAt: c.finder_verified_at ? toIso(c.finder_verified_at) : null,
        // A moderator never decides a claim they are part of.
        canDecide: String(c.claimant_user_id) !== user.id && String(c.finder_user_id) !== user.id,
        createdAt: toIso(c.created_at),
      }));

      let lastMaintenanceRun: Record<string, unknown> | null = null;
      try {
        const metaRow = await db
          .prepare(`SELECT value FROM system_meta WHERE key = 'cron_maintenance_last_run'`)
          .get<{ value: string }>();
        if (metaRow?.value) lastMaintenanceRun = JSON.parse(String(metaRow.value));
      } catch {
        lastMaintenanceRun = null;
      }

      res.json({
        analytics,
        moderationReports,
        pendingClaims,
        lastMaintenanceRun,
        dropOffLogs: items,
        custodyLogs: custodyLogsRaw.map((cl) => ({
          id: String(cl.id),
          itemId: String(cl.item_id),
          ticketId: String(cl.ticket_id),
          itemTitle: String(cl.item_title),
          action: String(cl.action),
          custodyState: cl.custody_state ? String(cl.custody_state) : null,
          deskLocation: cl.desk_location ? String(cl.desk_location) : null,
          notes: cl.notes ? String(cl.notes) : null,
          actorHandle: cl.actor_nickname ? `@${String(cl.actor_nickname)} • ${String(cl.actor_college || '')}` : 'System',
          createdAt: toIso(cl.created_at),
        })),
        users: userRows.map((u) => ({
          id: String(u.id),
          fullName: String(u.full_name),
          nickname: String(u.nickname),
          email: String(u.email),
          college: String(u.college),
          role: String(u.role),
          isVerified: Boolean(u.is_verified),
          isSuspended: Boolean(u.is_suspended),
          createdAt: toIso(u.created_at),
        })),
      });
    })
  );

  router.post(
    '/admin/reports/:id/action',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const reportId = parseUuid(req.params.id);
      if (!reportId) {
        res.status(400).json({ error: 'Invalid report ID.' });
        return;
      }
      const report = await db.prepare('SELECT * FROM moderation_flags WHERE id = ?').get<Record<string, unknown>>(reportId);
      if (!report) {
        res.status(404).json({ error: 'Moderation report not found.' });
        return;
      }

      const { action, targetUserId } = req.body ?? {};
      const nowIso = new Date().toISOString();

      if (action === 'keep_listing') {
        await withTransaction(async () => {
          await db
            .prepare(`UPDATE moderation_flags SET status = 'resolved', resolved_by_user_id = ?, updated_at = ? WHERE id = ?`)
            .run(user.id, nowIso, reportId);
          await recordAuditLog({
            actorUserId: user.id,
            action: 'moderator_keep_listing',
            entityType: 'moderation_flag',
            entityId: reportId,
          });
        });
      } else if (action === 'archive_listing') {
        await withTransaction(async () => {
          await db
            .prepare(`UPDATE moderation_flags SET status = 'archived', resolved_by_user_id = ?, updated_at = ? WHERE id = ?`)
            .run(user.id, nowIso, reportId);
          if (report.item_id) {
            const flaggedItem = await db
              .prepare('SELECT * FROM items WHERE id = ?')
              .get<Record<string, unknown>>(String(report.item_id));
            if (flaggedItem && flaggedItem.status !== 'archived' && flaggedItem.status !== 'returned') {
              await archiveListingAndCloseClaims({
                item: flaggedItem,
                actorUserId: user.id,
                mode: 'moderator',
                reason: report.reason ? `Reported as: ${String(report.reason)}` : null,
              });
            }
          }
          await recordAuditLog({
            actorUserId: user.id,
            action: 'moderator_archive_listing',
            entityType: 'moderation_flag',
            entityId: reportId,
            metadata: { itemId: report.item_id ? String(report.item_id) : null },
          });
        });
      } else if (action === 'dismiss_chat') {
        await withTransaction(async () => {
          await db
            .prepare(`UPDATE moderation_flags SET status = 'dismissed', resolved_by_user_id = ?, updated_at = ? WHERE id = ?`)
            .run(user.id, nowIso, reportId);
          if (report.conversation_id) {
            await db
              .prepare(`UPDATE conversations SET flag_status = 'dismissed', updated_at = ? WHERE id = ?`)
              .run(nowIso, String(report.conversation_id));
          }
          await recordAuditLog({
            actorUserId: user.id,
            action: 'moderator_dismiss_chat_flag',
            entityType: 'moderation_flag',
            entityId: reportId,
          });
        });
      } else if (action === 'suspend_user') {
        const uid = parseUuid(targetUserId);
        if (!uid) {
          res.status(400).json({ error: 'Valid target user ID is required to suspend an account.' });
          return;
        }
        if (uid === user.id) {
          res.status(400).json({ error: 'You cannot suspend your own moderator account.' });
          return;
        }
        const targetUser = await db
          .prepare('SELECT id, role FROM profiles WHERE id = ?')
          .get<{ id: string; role: string }>(uid);
        if (!targetUser) {
          res.status(404).json({ error: 'Target user not found.' });
          return;
        }
        if (targetUser.role === 'moderator') {
          res.status(400).json({ error: 'Moderator accounts cannot be suspended from the report queue.' });
          return;
        }
        await withTransaction(async () => {
          await db.prepare('UPDATE profiles SET is_suspended = true, updated_at = ? WHERE id = ?').run(nowIso, uid);
          await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
          await db
            .prepare(`UPDATE moderation_flags SET status = 'resolved', resolved_by_user_id = ?, updated_at = ? WHERE id = ?`)
            .run(user.id, nowIso, reportId);
          if (report.conversation_id) {
            await db
              .prepare(`UPDATE conversations SET flag_status = 'resolved', updated_at = ? WHERE id = ?`)
              .run(nowIso, String(report.conversation_id));
          }
          await recordAuditLog({
            actorUserId: user.id,
            action: 'moderator_suspend_user_from_report',
            entityType: 'profile',
            entityId: uid,
            metadata: { reportId },
          });
        });
      } else {
        res.status(400).json({ error: 'Unknown moderation action.' });
        return;
      }

      res.json({ ok: true });
    })
  );

  router.post(
    '/admin/items/:id/archive',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const mod = req.user!;
      const itemId = parseUuid(req.params.id);
      if (!itemId) {
        res.status(400).json({ error: 'Invalid item ID.' });
        return;
      }
      const reasonRaw = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      const reason = reasonRaw ? reasonRaw.slice(0, 300) : null;
      const existing = await db.prepare('SELECT * FROM items WHERE id = ?').get<Record<string, unknown>>(itemId);
      if (!existing) {
        res.status(404).json({ error: 'Item report not found.' });
        return;
      }
      if (existing.status === 'archived') {
        res.status(409).json({ error: 'This listing is already archived.' });
        return;
      }
      if (existing.status === 'returned') {
        res.status(409).json({ error: 'Returned listings are kept as a record and cannot be archived.' });
        return;
      }
      await withTransaction(async () => {
        await archiveListingAndCloseClaims({ item: existing, actorUserId: mod.id, mode: 'moderator', reason });
        // Any open reports about this listing are resolved by the archive.
        await db
          .prepare(
            `UPDATE moderation_flags SET status = 'archived', resolved_by_user_id = ?, updated_at = ? WHERE item_id = ? AND status = 'open'`
          )
          .run(mod.id, new Date().toISOString(), itemId);
      });
      res.json({ ok: true, status: 'archived' });
    })
  );

  router.post(
    '/admin/items/:id/restore',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const mod = req.user!;
      const itemId = parseUuid(req.params.id);
      if (!itemId) {
        res.status(400).json({ error: 'Invalid item ID.' });
        return;
      }
      const existing = await db
        .prepare('SELECT id, user_id, type, status, title, ticket_id FROM items WHERE id = ?')
        .get<Record<string, unknown>>(itemId);
      if (!existing) {
        res.status(404).json({ error: 'Item report not found.' });
        return;
      }
      if (existing.status !== 'archived') {
        res.status(409).json({ error: 'Only archived listings can be restored.' });
        return;
      }
      const nowIso = new Date().toISOString();
      const restoredStatus = existing.type === 'found' ? 'unclaimed' : 'missing';
      const autoArchivesAt = new Date(Date.now() + 45 * 86400000).toISOString();
      await withTransaction(async () => {
        await db
          .prepare(`UPDATE items SET status = ?, auto_archives_at = ?, updated_at = ? WHERE id = ? AND status = 'archived'`)
          .run(restoredStatus, autoArchivesAt, nowIso, itemId);
        await recordAuditLog({
          actorUserId: mod.id,
          action: 'moderator_restore_item',
          entityType: 'item',
          entityId: itemId,
        });
        if (String(existing.user_id) !== mod.id) {
          await createNotification(
            String(existing.user_id),
            'listing_restored',
            `Your listing ${String(existing.ticket_id)} is visible again`,
            `A moderator restored "${String(existing.title)}". It is back on Browse for the next 45 days.`,
            `/items/${String(existing.ticket_id)}`
          );
        }
      });
      res.json({ ok: true, status: restoredStatus });
    })
  );

  router.get(
    '/admin/feedback',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const status = req.query.status;
      const filter = status === 'new' || status === 'reviewed' || status === 'resolved' ? status : null;
      const rows = await db
        .prepare(
          `SELECT f.id, f.user_id, f.name, f.email, f.kind, f.subject, f.message, f.page_url, f.status, f.created_at,
                  p.nickname AS user_nickname, p.email AS user_email
           FROM feedback f
           LEFT JOIN profiles p ON p.id = f.user_id
           ${filter ? 'WHERE f.status = ?' : ''}
           ORDER BY f.created_at DESC
           LIMIT 200`
        )
        .all<Record<string, unknown>>(...(filter ? [filter] : []));
      const counts = await db
        .prepare('SELECT status, COUNT(*) AS cnt FROM feedback GROUP BY status')
        .all<{ status: string; cnt: number | string }>();
      const countMap: Record<string, number> = { new: 0, reviewed: 0, resolved: 0 };
      for (const c of counts) countMap[c.status] = Number(c.cnt);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        feedback: rows.map((r) => ({
          id: String(r.id),
          kind: String(r.kind),
          subject: String(r.subject),
          message: String(r.message),
          name: r.name ? String(r.name) : null,
          email: r.email ? String(r.email) : null,
          userNickname: r.user_nickname ? String(r.user_nickname) : null,
          userEmail: r.user_email ? String(r.user_email) : null,
          pagePath: r.page_url ? String(r.page_url) : null,
          status: String(r.status),
          createdAt: toIso(r.created_at),
        })),
        counts: countMap,
      });
    })
  );

  router.post(
    '/admin/feedback/:id/status',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = parseUuid(req.params.id);
      const next = req.body?.status;
      if (!id) {
        res.status(400).json({ error: 'Invalid feedback ID.' });
        return;
      }
      if (next !== 'new' && next !== 'reviewed' && next !== 'resolved') {
        res.status(400).json({ error: 'Status must be new, reviewed or resolved.' });
        return;
      }
      const result = await db
        .prepare('UPDATE feedback SET status = ?, updated_at = ? WHERE id = ?')
        .run(next, new Date().toISOString(), id);
      if (!result.changes) {
        res.status(404).json({ error: 'Feedback not found.' });
        return;
      }
      res.json({ ok: true, status: next });
    })
  );

  router.delete(
    '/admin/feedback/:id',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = parseUuid(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid feedback ID.' });
        return;
      }
      const result = await db.prepare('DELETE FROM feedback WHERE id = ?').run(id);
      if (!result.changes) {
        res.status(404).json({ error: 'Feedback not found.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  router.post(
    '/admin/users/:id/role',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const mod = req.user!;
      const targetId = parseUuid(req.params.id);
      const nextRole = req.body?.role;
      if (!targetId) {
        res.status(400).json({ error: 'Invalid user ID.' });
        return;
      }
      if (nextRole !== 'moderator' && nextRole !== 'student') {
        res.status(400).json({ error: 'Role must be "moderator" or "student".' });
        return;
      }
      if (targetId === mod.id) {
        res.status(400).json({ error: 'You cannot change your own role. Ask another moderator.' });
        return;
      }
      if (
        !(await enforceRateLimit(res, `admin:role:${mod.id}`, 20, 60 * 60 * 1000, 'Too many role changes.'))
      ) {
        return;
      }
      const target = await db
        .prepare('SELECT id, role, is_verified, is_suspended, nickname FROM profiles WHERE id = ?')
        .get<{ id: string; role: string; is_verified: unknown; is_suspended: unknown; nickname: string }>(targetId);
      if (!target) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (target.role === nextRole) {
        res.json({ ok: true, role: nextRole });
        return;
      }
      if (nextRole === 'moderator' && (!target.is_verified || target.is_suspended)) {
        res.status(409).json({ error: 'Only verified, active accounts can become moderators.' });
        return;
      }
      await withTransaction(async () => {
        await db
          .prepare('UPDATE profiles SET role = ?, updated_at = ? WHERE id = ?')
          .run(nextRole, new Date().toISOString(), targetId);
        await recordAuditLog({
          actorUserId: mod.id,
          action: nextRole === 'moderator' ? 'moderator_promote_user' : 'moderator_demote_user',
          entityType: 'profile',
          entityId: targetId,
        });
        await createNotification(
          targetId,
          'role_changed',
          nextRole === 'moderator' ? 'You are now a PLMahanap moderator' : 'Your moderator access was removed',
          nextRole === 'moderator'
            ? `@${mod.nickname} gave you moderator access. Open the Moderator Console to review reports.`
            : `@${mod.nickname} changed your account back to a regular student account.`,
          nextRole === 'moderator' ? '/admin' : '/profile'
        );
      });
      res.json({ ok: true, role: nextRole });
    })
  );

  router.post(
    '/admin/users/:id/toggle-suspend',
    requireModerator,
    asyncHandler(async (req: AuthedRequest, res) => {
      const mod = req.user!;
      const targetId = parseUuid(req.params.id);
      if (!targetId) {
        res.status(400).json({ error: 'Invalid user ID.' });
        return;
      }
      if (targetId === mod.id) {
        res.status(400).json({ error: 'You cannot suspend your own moderator account.' });
        return;
      }
      const target = await db
        .prepare('SELECT id, role, is_suspended FROM profiles WHERE id = ?')
        .get<{ id: string; role: string; is_suspended: number | boolean }>(targetId);
      if (!target) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (target.role === 'moderator') {
        res.status(400).json({ error: 'Moderator accounts cannot be suspended.' });
        return;
      }
      const nextSuspended = !target.is_suspended;
      await withTransaction(async () => {
        await db
          .prepare('UPDATE profiles SET is_suspended = ?, updated_at = ? WHERE id = ?')
          .run(nextSuspended, new Date().toISOString(), targetId);
        if (nextSuspended) {
          await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
        }
        await recordAuditLog({
          actorUserId: mod.id,
          action: nextSuspended ? 'moderator_suspend_user' : 'moderator_unsuspend_user',
          entityType: 'profile',
          entityId: targetId,
        });
      });
      res.json({ ok: true, isSuspended: nextSuspended });
    })
  );

  return router;
}
