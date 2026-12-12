import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { buildPostgresSslConfig } from '../server/db.ts';

export const MIGRATION_ADVISORY_LOCK_KEY = 842105673;

export interface MigrationClientLike {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<{ rows: T[] }>;
}

export async function runMigrationsWithClient(
  client: MigrationClientLike,
  migrationsDir = path.resolve(process.cwd(), 'supabase', 'migrations')
): Promise<{ appliedNow: string[]; skipped: string[] }> {
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  if (files.length === 0) {
    return { appliedNow: [], skipped: [] };
  }

  const appliedNow: string[] = [];
  const skipped: string[] = [];

  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;
      REVOKE ALL ON public.schema_migrations FROM PUBLIC, anon, authenticated;
    `);

    const appliedRes = await client.query<{ version: string }>(
      'SELECT version FROM public.schema_migrations'
    );
    const applied = new Set(appliedRes.rows.map((r) => r.version));

    for (const file of files) {
      const version = file.replace(/\.sql$/, '');
      if (applied.has(version)) {
        skipped.push(file);
        continue;
      }

      const sql = fs.readFileSync(path.resolve(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO public.schema_migrations (version, name) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING`,
          [version, file]
        );
        await client.query('COMMIT');
        appliedNow.push(file);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    }
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY])
      .catch(() => {});
  }

  return { appliedNow, skipped };
}

async function applyMigrations(): Promise<void> {
  const databaseUrl = process.env.SUPABASE_DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('SUPABASE_DATABASE_URL is required to run database migrations.');
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: buildPostgresSslConfig(databaseUrl),
  });

  try {
    const client = await pool.connect();
    try {
      const result = await runMigrationsWithClient(client);
      if (result.appliedNow.length === 0 && result.skipped.length === 0) {
        console.log('No SQL migration files found under supabase/migrations/.');
      } else {
        for (const file of result.skipped) {
          console.log(`Skipping already applied migration: ${file}`);
        }
        for (const file of result.appliedNow) {
          console.log(`Applied ${file} successfully.`);
        }
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  applyMigrations().catch((err) => {
    console.error('Migration failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
