import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { getPostgresPoolConfig } from '../server/db.ts';
import { decodeBackup, type BackupSnapshot } from '../server/backup.ts';

/**
 * Restores a PLMahanap backup (downloaded from Supabase → Storage → db-backups).
 *
 *   npm run db:restore -- ./backup-2026-12-13T02-00-00-000Z.json.gz            # dry run: shows counts only
 *   npm run db:restore -- ./backup-....json.gz --apply                          # inserts missing rows
 *
 * It never deletes or overwrites: rows whose primary key already exists are skipped
 * (INSERT ... ON CONFLICT DO NOTHING), and everything runs in one transaction.
 * Needs SUPABASE_DATABASE_URL (session pooler, port 5432) and SUPABASE_DB_CA_CERT.
 */

/** Parents before children so foreign keys are satisfied. Unknown tables go last. */
export const RESTORE_ORDER = [
  'system_meta',
  'schema_migrations',
  'categories',
  'campus_locations',
  'profiles',
  'items',
  'claims',
  'handover_records',
  'conversations',
  'messages',
  'notifications',
  'moderation_flags',
  'custody_logs',
  'audit_logs',
  'media_uploads',
  'media_deletion_jobs',
  'feedback',
];

export function orderTablesForRestore(names: string[]): string[] {
  const known = RESTORE_ORDER.filter((t) => names.includes(t));
  const unknown = names.filter((t) => !RESTORE_ORDER.includes(t)).sort();
  return [...known, ...unknown];
}

function denormalize(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value) && '$base64' in value) {
    return Buffer.from(String((value as { $base64: string }).$base64), 'base64');
  }
  if (value && typeof value === 'object') return JSON.stringify(value);
  return value;
}

export async function restoreSnapshot(
  client: Pick<PoolClient, 'query'>,
  snapshot: BackupSnapshot,
  apply: boolean
): Promise<Array<{ table: string; inBackup: number; inserted: number }>> {
  const report: Array<{ table: string; inBackup: number; inserted: number }> = [];
  const existingTables = new Set(
    (
      await client.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
      )
    ).rows.map((r) => r.table_name)
  );

  await client.query('BEGIN');
  try {
    for (const table of orderTablesForRestore(Object.keys(snapshot.tables))) {
      const rows = snapshot.tables[table] ?? [];
      if (!existingTables.has(table)) {
        console.warn(`Skipping ${table}: table does not exist in the target database.`);
        continue;
      }
      let inserted = 0;
      for (const row of rows) {
        const cols = Object.keys(row).filter((c) => /^[a-z_][a-z0-9_]*$/.test(c));
        if (cols.length === 0) continue;
        const sql = `INSERT INTO public."${table}" (${cols.map((c) => `"${c}"`).join(', ')})
                     VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
                     ON CONFLICT DO NOTHING`;
        const res = await client.query(sql, cols.map((c) => denormalize(row[c])));
        inserted += res.rowCount ?? 0;
      }
      report.push({ table, inBackup: rows.length, inserted });
    }
    await client.query(apply ? 'COMMIT' : 'ROLLBACK');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
  return report;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const apply = args.includes('--apply');
  if (!file) {
    console.error('Usage: npm run db:restore -- <backup-file.json.gz> [--apply]');
    process.exit(2);
  }
  const databaseUrl = process.env.SUPABASE_DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error('SUPABASE_DATABASE_URL is required.');

  const snapshot = decodeBackup(fs.readFileSync(path.resolve(file)));
  console.log(`Backup from ${snapshot.createdAt} with ${Object.keys(snapshot.tables).length} tables.`);
  console.log(apply ? 'APPLY mode: missing rows will be inserted.' : 'Dry run: nothing will be saved. Add --apply to restore.');

  // A copy of the environment keeps the app's full settings check (SMTP, sessions, …) out of the way:
  // restoring only needs the database URL and, for Supabase, SUPABASE_DB_CA_CERT.
  const pool = new Pool({ ...getPostgresPoolConfig(databaseUrl, { ...process.env }), max: 1 });
  try {
    const client = await pool.connect();
    try {
      const report = await restoreSnapshot(client, snapshot, apply);
      console.table(report);
      console.log(apply ? 'Restore committed.' : 'Dry run finished (rolled back).');
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  main().catch((err) => {
    console.error('Restore failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
