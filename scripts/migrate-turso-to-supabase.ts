/**
 * Non-destructive Turso / SQLite -> Supabase PostgreSQL migration script.
 *
 * - Reads all users, items, claims, threads, messages, notifications, and moderation reports
 *   from Turso HTTP v2 pipeline (if TURSO_DATABASE_URL is set) OR local SQLite fallback (data/plmahanap.db).
 * - Writes a full JSON backup to data/backups/ BEFORE writing to Supabase.
 * - Maps legacy integer IDs deterministically to UUIDs (idempotent re-runs via ON CONFLICT DO NOTHING).
 * - Normalizes old campus building labels to the 16 canonical PLM campus_locations IDs.
 * - Converts any legacy plaintext handover_pin into hashed + AES-256-GCM encrypted records.
 * - NEVER deletes or modifies Turso source data.
 *
 * Usage:
 *   npx tsx scripts/migrate-turso-to-supabase.ts
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { getBuildingByCodeOrName } from '../src/shared/domain.ts';
import { encryptHandoverPin, hashHandoverPin } from '../server/crypto.ts';
import { buildPostgresSslConfig } from '../server/db.ts';
import { resolveClaimParticipants } from '../src/shared/handover.ts';

function deterministicUuid(namespace: string, legacyId: unknown): string {
  const hash = crypto
    .createHash('sha256')
    .update(`plmahanap-migration:${namespace}:${String(legacyId)}`, 'utf8')
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function queryTursoHttp(
  url: string,
  token: string,
  sql: string
): Promise<Array<Record<string, unknown>>> {
  const httpUrl = url.replace(/^libsql:\/\//, 'https://').replace(/\/+$/, '');
  const resp = await fetch(`${httpUrl}/v2/pipeline`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      requests: [{ type: 'execute', stmt: { sql } }, { type: 'close' }],
    }),
  });
  if (!resp.ok) {
    throw new Error(`Turso HTTP pipeline failed (${resp.status}): ${await resp.text()}`);
  }
  const json = (await resp.json()) as {
    results: Array<{
      type: string;
      response?: {
        result?: {
          cols: Array<{ name: string }>;
          rows: Array<Array<{ type: string; value?: unknown }>>;
        };
      };
      error?: { message: string };
    }>;
  };
  const first = json.results[0];
  if (first.type === 'error') {
    throw new Error(`Turso query error: ${first.error?.message || 'Unknown error'}`);
  }
  const result = first.response?.result;
  if (!result) return [];
  const cols = result.cols.map((c) => c.name);
  return result.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    cols.forEach((col, i) => {
      const cell = row[i];
      obj[col] = cell && cell.type !== 'null' ? cell.value ?? null : null;
    });
    return obj;
  });
}

async function readLegacyTables(): Promise<{
  source: string;
  users: Array<Record<string, unknown>>;
  items: Array<Record<string, unknown>>;
  claims: Array<Record<string, unknown>>;
  threads: Array<Record<string, unknown>>;
  messages: Array<Record<string, unknown>>;
  notifications: Array<Record<string, unknown>>;
  moderationReports: Array<Record<string, unknown>>;
}> {
  const tursoUrl = process.env.TURSO_DATABASE_URL?.trim();
  const tursoToken = process.env.TURSO_AUTH_TOKEN?.trim();

  if (tursoUrl && tursoToken) {
    const [users, items, claims, threads, messages, notifications, moderationReports] = await Promise.all([
      queryTursoHttp(tursoUrl, tursoToken, 'SELECT * FROM users ORDER BY id ASC'),
      queryTursoHttp(tursoUrl, tursoToken, 'SELECT * FROM items ORDER BY id ASC'),
      queryTursoHttp(tursoUrl, tursoToken, 'SELECT * FROM claims ORDER BY id ASC'),
      queryTursoHttp(tursoUrl, tursoToken, 'SELECT * FROM threads ORDER BY id ASC'),
      queryTursoHttp(tursoUrl, tursoToken, 'SELECT * FROM messages ORDER BY id ASC'),
      queryTursoHttp(tursoUrl, tursoToken, 'SELECT * FROM notifications ORDER BY id ASC'),
      queryTursoHttp(tursoUrl, tursoToken, 'SELECT * FROM moderation_reports ORDER BY id ASC'),
    ]);
    return { source: 'turso', users, items, claims, threads, messages, notifications, moderationReports };
  }

  const sqlitePath = path.resolve(process.cwd(), 'data', 'plmahanap.db');
  if (!fs.existsSync(sqlitePath)) {
    throw new Error('Neither TURSO_DATABASE_URL/TURSO_AUTH_TOKEN nor local data/plmahanap.db was found.');
  }
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
  return {
    source: 'sqlite',
    users: sqlite.prepare('SELECT * FROM users ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    items: sqlite.prepare('SELECT * FROM items ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    claims: sqlite.prepare('SELECT * FROM claims ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    threads: sqlite.prepare('SELECT * FROM threads ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    messages: sqlite.prepare('SELECT * FROM messages ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    notifications: sqlite.prepare('SELECT * FROM notifications ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    moderationReports: sqlite.prepare('SELECT * FROM moderation_reports ORDER BY id ASC').all() as Array<Record<string, unknown>>,
  };
}

async function run(): Promise<void> {
  const supabaseDbUrl = process.env.SUPABASE_DATABASE_URL?.trim();
  if (!supabaseDbUrl) {
    throw new Error('SUPABASE_DATABASE_URL must be set to migrate into Supabase PostgreSQL.');
  }

  console.log('1. Reading legacy database (read-only)...');
  const legacy = await readLegacyTables();
  console.log(
    `Loaded from ${legacy.source}: ${legacy.users.length} users, ${legacy.items.length} items, ${legacy.claims.length} claims, ${legacy.threads.length} threads, ${legacy.messages.length} messages, ${legacy.notifications.length} notifications, ${legacy.moderationReports.length} reports.`
  );

  const backupDir = path.resolve(process.cwd(), 'data', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.resolve(backupDir, `turso-backup-${Date.now()}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(legacy, null, 2));
  console.log(`2. Full source backup written to ${backupFile}`);

  const pool = new Pool({
    connectionString: supabaseDbUrl,
    ssl: buildPostgresSslConfig(supabaseDbUrl),
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    for (const u of legacy.users) {
      const uid = deterministicUuid('profile', u.id);
      await client.query(
        `INSERT INTO public.profiles (
          id, full_name, nickname, email, college, avatar_url, password_hash, role,
          is_verified, is_suspended, preferred_contact, notif_claim_updates, notif_smart_alerts,
          created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
        ON CONFLICT (email) DO NOTHING`,
        [
          uid,
          String(u.full_name),
          String(u.nickname),
          String(u.email).toLowerCase(),
          String(u.college),
          String(u.avatar_url || '/assets/images/avatar-maki.jpg'),
          String(u.password_hash),
          u.role === 'moderator' ? 'moderator' : 'student',
          Boolean(u.is_verified),
          Boolean(u.is_suspended),
          String(u.preferred_contact || 'PLM Email & In-App Alerts'),
          Boolean(u.notif_claim_updates ?? true),
          Boolean(u.notif_smart_alerts ?? true),
          String(u.created_at),
        ]
      );
    }

    for (const i of legacy.items) {
      const itemId = deterministicUuid('item', i.id);
      const userId = deterministicUuid('profile', i.user_id);
      const pickedBy = i.picked_up_by_user_id ? deterministicUuid('profile', i.picked_up_by_user_id) : null;
      const bld = getBuildingByCodeOrName(String(i.building || 'GV'));

      await client.query(
        `INSERT INTO public.items (
          id, ticket_id, user_id, type, status, title, category, building, floor, landmark,
          pin_x, pin_y, event_at, description, distinguishing_details, custody,
          desk_location, handover_notes, id_printed_name, id_name_mask, security_question,
          photo_url, is_privacy_blurred, auto_archives_at, purge_photo_at,
          picked_up_by_user_id, picked_up_at, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
          $11, $12, $13, $14, $15, $16,
          $17, $18, $19, $20, $21,
          $22, $23, $24, $25,
          $26, $27, $28, $29
        ) ON CONFLICT (ticket_id) DO NOTHING`,
        [
          itemId,
          String(i.ticket_id),
          userId,
          String(i.type),
          String(i.status),
          String(i.title),
          String(i.category),
          bld.id,
          i.floor ? String(i.floor) : null,
          String(i.landmark),
          Number(i.pin_x ?? bld.pinX),
          Number(i.pin_y ?? bld.pinY),
          String(i.event_at),
          String(i.description),
          i.distinguishing_details ? String(i.distinguishing_details) : null,
          i.custody ? String(i.custody) : null,
          i.desk_location ? String(i.desk_location) : null,
          i.handover_notes ? String(i.handover_notes) : null,
          i.id_printed_name ? String(i.id_printed_name) : null,
          i.id_name_mask ? String(i.id_name_mask) : null,
          i.security_question ? String(i.security_question) : null,
          i.photo_url ? String(i.photo_url) : null,
          Boolean(i.is_privacy_blurred),
          String(i.auto_archives_at),
          i.purge_photo_at ? String(i.purge_photo_at) : null,
          pickedBy,
          i.picked_up_at ? String(i.picked_up_at) : null,
          String(i.created_at),
          String(i.updated_at),
        ]
      );
    }

    const itemByLegacyId = new Map(legacy.items.map((it) => [String(it.id), it]));

    for (const c of legacy.claims) {
      const claimId = deterministicUuid('claim', c.id);
      const itemId = deterministicUuid('item', c.item_id);
      const claimantId = deterministicUuid('profile', c.claimant_user_id);
      const parentItem = itemByLegacyId.get(String(c.item_id));
      const posterId = deterministicUuid('profile', parentItem?.user_id ?? c.claimant_user_id);
      const participants = resolveClaimParticipants(String(c.kind), posterId, claimantId);

      const rawPin = c.handover_pin ? String(c.handover_pin).trim() : null;
      const pinHash = rawPin && /^\d{4}$/.test(rawPin) ? hashHandoverPin(claimId, rawPin) : null;
      const pinEnc = rawPin && /^\d{4}$/.test(rawPin) ? encryptHandoverPin(claimId, participants.ownerUserId, rawPin) : null;

      await client.query(
        `INSERT INTO public.claims (
          id, claim_code, item_id, claimant_user_id, kind, status, security_answer,
          checklist_marks_own, checklist_verified_email, checklist_truthful,
          proof_photo_url, custody, desk_location, handover_pin_hash, handover_pin_encrypted,
          created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
        ON CONFLICT (claim_code) DO NOTHING`,
        [
          claimId,
          String(c.claim_code),
          itemId,
          claimantId,
          String(c.kind),
          String(c.status),
          String(c.security_answer),
          Boolean(c.checklist_marks_own),
          Boolean(c.checklist_verified_email),
          Boolean(c.checklist_truthful),
          c.proof_photo_url ? String(c.proof_photo_url) : null,
          c.custody ? String(c.custody) : null,
          c.desk_location ? String(c.desk_location) : null,
          pinHash,
          pinEnc,
          String(c.created_at),
          String(c.updated_at),
        ]
      );

      if (c.status === 'approved' || c.status === 'returned') {
        await client.query(
          `INSERT INTO public.handover_records (
            id, item_id, claim_id, owner_user_id, finder_user_id, pin_hash, pin_encrypted, status, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT (claim_id) DO NOTHING`,
          [
            deterministicUuid('handover', c.id),
            itemId,
            claimId,
            participants.ownerUserId,
            participants.finderUserId,
            pinHash,
            pinEnc,
            c.status === 'returned' ? 'completed' : 'pending_pin',
            String(c.created_at),
            String(c.updated_at),
          ]
        );
      }
    }

    for (const t of legacy.threads) {
      await client.query(
        `INSERT INTO public.conversations (
          id, item_id, claim_id, owner_user_id, finder_user_id, is_flagged, flag_reason, flagged_by_user_id, flag_status, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (id) DO NOTHING`,
        [
          deterministicUuid('thread', t.id),
          deterministicUuid('item', t.item_id),
          t.claim_id ? deterministicUuid('claim', t.claim_id) : null,
          deterministicUuid('profile', t.owner_user_id),
          deterministicUuid('profile', t.finder_user_id),
          Boolean(t.is_flagged),
          t.flag_reason ? String(t.flag_reason) : null,
          t.flagged_by_user_id ? deterministicUuid('profile', t.flagged_by_user_id) : null,
          String(t.flag_status || 'none'),
          String(t.created_at),
          String(t.updated_at),
        ]
      );
    }

    for (const m of legacy.messages) {
      await client.query(
        `INSERT INTO public.messages (id, conversation_id, sender_user_id, body, is_read, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [
          deterministicUuid('message', m.id),
          deterministicUuid('thread', m.thread_id),
          deterministicUuid('profile', m.sender_user_id),
          String(m.body),
          Boolean(m.is_read),
          String(m.created_at),
        ]
      );
    }

    for (const n of legacy.notifications) {
      await client.query(
        `INSERT INTO public.notifications (id, user_id, kind, title, body, link_path, is_read, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO NOTHING`,
        [
          deterministicUuid('notification', n.id),
          deterministicUuid('profile', n.user_id),
          String(n.kind),
          String(n.title),
          String(n.body),
          String(n.link_path || '/browse'),
          Boolean(n.is_read),
          String(n.created_at),
        ]
      );
    }

    for (const mr of legacy.moderationReports) {
      await client.query(
        `INSERT INTO public.moderation_flags (
          id, report_code, target_type, item_id, conversation_id, reported_by_user_id, reason, notes, status, resolved_by_user_id, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT (report_code) DO NOTHING`,
        [
          deterministicUuid('modflag', mr.id),
          String(mr.report_code),
          String(mr.target_type),
          mr.item_id ? deterministicUuid('item', mr.item_id) : null,
          mr.thread_id ? deterministicUuid('thread', mr.thread_id) : null,
          deterministicUuid('profile', mr.reported_by_user_id),
          String(mr.reason),
          String(mr.notes),
          String(mr.status || 'open'),
          mr.resolved_by_user_id ? deterministicUuid('profile', mr.resolved_by_user_id) : null,
          String(mr.created_at),
          String(mr.updated_at),
        ]
      );
    }

    await client.query(
      `INSERT INTO public.audit_logs (id, action, entity_type, metadata, created_at)
       VALUES ($1, 'turso_to_supabase_migration', 'system', $2::jsonb, NOW())`,
      [
        crypto.randomUUID(),
        JSON.stringify({
          source: legacy.source,
          users: legacy.users.length,
          items: legacy.items.length,
          claims: legacy.claims.length,
        }),
      ]
    );

    await client.query('COMMIT');
    console.log('3. Migration committed cleanly to Supabase PostgreSQL. Source Turso/SQLite data left untouched.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
