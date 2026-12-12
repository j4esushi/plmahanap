import { gunzipSync, gzipSync } from 'node:zlib';
import { db, isPostgresActive } from './db.ts';
import { getSupabaseAdmin } from './supabase.ts';

/**
 * Weekly logical backup of the app's tables into a private Supabase Storage bucket.
 *
 * It runs from the daily cron (see /api/cron/maintenance): when the newest backup is older
 * than BACKUP_INTERVAL_MS a new gzipped JSON snapshot is written, and snapshots older than
 * BACKUP_RETENTION_DAYS are deleted. Restore with `npm run db:restore -- <file>`.
 *
 * This guards against mistakes (bad deletes, bad migrations). It is not a copy outside
 * Supabase: also download a snapshot now and then from Supabase → Storage → db-backups.
 */

export const BACKUP_BUCKET = 'db-backups';
export const BACKUP_INTERVAL_MS = 6.5 * 24 * 60 * 60 * 1000;
export const BACKUP_RETENTION_DAYS = 30;
export const BACKUP_FORMAT_VERSION = 1;

/** Short-lived or secret-bearing tables that are not worth restoring. */
const EXCLUDED_TABLES = new Set(['sessions', 'otp_codes', 'rate_limits', 'maintenance_locks']);

export interface BackupSnapshot {
  format: 'plmahanap-backup';
  version: number;
  createdAt: string;
  tables: Record<string, Array<Record<string, unknown>>>;
}

function normalizeValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) return { $base64: value.toString('base64') };
  return value;
}

export async function createBackupSnapshot(now = new Date()): Promise<BackupSnapshot> {
  const tableRows = await db
    .prepare(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`
    )
    .all<{ table_name: string }>();

  const tables: BackupSnapshot['tables'] = {};
  for (const { table_name: name } of tableRows) {
    if (EXCLUDED_TABLES.has(name) || !/^[a-z_][a-z0-9_]*$/.test(name)) continue;
    const rows = await db.prepare(`SELECT * FROM public."${name}"`).all<Record<string, unknown>>();
    tables[name] = rows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) out[k] = normalizeValue(v);
      return out;
    });
  }
  return { format: 'plmahanap-backup', version: BACKUP_FORMAT_VERSION, createdAt: now.toISOString(), tables };
}

export function encodeBackup(snapshot: BackupSnapshot): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(snapshot), 'utf8'), { level: 9 });
}

export function decodeBackup(buf: Buffer): BackupSnapshot {
  const parsed = JSON.parse(gunzipSync(buf).toString('utf8')) as BackupSnapshot;
  if (parsed?.format !== 'plmahanap-backup' || typeof parsed.tables !== 'object') {
    throw new Error('Not a PLMahanap backup file.');
  }
  if (parsed.version > BACKUP_FORMAT_VERSION) {
    throw new Error(`Backup format v${parsed.version} is newer than this tool understands.`);
  }
  return parsed;
}

export function backupFileName(date: Date): string {
  return `backup-${date.toISOString().replace(/[:.]/g, '-')}.json.gz`;
}

/** Parses the timestamp back out of a backup file name (null for anything else). */
export function parseBackupFileDate(name: string): Date | null {
  const m = /^backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json\.gz$/.exec(name);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface BackupRunResult {
  ran: boolean;
  reason?: string;
  file?: string;
  bytes?: number;
  rowCount?: number;
  deletedOld?: number;
}

export async function runBackupIfDue(options: { force?: boolean; now?: Date } = {}): Promise<BackupRunResult> {
  const now = options.now ?? new Date();
  const admin = getSupabaseAdmin();
  if (!admin || !isPostgresActive()) {
    return { ran: false, reason: 'Backups run only against Supabase PostgreSQL.' };
  }
  const storage = admin.storage;

  const { data: bucket } = await storage.getBucket(BACKUP_BUCKET);
  if (!bucket) {
    const created = await storage.createBucket(BACKUP_BUCKET, { public: false, fileSizeLimit: 50 * 1024 * 1024 });
    if (created.error && !/already exists/i.test(created.error.message)) {
      throw new Error(`Could not create backup bucket: ${created.error.message}`);
    }
  } else if (bucket.public) {
    throw new Error(`Backup bucket '${BACKUP_BUCKET}' is public. Make it private in Supabase → Storage.`);
  }

  const listed = await storage.from(BACKUP_BUCKET).list('', { limit: 1000, sortBy: { column: 'name', order: 'desc' } });
  if (listed.error) throw new Error(`Could not list backups: ${listed.error.message}`);
  const existing = (listed.data ?? [])
    .map((f) => ({ name: f.name, date: parseBackupFileDate(f.name) }))
    .filter((f): f is { name: string; date: Date } => f.date !== null)
    .sort((a, b) => b.date.getTime() - a.date.getTime());

  const newest = existing[0];
  if (!options.force && newest && now.getTime() - newest.date.getTime() < BACKUP_INTERVAL_MS) {
    return { ran: false, reason: `Latest backup ${newest.name} is recent.` };
  }

  const snapshot = await createBackupSnapshot(now);
  const body = encodeBackup(snapshot);
  const file = backupFileName(now);
  const uploaded = await storage.from(BACKUP_BUCKET).upload(file, body, {
    contentType: 'application/gzip',
    upsert: false,
  });
  if (uploaded.error) throw new Error(`Could not upload backup: ${uploaded.error.message}`);

  const cutoff = now.getTime() - BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const expired = existing.filter((f) => f.date.getTime() < cutoff).map((f) => f.name);
  if (expired.length > 0) {
    const removed = await storage.from(BACKUP_BUCKET).remove(expired);
    if (removed.error) console.error('Old backup cleanup failed:', removed.error.message);
  }

  return {
    ran: true,
    file,
    bytes: body.length,
    rowCount: Object.values(snapshot.tables).reduce((n, rows) => n + rows.length, 0),
    deletedOld: expired.length,
  };
}
