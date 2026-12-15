import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { Pool, type PoolClient } from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getEnv, isProductionRuntime, resolvePgSslCaCert } from './env.ts';
import {
  DATA_DIR,
  UPLOAD_DIR,
  collectStorageDeletionCandidates,
  deleteStoredMediaObject,
} from './storage.ts';
import {
  ITEM_CATEGORIES,
  PLM_BUILDINGS,
  getBuildingByCodeOrName,
  getCategoryDisplayLabel,
} from '../src/shared/domain.ts';
import type { PublicItemDTO } from '../src/shared/filters.ts';

export { DATA_DIR, UPLOAD_DIR };
export const DB_PATH = path.resolve(DATA_DIR, 'plmahanap.db');

interface LocalSqliteLike {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...args: SQLInputValue[]): unknown;
    all(...args: SQLInputValue[]): unknown[];
    run(...args: SQLInputValue[]): { lastInsertRowid: number | bigint; changes: number | bigint };
  };
}

let pgPool: Pool | null = null;
let localSqlite: LocalSqliteLike | null = null;
let connectionPromise: Promise<void> | null = null;

type TxContext = (
  | { dialect: 'postgres'; client: PoolClient }
  | { dialect: 'sqlite'; sqlite: LocalSqliteLike }
) & { afterCommit: Array<() => void> };

const txStorage = new AsyncLocalStorage<TxContext>();

/**
 * Runs `fn` once the surrounding transaction has committed (or immediately when not in one).
 * Callbacks are dropped if the transaction rolls back, and they run outside the transaction's
 * async context, so any queries they start use the pool rather than the finished client.
 */
export function runAfterCommit(fn: () => void): void {
  const tx = txStorage.getStore();
  if (tx) {
    tx.afterCommit.push(fn);
    return;
  }
  fn();
}

function flushAfterCommit(callbacks: Array<() => void>): void {
  for (const cb of callbacks) {
    try {
      cb();
    } catch (err) {
      console.error('after-commit callback failed:', err instanceof Error ? err.message : 'Unknown error');
    }
  }
}

export function isPostgresActive(): boolean {
  return Boolean(pgPool);
}

const PLACEHOLDER_PRECEDING_KEYWORDS = new Set([
  'SELECT',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'ANY',
  'ALL',
  'SOME',
  'BETWEEN',
  'LIKE',
  'ILIKE',
  'SIMILAR',
  'TO',
  'ESCAPE',
  'IS',
  'NULL',
  'VALUES',
  'SET',
  'LIMIT',
  'OFFSET',
  'FETCH',
  'FIRST',
  'NEXT',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'HAVING',
  'ON',
  'USING',
  'INTO',
  'RETURNING',
  'AS',
  'DISTINCT',
  'FROM',
  'JOIN',
  'EXISTS',
  'OVER',
  'PARTITION',
  'ORDER',
  'GROUP',
  'BY',
  'FILTER',
  'ZONE',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'INTERVAL',
  'COLLATE',
  'XOR',
]);

/**
 * Converts `?` SQLite-style placeholders into PostgreSQL `$1, $2, ...`
 * while preserving:
 * - `?` inside string literals (`'...'` and PostgreSQL `E'...'` escapes), quoted identifiers (`"..."`),
 *   line comments (`--`), nested block comments (`/* /* ... *\/ *\/`), and dollar-quoted blocks (`$tag$...$tag$`)
 * - PostgreSQL JSONB operators `?|`, `?&`, and infix JSONB `?` (e.g., `metadata ? 'key'`, `(doc->'a') ? $1`)
 * - Existing positional parameters like `$1`, `$2`
 */
export function convertQuestionPlaceholders(sql: string): string {
  type PrevToken =
    | { kind: 'start' }
    | { kind: 'word'; value: string }
    | { kind: 'quoted_ident' }
    | { kind: 'literal' }
    | { kind: 'close_paren' }
    | { kind: 'close_bracket' }
    | { kind: 'open_bracket' }
    | { kind: 'operator' }
    | { kind: 'punct' };

  let out = '';
  let paramIdx = 0;
  let i = 0;
  let prev: PrevToken = { kind: 'start' };

  const isWordChar = (c: string) => /[A-Za-z0-9_$]/.test(c);

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (/\s/.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }

    // PostgreSQL C-style escape string E'...' / e'...'
    if ((ch === 'E' || ch === 'e') && next === "'") {
      out += ch + next;
      i += 2;
      while (i < sql.length) {
        const cur = sql[i];
        out += cur;
        if (cur === '\\' && i + 1 < sql.length) {
          out += sql[i + 1];
          i += 2;
          continue;
        }
        if (cur === "'") {
          if (sql[i + 1] === "'") {
            out += sql[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      prev = { kind: 'literal' };
      continue;
    }

    // Standard single-quoted literal
    if (ch === "'") {
      out += ch;
      i += 1;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            out += sql[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      prev = { kind: 'literal' };
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            out += sql[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      prev = { kind: 'quoted_ident' };
      continue;
    }

    // Line comment --
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') {
        out += sql[i];
        i += 1;
      }
      continue;
    }

    // Nested PostgreSQL block comment /* /* ... */ */
    if (ch === '/' && next === '*') {
      out += '/*';
      i += 2;
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          out += '/*';
          i += 2;
          depth += 1;
          continue;
        }
        if (sql[i] === '*' && sql[i + 1] === '/') {
          out += '*/';
          i += 2;
          depth -= 1;
          continue;
        }
        out += sql[i];
        i += 1;
      }
      continue;
    }

    // Dollar-quoted block $tag$...$tag$ or existing positional parameter $1
    if (ch === '$') {
      const tagMatch = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        out += tag;
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        if (closeIdx === -1) {
          out += sql.slice(i);
          break;
        }
        out += sql.slice(i, closeIdx + tag.length);
        i = closeIdx + tag.length;
        prev = { kind: 'literal' };
        continue;
      }

      const paramMatch = sql.slice(i).match(/^\$[1-9][0-9]*/);
      if (paramMatch) {
        out += paramMatch[0];
        i += paramMatch[0].length;
        prev = { kind: 'literal' };
        continue;
      }
    }

    // JSONB ?| and ?& operators
    if (ch === '?' && (next === '|' || next === '&')) {
      out += ch + next;
      i += 2;
      prev = { kind: 'operator' };
      continue;
    }

    // Standalone ? : either JSONB key-exists infix operator or SQLite bind placeholder
    if (ch === '?') {
      const isJsonbInfix =
        prev.kind === 'close_paren' ||
        prev.kind === 'close_bracket' ||
        prev.kind === 'quoted_ident' ||
        prev.kind === 'literal' ||
        (prev.kind === 'word' && !PLACEHOLDER_PRECEDING_KEYWORDS.has(prev.value.toUpperCase()));

      if (isJsonbInfix) {
        out += '?';
        i += 1;
        prev = { kind: 'operator' };
        continue;
      }

      paramIdx += 1;
      out += `$${paramIdx}`;
      i += 1;
      prev = { kind: 'literal' };
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let word = ch;
      let j = i + 1;
      while (j < sql.length && isWordChar(sql[j])) {
        word += sql[j];
        j += 1;
      }
      out += word;
      i = j;
      prev = { kind: 'word', value: word };
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let num = ch;
      let j = i + 1;
      while (j < sql.length && /[0-9.]/.test(sql[j])) {
        num += sql[j];
        j += 1;
      }
      out += num;
      i = j;
      prev = { kind: 'literal' };
      continue;
    }

    out += ch;
    i += 1;
    if (ch === ')') {
      prev = { kind: 'close_paren' };
    } else if (ch === ']') {
      prev = { kind: 'close_bracket' };
    } else if (ch === '[') {
      prev = { kind: 'open_bracket' };
    } else if (ch === '(' || ch === ',' || ch === ';') {
      prev = { kind: 'punct' };
    } else {
      prev = { kind: 'operator' };
    }
  }
  return out;
}

const PG_SSL_QUERY_PARAMS = [
  'sslmode',
  'ssl',
  'sslcert',
  'sslkey',
  'sslrootcert',
  'sslcrl',
  'sslpassword',
  'uselibpqcompat',
] as const;

export function stripConnectionStringSslParams(databaseUrl: string): string {
  const parsed = new URL(databaseUrl);
  for (const key of PG_SSL_QUERY_PARAMS) {
    parsed.searchParams.delete(key);
  }
  return parsed.toString();
}

export function buildPostgresSslConfig(
  databaseUrl: string,
  options?: { envSource?: NodeJS.ProcessEnv; isProduction?: boolean }
): { rejectUnauthorized: boolean; ca?: string } | undefined {
  const envSource = options?.envSource ?? process.env;
  const isProduction =
    options?.isProduction ??
    (envSource === process.env ? getEnv().isProduction : isProductionRuntime(envSource));
  const parsed = new URL(databaseUrl);
  const isLocalPg =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname.endsWith('.local');

  const sslMode = parsed.searchParams.get('sslmode')?.trim().toLowerCase();
  const sslParam = parsed.searchParams.get('ssl')?.trim().toLowerCase();
  const useLibpqCompat = parsed.searchParams.get('uselibpqcompat')?.trim().toLowerCase();
  const rawRejectUnauth = envSource.PG_SSL_REJECT_UNAUTHORIZED?.trim().toLowerCase();

  if (isProduction) {
    if (
      sslMode === 'disable' ||
      sslMode === 'allow' ||
      sslMode === 'prefer' ||
      sslMode === 'no-verify' ||
      sslParam === 'false' ||
      sslParam === '0' ||
      sslParam === 'no-verify' ||
      (useLibpqCompat === 'true' && (sslMode === 'require' || sslMode === 'verify-ca'))
    ) {
      throw new Error(
        `Refusing to weaken PostgreSQL TLS verification in production (sslmode=${sslMode ?? sslParam ?? 'uselibpqcompat'}).`
      );
    }
    if (rawRejectUnauth === 'false') {
      throw new Error(
        'PG_SSL_REJECT_UNAUTHORIZED=false is not permitted in production.'
      );
    }
  }

  const caErrors: string[] = [];
  const caCert =
    envSource === process.env && options?.envSource === undefined
      ? getEnv().pgSslCaCert
      : resolvePgSslCaCert(envSource, caErrors);
  if (caErrors.length > 0) {
    throw new Error(caErrors.join(' '));
  }

  if (
    !isProduction &&
    isLocalPg &&
    sslMode !== 'require' &&
    sslMode !== 'verify-full' &&
    sslMode !== 'verify-ca' &&
    sslParam !== 'true' &&
    sslParam !== '1'
  ) {
    return undefined;
  }

  if (caCert) {
    return {
      rejectUnauthorized: true,
      ca: caCert,
    };
  }

  return {
    rejectUnauthorized: isProduction ? true : rawRejectUnauth !== 'false',
  };
}

export interface PostgresPoolConfig {
  connectionString: string;
  ssl: { rejectUnauthorized: boolean; ca?: string } | undefined;
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
  allowExitOnIdle: boolean;
}

export function getPostgresPoolConfig(
  databaseUrl: string,
  envSource: NodeJS.ProcessEnv = process.env
): PostgresPoolConfig {
  const isProd =
    envSource === process.env ? getEnv().isProduction : isProductionRuntime(envSource);
  const isServerless =
    (envSource === process.env && getEnv().isVercel) ||
    envSource.VERCEL === '1' ||
    Boolean(envSource.VERCEL_ENV) ||
    Boolean(envSource.AWS_LAMBDA_FUNCTION_NAME);
  const defaultMax = isServerless ? 2 : 10;
  const rawMax = Number(envSource.PG_POOL_MAX);
  const max =
    Number.isInteger(rawMax) && rawMax >= 1 && rawMax <= 20
      ? rawMax
      : defaultMax;

  const ssl = buildPostgresSslConfig(databaseUrl, { envSource, isProduction: isProd });

  return {
    connectionString: stripConnectionStringSslParams(databaseUrl),
    ssl,
    max,
    idleTimeoutMillis: isServerless ? 10_000 : 20_000,
    connectionTimeoutMillis: 10_000,
    allowExitOnIdle: isServerless,
  };
}

export interface PoolLike {
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
  on?(event: 'error', listener: (err: Error) => void): unknown;
}

export async function connectPostgresPool<T extends PoolLike>(
  config: PostgresPoolConfig,
  createPool: (cfg: PostgresPoolConfig) => T = (cfg) => new Pool(cfg) as unknown as T
): Promise<T> {
  const pool = createPool(config);
  if (typeof pool.on === 'function') {
    pool.on('error', (err) => {
      console.error('PostgreSQL pool idle client error:', err instanceof Error ? err.message : String(err));
    });
  }
  try {
    await pool.query('SELECT 1');
    return pool;
  } catch (err) {
    await pool.end().catch(() => {});
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (
      code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
      code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
      code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
      code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
    ) {
      throw new Error(
        `Configuration error: PostgreSQL TLS certificate could not be verified (${code}). ` +
          'Set SUPABASE_DB_CA_CERT to the Supabase root CA (Dashboard → Database → SSL Configuration → Download certificate).'
      );
    }
    throw err;
  }
}

async function ensureConnection(): Promise<void> {
  if (pgPool || localSqlite) return;
  if (!connectionPromise) {
    connectionPromise = (async () => {
      const env = getEnv();
      if (env.supabase) {
        pgPool = await connectPostgresPool(
          getPostgresPoolConfig(env.supabase.databaseUrl),
          (cfg) => new Pool(cfg) as unknown as Pool & PoolLike
        ) as unknown as Pool;
        return;
      }

      if (env.isProduction) {
        throw new Error(
          'Production database credentials (SUPABASE_DATABASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY) are required. Local SQLite fallback is disabled in production.'
        );
      }

      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      const { DatabaseSync } = await import('node:sqlite');
      const sqlite = new DatabaseSync(DB_PATH);
      sqlite.exec('PRAGMA journal_mode = WAL;');
      sqlite.exec('PRAGMA foreign_keys = ON;');
      localSqlite = sqlite as unknown as LocalSqliteLike;
    })().catch((err) => {
      pgPool = null;
      connectionPromise = null;
      throw err;
    });
  }
  await connectionPromise;
}

function normalizeSqlArgs(args: unknown[]): unknown[] {
  return args.map((v) => {
    if (v === undefined) return null;
    if (typeof v === 'boolean' && !pgPool) return v ? 1 : 0;
    return v;
  });
}

function normalizeRowValue<T>(row: Record<string, unknown> | undefined): T | undefined {
  if (!row) return undefined;
  return row as unknown as T;
}

export interface DbPreparedStatement {
  get<T = Record<string, unknown>>(...args: unknown[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(...args: unknown[]): Promise<T[]>;
  run(...args: unknown[]): Promise<{ changes: number }>;
}

export const db = {
  prepare(sql: string): DbPreparedStatement {
    return {
      async get<T = Record<string, unknown>>(...args: unknown[]): Promise<T | undefined> {
        await ensureConnection();
        const tx = txStorage.getStore();
        const cleanArgs = normalizeSqlArgs(args);

        if (tx?.dialect === 'postgres') {
          const res = await tx.client.query(convertQuestionPlaceholders(sql), cleanArgs);
          return normalizeRowValue<T>(res.rows[0] as Record<string, unknown> | undefined);
        }
        if (pgPool) {
          const res = await pgPool.query(convertQuestionPlaceholders(sql), cleanArgs);
          return normalizeRowValue<T>(res.rows[0] as Record<string, unknown> | undefined);
        }

        const sqlite = tx?.dialect === 'sqlite' ? tx.sqlite : localSqlite!;
        const row = sqlite.prepare(sql).get(...(cleanArgs as SQLInputValue[]));
        return normalizeRowValue<T>(row as Record<string, unknown> | undefined);
      },
      async all<T = Record<string, unknown>>(...args: unknown[]): Promise<T[]> {
        await ensureConnection();
        const tx = txStorage.getStore();
        const cleanArgs = normalizeSqlArgs(args);

        if (tx?.dialect === 'postgres') {
          const res = await tx.client.query(convertQuestionPlaceholders(sql), cleanArgs);
          return res.rows as unknown as T[];
        }
        if (pgPool) {
          const res = await pgPool.query(convertQuestionPlaceholders(sql), cleanArgs);
          return res.rows as unknown as T[];
        }

        const sqlite = tx?.dialect === 'sqlite' ? tx.sqlite : localSqlite!;
        return sqlite.prepare(sql).all(...(cleanArgs as SQLInputValue[])) as unknown as T[];
      },
      async run(...args: unknown[]): Promise<{ changes: number }> {
        await ensureConnection();
        const tx = txStorage.getStore();
        const cleanArgs = normalizeSqlArgs(args);

        if (tx?.dialect === 'postgres') {
          const res = await tx.client.query(convertQuestionPlaceholders(sql), cleanArgs);
          return { changes: Number(res.rowCount ?? 0) };
        }
        if (pgPool) {
          const res = await pgPool.query(convertQuestionPlaceholders(sql), cleanArgs);
          return { changes: Number(res.rowCount ?? 0) };
        }

        const sqlite = tx?.dialect === 'sqlite' ? tx.sqlite : localSqlite!;
        const res = sqlite.prepare(sql).run(...(cleanArgs as SQLInputValue[]));
        return { changes: Number(res.changes ?? 0) };
      },
    };
  },
  async exec(sql: string): Promise<void> {
    await ensureConnection();
    const tx = txStorage.getStore();
    if (tx?.dialect === 'postgres') {
      await tx.client.query(sql);
      return;
    }
    if (pgPool) {
      await pgPool.query(sql);
      return;
    }
    localSqlite!.exec(sql);
  },
};

let sqliteTxQueue: Promise<void> = Promise.resolve();

export async function withTransaction<T>(fn: () => Promise<T>): Promise<T> {
  await ensureConnection();
  const existingTx = txStorage.getStore();
  if (existingTx) {
    return fn();
  }

  if (pgPool) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const afterCommit: Array<() => void> = [];
      const result = await txStorage.run({ dialect: 'postgres', client, afterCommit }, fn);
      await client.query('COMMIT');
      flushAfterCommit(afterCommit);
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  const prev = sqliteTxQueue;
  let release!: () => void;
  sqliteTxQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;

  const sqlite = localSqlite!;
  try {
    sqlite.exec('BEGIN IMMEDIATE;');
    const afterCommit: Array<() => void> = [];
    try {
      const result = await txStorage.run({ dialect: 'sqlite', sqlite, afterCommit }, fn);
      sqlite.exec('COMMIT;');
      // Release the SQLite queue before callbacks so they can open their own transactions.
      release();
      flushAfterCommit(afterCommit);
      return result;
    } catch (err) {
      try {
        sqlite.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  } finally {
    release();
  }
}

let savepointCounter = 0;

/**
 * Runs `fn` inside a SAVEPOINT when called within `withTransaction`, so a failed statement
 * (e.g. a unique-constraint violation during code/ticket retry loops) can be rolled back
 * without aborting the surrounding PostgreSQL transaction. Outside a transaction it simply runs `fn`.
 */
export async function withSavepoint<T>(fn: () => Promise<T>): Promise<T> {
  const tx = txStorage.getStore();
  if (!tx) return fn();
  savepointCounter = (savepointCounter + 1) % 1_000_000;
  const name = `sp_${savepointCounter}`;
  const execRaw = async (sql: string) => {
    if (tx.dialect === 'postgres') await tx.client.query(sql);
    else tx.sqlite.exec(sql);
  };
  await execRaw(`SAVEPOINT ${name}`);
  try {
    const result = await fn();
    await execRaw(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (err) {
    try {
      await execRaw(`ROLLBACK TO SAVEPOINT ${name}`);
      await execRaw(`RELEASE SAVEPOINT ${name}`);
    } catch {
      // the outer transaction rollback will clean up
    }
    throw err;
  }
}

/**
 * Returns the next free numeric suffix for codes like `PLM-FND-0143` / `CLM-2027-004`,
 * based on the highest existing value with the given prefix (not COUNT(*), which collides
 * after purges). Callers still retry on unique violations to handle concurrent inserts.
 */
export async function getNextCodeSequence(
  table: 'items' | 'claims' | 'moderation_flags',
  prefix: string,
  floor: number
): Promise<number> {
  const column = table === 'items' ? 'ticket_id' : table === 'claims' ? 'claim_code' : 'report_code';
  // Zero-padded numeric suffixes sort correctly by (length, value) within one prefix.
  const row = await db
    .prepare(
      `SELECT ${column} AS code FROM ${table} WHERE ${column} LIKE ?
       ORDER BY LENGTH(${column}) DESC, ${column} DESC LIMIT 1`
    )
    .get<{ code: string }>(`${prefix}%`);
  const n = row ? Number.parseInt(String(row.code).slice(prefix.length), 10) : Number.NaN;
  return (Number.isFinite(n) && n > floor ? n : floor) + 1;
}

/** True when `err` is a unique violation on the given column (PG constraint name or SQLite message). */
export function isUniqueViolationOn(err: unknown, column: string): boolean {
  if (!isUniqueConstraintError(err)) return false;
  const constraint =
    err && typeof err === 'object' && 'constraint' in err ? String((err as { constraint?: unknown }).constraint ?? '') : '';
  const msg = err instanceof Error ? err.message : String(err);
  return constraint.includes(column) || msg.includes(column);
}

export function isUniqueConstraintError(err: unknown): boolean {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
  if (code === '23505') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|duplicate key value/i.test(msg);
}

export interface StoragePolicyRecord {
  policyname: string;
  qual?: string | null;
  withCheck?: string | null;
  permissive?: string | null;
  cmd?: string | null;
  roles?: string[] | null;
}

export interface ProductionSchemaInspection {
  tables: string[];
  views: string[];
  columns: string[];
  indexes: string[];
  constraints: string[];
  functions: string[];
  rlsEnabledTables: string[];
  forceRlsTables?: string[];
  rlsPolicies?: Array<{
    tablename: string;
    policyname: string;
    cmd: string;
    qual: string | null;
    withCheck: string | null;
  }>;
  tablePrivileges: Array<{ grantee: string; tableName: string; privilegeType: string }>;
  profilesPasswordHashPrivileges: Array<{ grantee: string; privilegeType: string }>;
  profilesAuthUserIdPrivileges?: Array<{ grantee: string; privilegeType: string }>;
  schemaPrivileges?: Array<{ grantee: string; privilegeType: string }>;
  sequencePrivileges?: Array<{ grantee: string; sequenceName: string; privilegeType: string }>;
  functionDetails?: Array<{
    proname: string;
    prosecdef: boolean;
    proconfig: string[] | null;
    grantees: string[];
  }>;
  viewDetails?: Array<{
    viewname: string;
    definition: string;
    options: string[] | null;
  }>;
  foreignKeys?: Array<{
    conname: string;
    tableName: string;
    refTableName: string;
  }>;
  appliedMigrations: string[];
  storageBuckets: Array<{ id: string; isPublic: boolean }>;
  storagePolicies: string[];
  storagePolicyDetails?: StoragePolicyRecord[];
}

export const REQUIRED_PRODUCTION_TABLES = [
  'categories',
  'campus_locations',
  'profiles',
  'otp_codes',
  'sessions',
  'rate_limits',
  'system_meta',
  'schema_migrations',
  'maintenance_locks',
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
] as const;

export const REQUIRED_PRODUCTION_VIEWS = ['items_public', 'profiles_public'] as const;

export const REQUIRED_PRODUCTION_COLUMNS = [
  'profiles.password_hash',
  'profiles.auth_user_id',
  'profiles.is_verified',
  'profiles.is_suspended',
  'items.photo_storage_path',
  'items.preview_storage_path',
  'items.purge_photo_at',
  'items.is_privacy_blurred',
  'claims.handover_pin_hash',
  'claims.handover_pin_encrypted',
  'claims.proof_storage_path',
  'handover_records.pin_hash',
  'handover_records.pin_encrypted',
  'moderation_flags.target_type',
  'moderation_flags.item_id',
  'moderation_flags.conversation_id',
  'maintenance_locks.lock_name',
  'maintenance_locks.owner_token',
  'maintenance_locks.locked_until',
  'media_uploads.file_key',
  'media_uploads.uploader_user_id',
  'media_uploads.status',
  'media_deletion_jobs.status',
  'media_deletion_jobs.next_retry_at',
] as const;

export const REQUIRED_PRODUCTION_INDEXES = [
  'idx_claims_one_approved_per_item',
  'idx_claims_one_ownership_attempt',
  'idx_items_photo_storage_path',
  'idx_items_preview_storage_path',
  'idx_claims_proof_storage_path',
  'idx_moderation_flags_open_listing',
  'idx_moderation_flags_open_chat',
  'idx_media_uploads_uploader_status',
  'idx_media_uploads_pending_cleanup',
  'idx_media_deletion_jobs_due',
] as const;

export const REQUIRED_PRODUCTION_CONSTRAINTS = ['chk_moderation_flags_target_match'] as const;

export const REQUIRED_PRODUCTION_FUNCTIONS = [
  'current_profile_id',
  'is_verified_student',
  'is_moderator',
] as const;

export const FORBIDDEN_PRODUCTION_FUNCTIONS = [
  'profile_immutable_fields_unchanged',
  'owner_item_workflow_unchanged',
  'notification_content_unchanged',
] as const;

function stripOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let inQuote = false;
    let balancedOuter = true;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (ch === "'" && !inQuote) {
        inQuote = true;
      } else if (ch === "'" && inQuote) {
        if (s[i + 1] === "'") {
          i += 1;
        } else {
          inQuote = false;
        }
      } else if (!inQuote) {
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0 && i < s.length - 1) {
            balancedOuter = false;
            break;
          }
        }
      }
    }
    if (!balancedOuter || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelBoolean(expr: string, keyword: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  const kwLen = keyword.length;

  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === "'" && !inQuote) {
      inQuote = true;
      continue;
    }
    if (ch === "'" && inQuote) {
      if (expr[i + 1] === "'") {
        i += 1;
      } else {
        inQuote = false;
      }
      continue;
    }
    if (inQuote) continue;
    if (ch === '(') {
      depth += 1;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      const slice = expr.slice(i, i + kwLen);
      const prevChar = i === 0 ? ' ' : expr[i - 1];
      const nextChar = i + kwLen >= expr.length ? ' ' : expr[i + kwLen];
      if (
        slice.toUpperCase() === keyword &&
        !/[A-Za-z0-9_]/.test(prevChar) &&
        !/[A-Za-z0-9_]/.test(nextChar)
      ) {
        parts.push(expr.slice(start, i).trim());
        i += kwLen - 1;
        start = i + 1;
      }
    }
  }
  parts.push(expr.slice(start).trim());
  return parts.filter(Boolean);
}

function isStrictBucketAllowlistExpr(rawExpr: string): boolean {
  const expr = stripOuterParens(rawExpr);
  if (!expr) return false;
  if (/^(true|1\s*=\s*1)$/i.test(expr)) return false;

  const orBranches = splitTopLevelBoolean(expr, 'OR');
  if (orBranches.length > 1) {
    return orBranches.every((branch) => isStrictBucketAllowlistExpr(branch));
  }

  const andConjuncts = splitTopLevelBoolean(expr, 'AND');
  if (andConjuncts.length > 1) {
    return andConjuncts.some((conj) => isStrictBucketAllowlistExpr(conj));
  }

  if (/item-(previews|originals)/i.test(expr)) {
    return false;
  }
  if (/\bbucket_id\s+IS\s+NOT\s+NULL\b/i.test(expr)) {
    return false;
  }
  if (/\bbucket_id\s*(?:<>|!=)\s*/i.test(expr)) {
    return false;
  }
  if (/\bbucket_id\s+I?LIKE\b/i.test(expr)) {
    return false;
  }
  if (/\bbucket_id\s+NOT\s+IN\b/i.test(expr)) {
    return false;
  }

  return (
    /^(?:[A-Za-z_][A-Za-z0-9_]*\.)?bucket_id\s*=\s*'[A-Za-z0-9_.-]+'(?:\s*::\s*text)?$/i.test(expr) ||
    /^(?:[A-Za-z_][A-Za-z0-9_]*\.)?bucket_id\s+IN\s*\(\s*'[A-Za-z0-9_.-]+'(?:\s*,\s*'[A-Za-z0-9_.-]+')*\s*\)$/i.test(expr) ||
    /^(?:[A-Za-z_][A-Za-z0-9_]*\.)?bucket_id\s*=\s*ANY\s*\(\s*ARRAY\[(?:\s*'[A-Za-z0-9_.-]+'\s*(?:::text)?\s*,?)*\]\s*\)$/i.test(expr)
  );
}

export function findAffectedStoragePolicies(policies: StoragePolicyRecord[]): StoragePolicyRecord[] {
  return policies.filter((p) => {
    const name = p.policyname.trim();
    if (name === 'item_previews_public_read' || name === 'item_originals_public_read') {
      return true;
    }
    const qual = p.qual?.trim() ?? '';
    const withCheck = p.withCheck?.trim() ?? '';
    const combined = `${qual} ${withCheck}`.trim();
    if (/item-(previews|originals)/i.test(combined)) {
      return true;
    }
    const clauses = [qual, withCheck].filter((c) => c.length > 0);
    if (clauses.length === 0) {
      return true;
    }
    return clauses.some((clause) => !isStrictBucketAllowlistExpr(clause));
  });
}

export const REQUIRED_MIGRATION_VERSIONS = [
  '001_initial_schema',
  '002_production_hardening',
  '003_security_audit_remediation',
] as const;

const ALLOWED_ANON_SELECT_RELATIONS = new Set(['categories', 'campus_locations', 'items_public']);
const ALLOWED_AUTH_SELECT_RELATIONS = new Set([
  'categories',
  'campus_locations',
  'items_public',
  'profiles_public',
]);
const STRICTLY_SERVER_ONLY_TABLES = new Set([
  'profiles',
  'otp_codes',
  'sessions',
  'rate_limits',
  'system_meta',
  'schema_migrations',
  'maintenance_locks',
  'handover_records',
  'audit_logs',
  'media_uploads',
  'media_deletion_jobs',
]);
const FORBIDDEN_LEGACY_POLICIES = new Set([
  'items_verified_student_insert',
  'items_owner_or_mod_update',
  'claims_verified_student_insert',
  'profiles_owner_update',
  'profiles_owner_read',
]);

export function validateProductionSchemaInspection(inspection: ProductionSchemaInspection): void {
  const errors: string[] = [];

  const tableSet = new Set(inspection.tables);
  for (const tbl of REQUIRED_PRODUCTION_TABLES) {
    if (!tableSet.has(tbl)) {
      errors.push(`Missing table public.${tbl}`);
    }
  }

  const viewSet = new Set(inspection.views);
  for (const vw of REQUIRED_PRODUCTION_VIEWS) {
    if (!viewSet.has(vw)) {
      errors.push(`Missing view public.${vw}`);
    }
  }

  const columnSet = new Set(inspection.columns);
  for (const col of REQUIRED_PRODUCTION_COLUMNS) {
    if (!columnSet.has(col)) {
      errors.push(`Missing column ${col}`);
    }
  }

  const indexSet = new Set(inspection.indexes);
  for (const idx of REQUIRED_PRODUCTION_INDEXES) {
    if (!indexSet.has(idx)) {
      errors.push(`Missing index ${idx}`);
    }
  }

  const constraintSet = new Set(inspection.constraints);
  for (const con of REQUIRED_PRODUCTION_CONSTRAINTS) {
    if (!constraintSet.has(con)) {
      errors.push(`Missing constraint ${con}`);
    }
  }

  const fnSet = new Set(inspection.functions);
  for (const fn of REQUIRED_PRODUCTION_FUNCTIONS) {
    if (!fnSet.has(fn)) {
      errors.push(`Missing function public.${fn}()`);
    }
  }
  for (const fn of FORBIDDEN_PRODUCTION_FUNCTIONS) {
    if (fnSet.has(fn)) {
      errors.push(`Legacy caller-comparison oracle function public.${fn}() must be dropped`);
    }
  }

  const rlsSet = new Set(inspection.rlsEnabledTables);
  for (const tbl of REQUIRED_PRODUCTION_TABLES) {
    if (tableSet.has(tbl) && !rlsSet.has(tbl)) {
      errors.push(`RLS is not enabled on public.${tbl}`);
    }
  }

  if (inspection.forceRlsTables) {
    const forceSet = new Set(inspection.forceRlsTables);
    for (const tbl of REQUIRED_PRODUCTION_TABLES) {
      if (tableSet.has(tbl) && !forceSet.has(tbl)) {
        errors.push(`FORCE ROW LEVEL SECURITY is not enabled on public.${tbl}`);
      }
    }
  }

  if (inspection.rlsPolicies) {
    for (const pol of inspection.rlsPolicies) {
      if (FORBIDDEN_LEGACY_POLICIES.has(pol.policyname)) {
        errors.push(`Legacy permissive RLS policy public.${pol.tablename}.${pol.policyname} must be dropped`);
      }
      if (
        STRICTLY_SERVER_ONLY_TABLES.has(pol.tablename) &&
        (/\btrue\b/i.test(pol.qual ?? '') || /\btrue\b/i.test(pol.withCheck ?? ''))
      ) {
        errors.push(`Unsafe unconditional RLS policy '${pol.policyname}' on server-only table public.${pol.tablename}`);
      }
    }
  }

  for (const priv of inspection.tablePrivileges) {
    const grantee = priv.grantee;
    const privType = priv.privilegeType.toUpperCase();
    if (grantee !== 'anon' && grantee !== 'authenticated' && grantee !== 'PUBLIC') {
      continue;
    }
    if (privType !== 'SELECT') {
      errors.push(`Unsafe ${privType} privilege granted to ${grantee} on public.${priv.tableName}`);
      continue;
    }
    if (grantee === 'PUBLIC') {
      errors.push(`Unsafe SELECT privilege granted to PUBLIC on public.${priv.tableName}`);
    } else if (grantee === 'anon' && !ALLOWED_ANON_SELECT_RELATIONS.has(priv.tableName)) {
      errors.push(`Unsafe SELECT privilege granted to anon on public.${priv.tableName}`);
    } else if (grantee === 'authenticated' && !ALLOWED_AUTH_SELECT_RELATIONS.has(priv.tableName)) {
      errors.push(`Unsafe SELECT privilege granted to authenticated on public.${priv.tableName}`);
    }
  }

  for (const colPriv of inspection.profilesPasswordHashPrivileges) {
    if (
      colPriv.grantee === 'anon' ||
      colPriv.grantee === 'authenticated' ||
      colPriv.grantee === 'PUBLIC'
    ) {
      errors.push(
        `Unsafe ${colPriv.privilegeType} privilege granted to ${colPriv.grantee} on public.profiles.password_hash`
      );
    }
  }

  if (inspection.profilesAuthUserIdPrivileges) {
    for (const colPriv of inspection.profilesAuthUserIdPrivileges) {
      if (
        colPriv.grantee === 'anon' ||
        colPriv.grantee === 'authenticated' ||
        colPriv.grantee === 'PUBLIC'
      ) {
        errors.push(
          `Unsafe ${colPriv.privilegeType} privilege granted to ${colPriv.grantee} on public.profiles.auth_user_id`
        );
      }
    }
  }

  if (inspection.schemaPrivileges) {
    for (const sp of inspection.schemaPrivileges) {
      if (
        (sp.grantee === 'anon' || sp.grantee === 'authenticated' || sp.grantee === 'PUBLIC') &&
        sp.privilegeType.toUpperCase() === 'CREATE'
      ) {
        errors.push(`Unsafe CREATE privilege on schema public granted to ${sp.grantee}`);
      }
    }
  }

  if (inspection.sequencePrivileges) {
    for (const seq of inspection.sequencePrivileges) {
      if (seq.grantee === 'anon' || seq.grantee === 'authenticated' || seq.grantee === 'PUBLIC') {
        errors.push(
          `Unsafe ${seq.privilegeType} privilege granted to ${seq.grantee} on sequence public.${seq.sequenceName}`
        );
      }
    }
  }

  if (inspection.functionDetails) {
    const fnDetailMap = new Map(inspection.functionDetails.map((f) => [f.proname, f]));
    for (const fnName of REQUIRED_PRODUCTION_FUNCTIONS) {
      const detail = fnDetailMap.get(fnName);
      if (!detail) continue;
      if (!detail.prosecdef) {
        errors.push(`Function public.${fnName}() must be SECURITY DEFINER`);
      }
      const hasPinnedSearchPath = (detail.proconfig ?? []).some((cfg) =>
        /^search_path\s*=\s*(?:public|pg_catalog|'')/i.test(cfg)
      );
      if (!hasPinnedSearchPath) {
        errors.push(`Function public.${fnName}() must pin search_path`);
      }
      if (detail.grantees.includes('anon') || detail.grantees.includes('PUBLIC')) {
        errors.push(`Unsafe EXECUTE privilege granted to anon/PUBLIC on public.${fnName}()`);
      }
    }
  }

  if (inspection.viewDetails) {
    const viewMap = new Map(inspection.viewDetails.map((v) => [v.viewname, v]));
    for (const vw of REQUIRED_PRODUCTION_VIEWS) {
      const detail = viewMap.get(vw);
      if (!detail) continue;
      const hasBarrier = (detail.options ?? []).some((opt) =>
        /^security_barrier\s*=\s*true$/i.test(opt)
      );
      if (!hasBarrier) {
        errors.push(`View public.${vw} must set security_barrier = true`);
      }
      // Only the projected column list matters: auth_user_id legitimately appears in the WHERE filter.
      const selectList = detail.definition.split(/\bFROM\b/i)[0] ?? detail.definition;
      if (vw === 'profiles_public' && /\b(password_hash|auth_user_id)\b/i.test(selectList)) {
        errors.push('View public.profiles_public must not expose password_hash or auth_user_id');
      }
      if (vw === 'items_public' && /\b(id_printed_name|photo_storage_path|preview_storage_path)\b/i.test(detail.definition)) {
        errors.push('View public.items_public must not expose sensitive columns or raw storage paths');
      }
    }
  }

  if (inspection.foreignKeys) {
    const fkSignatures = new Set(
      inspection.foreignKeys.map((fk) => `${fk.tableName}->${fk.refTableName}`)
    );
    const requiredFks = [
      'items->profiles',
      'claims->items',
      'claims->profiles',
      'media_uploads->profiles',
    ];
    for (const reqFk of requiredFks) {
      if (!fkSignatures.has(reqFk)) {
        errors.push(`Missing foreign key relationship ${reqFk}`);
      }
    }
  }

  const migrationSet = new Set(inspection.appliedMigrations);
  for (const version of REQUIRED_MIGRATION_VERSIONS) {
    if (!migrationSet.has(version)) {
      errors.push(`Migration ${version} is not recorded in public.schema_migrations`);
    }
  }

  const bucketMap = new Map(inspection.storageBuckets.map((b) => [b.id, b]));
  for (const bucketId of ['item-originals', 'item-previews']) {
    const bucket = bucketMap.get(bucketId);
    if (!bucket) {
      errors.push(`Missing Supabase Storage bucket '${bucketId}'`);
    } else if (bucket.isPublic) {
      errors.push(`Supabase Storage bucket '${bucketId}' must be private (public = FALSE)`);
    }
  }

  if (
    inspection.storagePolicies.includes('item_previews_public_read') ||
    inspection.storagePolicies.includes('item_originals_public_read')
  ) {
    errors.push(`Legacy public storage policy 'item_previews_public_read' / 'item_originals_public_read' must be dropped`);
  }
  if (inspection.storagePolicyDetails && inspection.storagePolicyDetails.length > 0) {
    for (const pol of findAffectedStoragePolicies(inspection.storagePolicyDetails)) {
      errors.push(
        `Unsafe storage.objects policy '${pol.policyname}' affects item-previews or item-originals`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Production schema verification failed (${errors.length} issue${errors.length === 1 ? '' : 's'}): ${errors.join('; ')}`
    );
  }
}

export async function verifyProductionDatabaseSchema(): Promise<void> {
  await ensureConnection();
  if (!pgPool) {
    throw new Error('PostgreSQL connection pool is required in production.');
  }

  const [
    tablesRes,
    viewsRes,
    columnsRes,
    indexesRes,
    constraintsRes,
    functionsRes,
    rlsRes,
    forceRlsRes,
    publicPoliciesRes,
    tablePrivsRes,
    colPrivsRes,
    authUserIdPrivsRes,
    schemaPrivsRes,
    seqPrivsRes,
    fnDetailsRes,
    viewDetailsRes,
    fkRes,
    migrationsRes,
    bucketsRes,
    storagePoliciesRes,
  ] = await Promise.all([
    pgPool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    ),
    pgPool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.views
       WHERE table_schema = 'public'`
    ),
    pgPool.query<{ col_ref: string }>(
      `SELECT table_name || '.' || column_name AS col_ref
       FROM information_schema.columns
       WHERE table_schema = 'public'`
    ),
    pgPool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`
    ),
    pgPool.query<{ conname: string }>(
      `SELECT c.conname
       FROM pg_constraint c
       JOIN pg_namespace n ON n.oid = c.connamespace
       WHERE n.nspname = 'public'`
    ),
    pgPool.query<{ proname: string }>(
      `SELECT DISTINCT p.proname
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'`
    ),
    pgPool.query<{ relname: string }>(
      `SELECT c.relname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity = TRUE`
    ),
    pgPool.query<{ relname: string }>(
      `SELECT c.relname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relforcerowsecurity = TRUE`
    ),
    pgPool.query<{
      tablename: string;
      policyname: string;
      cmd: string;
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT tablename, policyname, cmd, qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public'`
    ),
    pgPool.query<{ grantee: string; table_name: string; privilege_type: string }>(
      `SELECT grantee, table_name, privilege_type
       FROM information_schema.table_privileges
       WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated', 'PUBLIC')`
    ),
    pgPool.query<{ grantee: string; privilege_type: string }>(
      `SELECT grantee, privilege_type
       FROM information_schema.column_privileges
       WHERE table_schema = 'public'
         AND table_name = 'profiles'
         AND column_name = 'password_hash'
         AND grantee IN ('anon', 'authenticated', 'PUBLIC')`
    ),
    pgPool.query<{ grantee: string; privilege_type: string }>(
      `SELECT grantee, privilege_type
       FROM information_schema.column_privileges
       WHERE table_schema = 'public'
         AND table_name = 'profiles'
         AND column_name = 'auth_user_id'
         AND grantee IN ('anon', 'authenticated', 'PUBLIC')`
    ),
    pgPool.query<{ grantee: string; privilege_type: string }>(
      `SELECT r AS grantee, priv AS privilege_type
       FROM unnest(ARRAY['PUBLIC', 'anon', 'authenticated']) AS r,
            unnest(ARRAY['USAGE', 'CREATE']) AS priv
       WHERE has_schema_privilege(CASE WHEN r = 'PUBLIC' THEN 'public' ELSE r END, 'public', priv)`
    ).catch(() => ({ rows: [] as Array<{ grantee: string; privilege_type: string }> })),
    pgPool.query<{ grantee: string; sequence_name: string; privilege_type: string }>(
      `SELECT grantee, object_name AS sequence_name, privilege_type
       FROM information_schema.usage_privileges
       WHERE object_schema = 'public'
         AND object_type = 'SEQUENCE'
         AND grantee IN ('anon', 'authenticated', 'PUBLIC')`
    ).catch(() => ({ rows: [] as Array<{ grantee: string; sequence_name: string; privilege_type: string }> })),
    pgPool.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      grantees: string[] | null;
    }>(
      `SELECT
         p.proname,
         p.prosecdef,
         p.proconfig,
         ARRAY(
           SELECT g FROM unnest(ARRAY['PUBLIC', 'anon', 'authenticated']) AS g
           WHERE has_function_privilege(CASE WHEN g = 'PUBLIC' THEN 'public' ELSE g END, p.oid, 'EXECUTE')
         ) AS grantees
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname = ANY(ARRAY['current_profile_id', 'is_verified_student', 'is_moderator'])`
    ),
    pgPool.query<{ viewname: string; definition: string; options: string[] | null }>(
      `SELECT
         c.relname AS viewname,
         pg_get_viewdef(c.oid, true) AS definition,
         c.reloptions AS options
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'v'`
    ),
    pgPool.query<{ conname: string; table_name: string; ref_table_name: string }>(
      `SELECT
         con.conname,
         src.relname AS table_name,
         tgt.relname AS ref_table_name
       FROM pg_constraint con
       JOIN pg_class src ON src.oid = con.conrelid
       JOIN pg_namespace ns ON ns.oid = src.relnamespace
       JOIN pg_class tgt ON tgt.oid = con.confrelid
       WHERE ns.nspname = 'public' AND con.contype = 'f'`
    ),
    pgPool
      .query<{ version: string }>(`SELECT version FROM public.schema_migrations`)
      .catch(() => ({ rows: [] as Array<{ version: string }> })),
    pgPool.query<{ id: string; public: boolean }>(
      `SELECT id, public FROM storage.buckets WHERE id IN ('item-originals', 'item-previews')`
    ),
    pgPool.query<{
      policyname: string;
      qual: string | null;
      with_check: string | null;
      permissive: string | null;
      cmd: string | null;
      roles: string[] | null;
    }>(
      `SELECT policyname, qual, with_check, permissive, cmd, roles FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'`
    ),
  ]);

  validateProductionSchemaInspection({
    tables: tablesRes.rows.map((r) => String(r.table_name)),
    views: viewsRes.rows.map((r) => String(r.table_name)),
    columns: columnsRes.rows.map((r) => String(r.col_ref)),
    indexes: indexesRes.rows.map((r) => String(r.indexname)),
    constraints: constraintsRes.rows.map((r) => String(r.conname)),
    functions: functionsRes.rows.map((r) => String(r.proname)),
    rlsEnabledTables: rlsRes.rows.map((r) => String(r.relname)),
    forceRlsTables: forceRlsRes.rows.map((r) => String(r.relname)),
    rlsPolicies: publicPoliciesRes.rows.map((r) => ({
      tablename: String(r.tablename),
      policyname: String(r.policyname),
      cmd: String(r.cmd),
      qual: r.qual ? String(r.qual) : null,
      withCheck: r.with_check ? String(r.with_check) : null,
    })),
    tablePrivileges: tablePrivsRes.rows.map((r) => ({
      grantee: String(r.grantee),
      tableName: String(r.table_name),
      privilegeType: String(r.privilege_type),
    })),
    profilesPasswordHashPrivileges: colPrivsRes.rows.map((r) => ({
      grantee: String(r.grantee),
      privilegeType: String(r.privilege_type),
    })),
    profilesAuthUserIdPrivileges: authUserIdPrivsRes.rows.map((r) => ({
      grantee: String(r.grantee),
      privilegeType: String(r.privilege_type),
    })),
    schemaPrivileges: schemaPrivsRes.rows.map((r) => ({
      grantee: String(r.grantee),
      privilegeType: String(r.privilege_type),
    })),
    sequencePrivileges: seqPrivsRes.rows.map((r) => ({
      grantee: String(r.grantee),
      sequenceName: String(r.sequence_name),
      privilegeType: String(r.privilege_type),
    })),
    functionDetails: fnDetailsRes.rows.map((r) => ({
      proname: String(r.proname),
      prosecdef: Boolean(r.prosecdef),
      proconfig: r.proconfig ?? null,
      grantees: (r.grantees ?? []).map(String),
    })),
    viewDetails: viewDetailsRes.rows.map((r) => ({
      viewname: String(r.viewname),
      definition: String(r.definition),
      options: r.options ?? null,
    })),
    foreignKeys: fkRes.rows.map((r) => ({
      conname: String(r.conname),
      tableName: String(r.table_name),
      refTableName: String(r.ref_table_name),
    })),
    appliedMigrations: migrationsRes.rows.map((r) => String(r.version)),
    storageBuckets: bucketsRes.rows.map((r) => ({
      id: String(r.id),
      isPublic: Boolean(r.public),
    })),
    storagePolicies: storagePoliciesRes.rows.map((r) => String(r.policyname)),
    storagePolicyDetails: storagePoliciesRes.rows.map((r) => ({
      policyname: String(r.policyname),
      qual: r.qual ? String(r.qual) : null,
      withCheck: r.with_check ? String(r.with_check) : null,
      permissive: r.permissive ? String(r.permissive) : null,
      cmd: r.cmd ? String(r.cmd) : null,
      roles: r.roles ?? null,
    })),
  });
}

export async function initSchema(): Promise<void> {
  const env = getEnv();
  if (env.isProduction) {
    throw new Error(
      'Automatic runtime schema initialization is disabled in production. Apply SQL migrations via supabase/migrations/ first.'
    );
  }
  await ensureConnection();

  if (pgPool) {
    const migrationsDir = path.resolve(process.cwd(), 'supabase', 'migrations');
    const mig001 = path.resolve(migrationsDir, '001_initial_schema.sql');
    const mig002 = path.resolve(migrationsDir, '002_production_hardening.sql');
    const mig003 = path.resolve(migrationsDir, '003_security_audit_remediation.sql');
    const checkRow = await db
      .prepare(`SELECT to_regclass('public.profiles') AS tbl`)
      .get<{ tbl: string | null }>();
    if (!checkRow?.tbl && fs.existsSync(mig001)) {
      await db.exec(fs.readFileSync(mig001, 'utf8'));
    }
    const check002 = await db
      .prepare(`SELECT to_regclass('public.maintenance_locks') AS tbl`)
      .get<{ tbl: string | null }>();
    if (!check002?.tbl && fs.existsSync(mig002)) {
      await db.exec(fs.readFileSync(mig002, 'utf8'));
    }
    const check003 = await db
      .prepare(`SELECT to_regclass('public.media_deletion_jobs') AS tbl`)
      .get<{ tbl: string | null }>();
    if (!check003?.tbl && fs.existsSync(mig003)) {
      await db.exec(fs.readFileSync(mig003, 'utf8'));
    }
    // Later migrations are idempotent and record themselves; apply any this database lacks.
    const applied = new Set(
      (await db.prepare('SELECT version FROM schema_migrations').all<{ version: string }>()).map((r) => String(r.version))
    );
    for (const file of fs.readdirSync(migrationsDir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort()) {
      const version = file.replace(/\.sql$/, '');
      if (Number(file.slice(0, 3)) <= 3 || applied.has(version)) continue;
      await db.exec(fs.readFileSync(path.resolve(migrationsDir, file), 'utf8'));
    }
    await seedReferenceCatalogs();
    return;
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS campus_locations (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL UNIQUE,
      is_multi_story INTEGER NOT NULL DEFAULT 0,
      pin_x REAL NOT NULL DEFAULT 50 CHECK (pin_x >= 0 AND pin_x <= 100),
      pin_y REAL NOT NULL DEFAULT 50 CHECK (pin_y >= 0 AND pin_y <= 100),
      coords_verified INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      auth_user_id TEXT UNIQUE,
      full_name TEXT NOT NULL,
      nickname TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      college TEXT NOT NULL,
      avatar_url TEXT NOT NULL DEFAULT '/assets/images/avatar-maki.jpg',
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'moderator')),
      is_verified INTEGER NOT NULL DEFAULT 0,
      is_suspended INTEGER NOT NULL DEFAULT 0,
      preferred_contact TEXT NOT NULL DEFAULT 'PLM Email & In-App Alerts',
      notif_claim_updates INTEGER NOT NULL DEFAULT 1,
      notif_smart_alerts INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS otp_codes (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'password_reset', 'change_email')),
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL,
      user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      reset_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS maintenance_locks (
      lock_name TEXT PRIMARY KEY,
      owner_token TEXT NOT NULL,
      locked_until TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('lost', 'found')),
      status TEXT NOT NULL CHECK (status IN ('unclaimed', 'missing', 'verification_pending', 'claim_approved', 'returned', 'closed', 'archived')),
      title TEXT NOT NULL,
      category TEXT NOT NULL REFERENCES categories(name) ON UPDATE CASCADE,
      category_other TEXT,
      building TEXT NOT NULL REFERENCES campus_locations(id) ON UPDATE CASCADE,
      floor TEXT,
      landmark TEXT NOT NULL,
      pin_x REAL NOT NULL DEFAULT 50 CHECK (pin_x >= 0 AND pin_x <= 100),
      pin_y REAL NOT NULL DEFAULT 50 CHECK (pin_y >= 0 AND pin_y <= 100),
      event_at TEXT NOT NULL,
      description TEXT NOT NULL,
      distinguishing_details TEXT,
      custody TEXT CHECK (custody IN ('with_finder', 'surrendered') OR custody IS NULL),
      desk_location TEXT,
      handover_notes TEXT,
      id_printed_name TEXT,
      id_name_mask TEXT,
      security_question TEXT,
      photo_url TEXT,
      preview_photo_url TEXT,
      photo_storage_path TEXT,
      preview_storage_path TEXT,
      is_privacy_blurred INTEGER NOT NULL DEFAULT 0,
      auto_archives_at TEXT NOT NULL,
      purge_photo_at TEXT,
      picked_up_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      picked_up_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS claims (
      id TEXT PRIMARY KEY,
      claim_code TEXT NOT NULL UNIQUE,
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      claimant_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('ownership_claim', 'found_match')),
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined', 'revoked', 'returned', 'not_my_item')),
      security_answer TEXT NOT NULL,
      checklist_marks_own INTEGER NOT NULL DEFAULT 0,
      checklist_verified_email INTEGER NOT NULL DEFAULT 0,
      checklist_truthful INTEGER NOT NULL DEFAULT 0,
      proof_photo_url TEXT,
      proof_storage_path TEXT,
      custody TEXT CHECK (custody IN ('with_finder', 'surrendered') OR custody IS NULL),
      desk_location TEXT,
      handover_pin_hash TEXT,
      handover_pin_encrypted TEXT,
      pin_attempts INTEGER NOT NULL DEFAULT 0,
      finder_verified_at TEXT,
      finder_verified_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      approved_at TEXT,
      approved_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      rejected_at TEXT,
      rejected_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      returned_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_claims_one_approved_per_item
      ON claims(item_id) WHERE status = 'approved';

    CREATE UNIQUE INDEX IF NOT EXISTS idx_claims_one_ownership_attempt
      ON claims(item_id, claimant_user_id) WHERE kind = 'ownership_claim';

    CREATE TABLE IF NOT EXISTS handover_records (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      claim_id TEXT NOT NULL UNIQUE REFERENCES claims(id) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      finder_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      pin_hash TEXT,
      pin_encrypted TEXT,
      attempts_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('pending_pin', 'completed', 'revoked', 'locked')),
      verified_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      claim_id TEXT REFERENCES claims(id) ON DELETE SET NULL,
      owner_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      finder_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      is_flagged INTEGER NOT NULL DEFAULT 0,
      flag_reason TEXT,
      flagged_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      flag_status TEXT NOT NULL DEFAULT 'none' CHECK (flag_status IN ('none', 'open', 'dismissed', 'resolved')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      link_path TEXT NOT NULL DEFAULT '/browse',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS moderation_flags (
      id TEXT PRIMARY KEY,
      report_code TEXT NOT NULL UNIQUE,
      target_type TEXT NOT NULL CHECK (target_type IN ('listing', 'chat')),
      item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
      reported_by_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      reason TEXT NOT NULL,
      notes TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'archived', 'dismissed')),
      resolved_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CONSTRAINT chk_moderation_flags_target_match CHECK (
        (target_type = 'listing' AND item_id IS NOT NULL AND conversation_id IS NULL)
        OR
        (target_type = 'chat' AND conversation_id IS NOT NULL AND item_id IS NULL)
      )
    );

    CREATE TABLE IF NOT EXISTS custody_logs (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      actor_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      custody_state TEXT,
      desk_location TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS media_uploads (
      id TEXT PRIMARY KEY,
      file_key TEXT NOT NULL UNIQUE,
      original_storage_path TEXT NOT NULL UNIQUE,
      preview_storage_path TEXT NOT NULL UNIQUE,
      uploader_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'attached', 'purged')),
      attached_entity_type TEXT CHECK (attached_entity_type IN ('item', 'claim', 'profile') OR attached_entity_type IS NULL),
      attached_entity_id TEXT,
      created_at TEXT NOT NULL,
      attached_at TEXT,
      purged_at TEXT
    );

    CREATE TABLE IF NOT EXISTS media_deletion_jobs (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('item', 'claim', 'media_upload')),
      entity_id TEXT,
      photo_url TEXT,
      original_storage_path TEXT,
      preview_storage_path TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'completed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      next_retry_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      name TEXT,
      email TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('bug', 'suggestion', 'feature', 'general')),
      subject TEXT NOT NULL,
      message TEXT NOT NULL,
      page_url TEXT,
      user_agent TEXT,
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'resolved')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_feedback_status_created ON feedback(status, created_at);

    CREATE INDEX IF NOT EXISTS idx_items_status_created ON items(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_items_building ON items(building);
    CREATE INDEX IF NOT EXISTS idx_items_user ON items(user_id);
    CREATE INDEX IF NOT EXISTS idx_claims_item ON claims(item_id);
    CREATE INDEX IF NOT EXISTS idx_claims_claimant ON claims(claimant_user_id);
    CREATE INDEX IF NOT EXISTS idx_conversations_participants ON conversations(owner_user_id, finder_user_id);
    CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_otp_email_purpose ON otp_codes(email, purpose, created_at);
    CREATE INDEX IF NOT EXISTS idx_items_photo_storage_path ON items(photo_storage_path) WHERE photo_storage_path IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_items_preview_storage_path ON items(preview_storage_path) WHERE preview_storage_path IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_claims_proof_storage_path ON claims(proof_storage_path) WHERE proof_storage_path IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_media_uploads_uploader_status ON media_uploads(uploader_user_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_media_uploads_pending_cleanup ON media_uploads(status, created_at) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS idx_media_deletion_jobs_due ON media_deletion_jobs(status, next_retry_at) WHERE status IN ('pending', 'failed');
    CREATE UNIQUE INDEX IF NOT EXISTS idx_moderation_flags_open_listing
      ON moderation_flags(item_id, reported_by_user_id)
      WHERE target_type = 'listing' AND status = 'open' AND item_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_moderation_flags_open_chat
      ON moderation_flags(conversation_id, reported_by_user_id)
      WHERE target_type = 'chat' AND status = 'open' AND conversation_id IS NOT NULL;
  `);

  // Local databases created before these columns existed get them added in place.
  const addSqliteColumn = async (table: string, column: string, ddl: string) => {
    const cols = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
    if (!cols.some((c) => c.name === column)) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  await addSqliteColumn('items', 'category_other', 'TEXT');
  // Bug reports carry a screenshot stored in the private media buckets.
  await addSqliteColumn('feedback', 'photo_storage_path', 'TEXT');
  await addSqliteColumn('feedback', 'preview_storage_path', 'TEXT');
  for (const col of ['finder_verified_at', 'approved_at', 'rejected_at', 'returned_at']) {
    await addSqliteColumn('claims', col, 'TEXT');
  }
  for (const col of ['finder_verified_by_user_id', 'approved_by_user_id', 'rejected_by_user_id']) {
    await addSqliteColumn('claims', col, 'TEXT REFERENCES profiles(id) ON DELETE SET NULL');
  }
  await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_email_lower ON profiles(lower(email))');

  // Older local databases have an otp_codes table without the email-change purpose. Codes are
  // short-lived, so the table is rebuilt in place (rows copied) rather than altered.
  const otpDdl = await db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'otp_codes'`)
    .get<{ sql: string }>();
  if (otpDdl && !String(otpDdl.sql).includes('change_email')) {
    await db.exec(`
      CREATE TABLE otp_codes_v2 (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'password_reset', 'change_email')),
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL,
        user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE
      );
      INSERT INTO otp_codes_v2 (id, email, code_hash, purpose, attempts, expires_at, used_at, created_at)
        SELECT id, email, code_hash, purpose, attempts, expires_at, used_at, created_at FROM otp_codes;
      DROP TABLE otp_codes;
      ALTER TABLE otp_codes_v2 RENAME TO otp_codes;
      CREATE INDEX IF NOT EXISTS idx_otp_email_purpose ON otp_codes(email, purpose, created_at);
    `);
  }

  await seedReferenceCatalogs();
}

export async function seedReferenceCatalogs(): Promise<void> {
  const categoryIds: Record<string, string> = {
    'IDs & Cards': 'ids-cards',
    Electronics: 'electronics',
    Tumblers: 'tumblers',
    'Wallets & Bags': 'wallets-bags',
    'Books & Notes': 'books-notes',
    Accessories: 'accessories',
    Other: 'other',
  };

  for (let i = 0; i < ITEM_CATEGORIES.length; i += 1) {
    const name = ITEM_CATEGORIES[i];
    await db
      .prepare(
        `INSERT INTO categories (id, name, sort_order) VALUES (?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order`
      )
      .run(categoryIds[name] ?? name.toLowerCase(), name, i + 1);
  }

  for (let i = 0; i < PLM_BUILDINGS.length; i += 1) {
    const b = PLM_BUILDINGS[i];
    await db
      .prepare(
        `INSERT INTO campus_locations (id, code, label, is_multi_story, pin_x, pin_y, coords_verified, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           code = excluded.code,
           label = excluded.label,
           is_multi_story = excluded.is_multi_story,
           pin_x = excluded.pin_x,
           pin_y = excluded.pin_y,
           coords_verified = excluded.coords_verified,
           sort_order = excluded.sort_order`
      )
      .run(b.id, b.code, b.selectLabel, b.isMultiStory, b.pinX, b.pinY, b.coordsVerified, i + 1);
  }
}

export async function recordCustodyLog(params: {
  itemId: string;
  actorUserId: string | null;
  action: string;
  custodyState?: string | null;
  deskLocation?: string | null;
  notes?: string | null;
}): Promise<void> {
  await db
    .prepare(
      `INSERT INTO custody_logs (id, item_id, actor_user_id, action, custody_state, desk_location, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      crypto.randomUUID(),
      params.itemId,
      params.actorUserId,
      params.action,
      params.custodyState ?? null,
      params.deskLocation ?? null,
      params.notes ?? null,
      new Date().toISOString()
    );
}

export async function recordAuditLog(params: {
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const payload = JSON.stringify(params.metadata ?? {});
  await db
    .prepare(
      `INSERT INTO audit_logs (id, actor_user_id, action, entity_type, entity_id, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      crypto.randomUUID(),
      params.actorUserId,
      params.action,
      params.entityType,
      params.entityId ?? null,
      payload,
      new Date().toISOString()
    );
}

export async function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextReset = new Date(nowMs + windowMs).toISOString();

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, count, reset_at)
       VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE
           WHEN rate_limits.reset_at <= ? THEN 1
           ELSE rate_limits.count + 1
         END,
         reset_at = CASE
           WHEN rate_limits.reset_at <= ? THEN excluded.reset_at
           ELSE rate_limits.reset_at
         END
       RETURNING count, reset_at`
    )
    .get<{ count: number; reset_at: string | Date }>(key, nextReset, nowIso, nowIso);

  const count = Number(row?.count ?? 1);
  if (count > limit) {
    const resetIso = row?.reset_at instanceof Date ? row.reset_at.toISOString() : String(row?.reset_at ?? nextReset);
    const retryAfterSec = Math.max(1, Math.ceil((Date.parse(resetIso) - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }

  return { allowed: true, retryAfterSec: 0 };
}

export interface ViewerContext {
  id: string;
  role: 'student' | 'moderator';
  isVerified: boolean;
  isSuspended?: boolean;
}

export interface JoinedItemRow {
  id: string;
  ticket_id: string;
  user_id: string;
  reporter_nickname: string;
  reporter_college: string;
  reporter_verified: number | boolean;
  type: 'lost' | 'found';
  status: PublicItemDTO['status'];
  title: string;
  category: string;
  category_other?: string | null;
  building: string;
  floor: string | null;
  landmark: string;
  pin_x: number;
  pin_y: number;
  event_at: string | Date;
  description: string;
  distinguishing_details: string | null;
  custody: 'with_finder' | 'surrendered' | null;
  desk_location: string | null;
  handover_notes: string | null;
  id_printed_name: string | null;
  id_name_mask: string | null;
  security_question: string | null;
  photo_url: string | null;
  preview_photo_url: string | null;
  photo_storage_path: string | null;
  preview_storage_path: string | null;
  is_privacy_blurred: number | boolean;
  auto_archives_at: string | Date;
  purge_photo_at: string | Date | null;
  picked_up_by_nickname: string | null;
  picked_up_by_college: string | null;
  picked_up_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function toIso(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

export function sanitizeItemForViewer(row: JoinedItemRow, viewer: ViewerContext | null): PublicItemDTO {
  const isSignedInVerified = Boolean(viewer && viewer.isVerified && !viewer.isSuspended);
  const isAuthorOrMod = Boolean(
    isSignedInVerified && (viewer!.id === String(row.user_id) || viewer!.role === 'moderator')
  );
  const isPrivacyBlurred = Boolean(row.is_privacy_blurred);
  const photoBlurredForViewer = isPrivacyBlurred && !isAuthorOrMod;
  const bld = getBuildingByCodeOrName(String(row.building));

  let exposedPhotoUrl: string | null = null;
  if (row.photo_url) {
    if (String(row.photo_url).startsWith('/assets/')) {
      exposedPhotoUrl = photoBlurredForViewer
        ? `/api/media/item/${String(row.id)}?variant=preview`
        : String(row.photo_url);
    } else if (isSignedInVerified && !photoBlurredForViewer) {
      exposedPhotoUrl = `/api/media/item/${String(row.id)}?variant=original`;
    } else {
      // Privacy-blurred items and unauthenticated/unverified viewers receive only ?variant=preview
      exposedPhotoUrl = `/api/media/item/${String(row.id)}?variant=preview`;
    }
  }

  return {
    id: String(row.id),
    ticketId: String(row.ticket_id),
    userId: String(row.user_id),
    reporterNickname: String(row.reporter_nickname),
    reporterCollege: String(row.reporter_college),
    reporterVerified: Boolean(row.reporter_verified),
    type: row.type,
    status: row.status,
    title: String(row.title),
    category: String(row.category),
    categoryOther: row.category_other ? String(row.category_other) : null,
    categoryLabel: getCategoryDisplayLabel(String(row.category), row.category_other ? String(row.category_other) : null),
    building: bld.code,
    buildingLabel: bld.selectLabel,
    floor: row.floor ? String(row.floor) : null,
    landmark: String(row.landmark),
    pinX: Number(row.pin_x),
    pinY: Number(row.pin_y),
    eventAt: toIso(row.event_at) ?? new Date().toISOString(),
    description: String(row.description),
    distinguishingDetails: isSignedInVerified && row.distinguishing_details ? String(row.distinguishing_details) : null,
    custody: row.custody,
    deskLocation: row.desk_location ? String(row.desk_location) : null,
    handoverNotes: isSignedInVerified && row.handover_notes ? String(row.handover_notes) : null,
    idNameMask: row.id_name_mask ? String(row.id_name_mask) : null,
    hasSecurityQuestion: Boolean(row.security_question),
    securityQuestion: isSignedInVerified && row.security_question ? String(row.security_question) : null,
    photoUrl: exposedPhotoUrl,
    isPrivacyBlurred,
    photoBlurredForViewer,
    autoArchivesAt: toIso(row.auto_archives_at) ?? new Date().toISOString(),
    purgePhotoAt: toIso(row.purge_photo_at),
    pickedUpByLabel:
      row.picked_up_by_nickname && row.picked_up_by_college
        ? `@${String(row.picked_up_by_nickname)} • ${String(row.picked_up_by_college)}`
        : null,
    pickedUpAt: toIso(row.picked_up_at),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

let lastMaintenanceRunMs = 0;

export async function isMediaStillReferenced(params: {
  excludeItemId?: string;
  excludeClaimId?: string;
  photoUrl?: string | null;
  originalStoragePath?: string | null;
  previewStoragePath?: string | null;
}): Promise<boolean> {
  const { origCandidates, prevCandidates } = collectStorageDeletionCandidates(params);
  const origPath = origCandidates[0] ?? params.originalStoragePath ?? null;
  const prevPath = prevCandidates[0] ?? params.previewStoragePath ?? null;
  const cleanUrl = params.photoUrl ?? null;

  if (!origPath && !prevPath && !cleanUrl) {
    return false;
  }

  const itemRef = await db
    .prepare(
      `SELECT id FROM items
       WHERE (? IS NULL OR id != ?)
         AND (
           (? IS NOT NULL AND photo_storage_path = ?)
           OR (? IS NOT NULL AND preview_storage_path = ?)
           OR (? IS NOT NULL AND photo_url = ?)
         )
       LIMIT 1`
    )
    .get<{ id: string }>(
      params.excludeItemId ?? null,
      params.excludeItemId ?? null,
      origPath,
      origPath,
      prevPath,
      prevPath,
      cleanUrl,
      cleanUrl
    );
  if (itemRef) return true;

  const claimRef = await db
    .prepare(
      `SELECT id FROM claims
       WHERE (? IS NULL OR id != ?)
         AND (
           (? IS NOT NULL AND proof_storage_path = ?)
           OR (? IS NOT NULL AND proof_photo_url = ?)
         )
       LIMIT 1`
    )
    .get<{ id: string }>(
      params.excludeClaimId ?? null,
      params.excludeClaimId ?? null,
      origPath,
      origPath,
      cleanUrl,
      cleanUrl
    );
  if (claimRef) return true;

  const uploadRef = await db
    .prepare(
      `SELECT id FROM media_uploads
       WHERE status IN ('pending', 'attached')
         AND NOT (
           (? IS NOT NULL AND attached_entity_type = 'item' AND attached_entity_id = ?)
           OR (? IS NOT NULL AND attached_entity_type = 'claim' AND attached_entity_id = ?)
         )
         AND (
           (? IS NOT NULL AND original_storage_path = ?)
           OR (? IS NOT NULL AND preview_storage_path = ?)
         )
       LIMIT 1`
    )
    .get<{ id: string }>(
      params.excludeItemId ?? null,
      params.excludeItemId ?? null,
      params.excludeClaimId ?? null,
      params.excludeClaimId ?? null,
      origPath,
      origPath,
      prevPath,
      prevPath
    );
  return Boolean(uploadRef);
}

const DEFAULT_MAINTENANCE_LEASE_TTL_MS = 60_000;
let activeMaintenanceInProcess = false;

export async function renewMaintenanceLock(
  lockName: string,
  ownerToken: string,
  leaseTtlMs = DEFAULT_MAINTENANCE_LEASE_TTL_MS
): Promise<boolean> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextLeaseUntil = new Date(nowMs + leaseTtlMs).toISOString();
  const res = await db
    .prepare(
      `UPDATE maintenance_locks
       SET locked_until = ?, updated_at = ?
       WHERE lock_name = ? AND owner_token = ? AND locked_until > ?`
    )
    .run(nextLeaseUntil, nowIso, lockName, ownerToken, nowIso);
  return res.changes === 1;
}

export async function enqueueMediaDeletionJob(params: {
  entityType: 'item' | 'claim' | 'media_upload';
  entityId?: string | null;
  photoUrl?: string | null;
  originalStoragePath?: string | null;
  previewStoragePath?: string | null;
}): Promise<string | null> {
  const { origCandidates, prevCandidates } = collectStorageDeletionCandidates(params);
  const origPath = origCandidates[0] ?? null;
  const prevPath = prevCandidates[0] ?? null;
  const cleanPhotoUrl =
    params.photoUrl && !params.photoUrl.startsWith('/assets/') ? params.photoUrl : null;

  if (!origPath && !prevPath && !cleanPhotoUrl) {
    return null;
  }

  const jobId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO media_deletion_jobs
       (id, entity_type, entity_id, photo_url, original_storage_path, preview_storage_path, status, attempts, last_error, next_retry_at, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, ?, ?, NULL)`
    )
    .run(
      jobId,
      params.entityType,
      params.entityId ?? null,
      cleanPhotoUrl,
      origPath,
      prevPath,
      nowIso,
      nowIso,
      nowIso
    );
  return jobId;
}

export async function processMediaDeletionJob(
  jobId: string,
  deleteMediaFn: typeof deleteStoredMediaObject = deleteStoredMediaObject
): Promise<{ completed: boolean; error?: string }> {
  const job = await db
    .prepare(
      `SELECT id, entity_type, entity_id, photo_url, original_storage_path, preview_storage_path, status, attempts
       FROM media_deletion_jobs
       WHERE id = ?`
    )
    .get<{
      id: string;
      entity_type: string;
      entity_id: string | null;
      photo_url: string | null;
      original_storage_path: string | null;
      preview_storage_path: string | null;
      status: string;
      attempts: number;
    }>(jobId);

  if (!job || job.status === 'completed') {
    return { completed: true };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextAttempts = Number(job.attempts ?? 0) + 1;

  try {
    const stillReferenced = await isMediaStillReferenced({
      photoUrl: job.photo_url,
      originalStoragePath: job.original_storage_path,
      previewStoragePath: job.preview_storage_path,
    });
    if (!stillReferenced) {
      await deleteMediaFn({
        photoUrl: job.photo_url,
        originalStoragePath: job.original_storage_path,
        previewStoragePath: job.preview_storage_path,
      });
    }

    await db
      .prepare(
        `UPDATE media_deletion_jobs
         SET status = 'completed', attempts = ?, last_error = NULL, updated_at = ?, completed_at = ?
         WHERE id = ?`
      )
      .run(nextAttempts, nowIso, nowIso, jobId);

    return { completed: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Storage purge failure';
    const backoffMs = Math.min(60 * 60 * 1000, 30_000 * 2 ** Math.min(Number(job.attempts ?? 0), 6));
    const nextRetryIso = new Date(nowMs + backoffMs).toISOString();

    await db
      .prepare(
        `UPDATE media_deletion_jobs
         SET status = 'failed', attempts = ?, last_error = ?, next_retry_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextAttempts, msg.slice(0, 500), nextRetryIso, nowIso, jobId);

    return { completed: false, error: msg };
  }
}

export async function processPendingMediaDeletionJobs(options?: {
  limit?: number;
  deleteMediaFn?: typeof deleteStoredMediaObject;
}): Promise<{ completed: number; failed: number }> {
  const nowIso = new Date().toISOString();
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
  const dueJobs = await db
    .prepare(
      `SELECT id FROM media_deletion_jobs
       WHERE status IN ('pending', 'failed') AND next_retry_at <= ?
       ORDER BY next_retry_at ASC, created_at ASC
       LIMIT ?`
    )
    .all<{ id: string }>(nowIso, limit);

  let completed = 0;
  let failed = 0;
  for (const job of dueJobs) {
    const res = await processMediaDeletionJob(String(job.id), options?.deleteMediaFn);
    if (res.completed) {
      completed += 1;
    } else {
      failed += 1;
    }
  }
  return { completed, failed };
}

export async function runLifecycleMaintenance(
  force = false,
  options?: {
    leaseTtlMs?: number;
    beforeEachPurgeItem?: (itemId: string) => Promise<void>;
    deleteMediaFn?: typeof deleteStoredMediaObject;
    uploadOrphanMaxAgeMs?: number;
  }
): Promise<{
  purgedPhotos: number;
  archivedItems: number;
  purgeFailures: number;
  skippedLock?: boolean;
  leaseLost?: boolean;
}> {
  if (activeMaintenanceInProcess) {
    return { purgedPhotos: 0, archivedItems: 0, purgeFailures: 0, skippedLock: true };
  }

  const nowMs = Date.now();
  if (!force && nowMs - lastMaintenanceRunMs < 5 * 60 * 1000) {
    return { purgedPhotos: 0, archivedItems: 0, purgeFailures: 0 };
  }

  activeMaintenanceInProcess = true;
  const lockName = 'lifecycle_maintenance';
  const ownerToken = crypto.randomUUID();
  const leaseTtlMs = Math.max(20, options?.leaseTtlMs ?? DEFAULT_MAINTENANCE_LEASE_TTL_MS);
  const nowIso = new Date(nowMs).toISOString();
  const leaseUntilIso = new Date(nowMs + leaseTtlMs).toISOString();

  let lockAcquired = false;
  let renewTimer: ReturnType<typeof setInterval> | null = null;
  let leaseLost = false;
  let renewalQueue: Promise<void> = Promise.resolve();

  const scheduleLeaseRenewal = (): Promise<boolean> => {
    const checkPromise = renewalQueue.then(async () => {
      if (leaseLost) return false;
      try {
        const ok = await renewMaintenanceLock(lockName, ownerToken, leaseTtlMs);
        if (!ok) {
          leaseLost = true;
        }
        return ok;
      } catch {
        leaseLost = true;
        return false;
      }
    });
    renewalQueue = checkPromise.then(
      () => undefined,
      () => undefined
    );
    return checkPromise;
  };

  try {
    const lockRow = await db
      .prepare(
        `INSERT INTO maintenance_locks (lock_name, owner_token, locked_until, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(lock_name) DO UPDATE SET
           owner_token = CASE
             WHEN maintenance_locks.locked_until <= ? THEN excluded.owner_token
             ELSE maintenance_locks.owner_token
           END,
           locked_until = CASE
             WHEN maintenance_locks.locked_until <= ? THEN excluded.locked_until
             ELSE maintenance_locks.locked_until
           END,
           updated_at = CASE
             WHEN maintenance_locks.locked_until <= ? THEN excluded.updated_at
             ELSE maintenance_locks.updated_at
           END
         RETURNING owner_token`
      )
      .get<{ owner_token: string }>(lockName, ownerToken, leaseUntilIso, nowIso, nowIso, nowIso, nowIso);

    if (!lockRow || String(lockRow.owner_token) !== ownerToken) {
      return { purgedPhotos: 0, archivedItems: 0, purgeFailures: 0, skippedLock: true };
    }

    lockAcquired = true;
    lastMaintenanceRunMs = nowMs;

    const renewIntervalMs = Math.max(10, Math.floor(leaseTtlMs / 3));
    renewTimer = setInterval(() => {
      void scheduleLeaseRenewal();
    }, renewIntervalMs);
    if (typeof renewTimer.unref === 'function') {
      renewTimer.unref();
    }

    const purgeItemRows = await db
      .prepare(
        `SELECT id, photo_url, photo_storage_path, preview_storage_path FROM items
         WHERE status = 'returned' AND purge_photo_at IS NOT NULL AND purge_photo_at <= ?
           AND (photo_url IS NOT NULL OR photo_storage_path IS NOT NULL OR preview_storage_path IS NOT NULL)
         ORDER BY purge_photo_at ASC
         LIMIT 50`
      )
      .all<{
        id: string;
        photo_url: string | null;
        photo_storage_path: string | null;
        preview_storage_path: string | null;
      }>(nowIso);

    let purgedPhotos = 0;
    let purgeFailures = 0;

    for (const row of purgeItemRows) {
      const itemId = String(row.id);
      if (options?.beforeEachPurgeItem) {
        await options.beforeEachPurgeItem(itemId);
      }
      if (!(await scheduleLeaseRenewal())) {
        return { purgedPhotos, archivedItems: 0, purgeFailures, leaseLost: true };
      }

      const queuedJobIds: string[] = [];

      try {
        await withTransaction(async () => {
          const leaseStillValid = await renewMaintenanceLock(lockName, ownerToken, leaseTtlMs);
          if (!leaseStillValid) {
            leaseLost = true;
            throw new Error('MAINTENANCE_LEASE_LOST');
          }

          const claimPhotos = await db
            .prepare(
              'SELECT id, proof_photo_url, proof_storage_path FROM claims WHERE item_id = ? AND (proof_photo_url IS NOT NULL OR proof_storage_path IS NOT NULL)'
            )
            .all<{ id: string; proof_photo_url: string | null; proof_storage_path: string | null }>(itemId);

          for (const c of claimPhotos) {
            const claimId = String(c.id);
            const { origCandidates: claimOrig } = collectStorageDeletionCandidates({
              photoUrl: c.proof_photo_url,
              originalStoragePath: c.proof_storage_path,
            });
            await db
              .prepare('UPDATE claims SET proof_photo_url = NULL, proof_storage_path = NULL, updated_at = ? WHERE id = ?')
              .run(nowIso, claimId);
            if (claimOrig[0]) {
              await db
                .prepare(`UPDATE media_uploads SET status = 'purged', purged_at = ? WHERE original_storage_path = ?`)
                .run(nowIso, claimOrig[0]);
            }
            const jobId = await enqueueMediaDeletionJob({
              entityType: 'claim',
              entityId: claimId,
              photoUrl: c.proof_photo_url,
              originalStoragePath: c.proof_storage_path,
            });
            if (jobId) queuedJobIds.push(jobId);
          }

          const { origCandidates: itemOrig, prevCandidates: itemPrev } = collectStorageDeletionCandidates({
            photoUrl: row.photo_url,
            originalStoragePath: row.photo_storage_path,
            previewStoragePath: row.preview_storage_path,
          });
          await db
            .prepare(
              `UPDATE items
               SET photo_url = NULL, preview_photo_url = NULL, photo_storage_path = NULL, preview_storage_path = NULL, updated_at = ?
               WHERE id = ?`
            )
            .run(nowIso, itemId);
          if (itemOrig[0] || itemPrev[0]) {
            await db
              .prepare(
                `UPDATE media_uploads
                 SET status = 'purged', purged_at = ?
                 WHERE (? IS NOT NULL AND original_storage_path = ?)
                    OR (? IS NOT NULL AND preview_storage_path = ?)`
              )
              .run(
                nowIso,
                itemOrig[0] ?? null,
                itemOrig[0] ?? null,
                itemPrev[0] ?? null,
                itemPrev[0] ?? null
              );
          }
          const itemJobId = await enqueueMediaDeletionJob({
            entityType: 'item',
            entityId: itemId,
            photoUrl: row.photo_url,
            originalStoragePath: row.photo_storage_path,
            previewStoragePath: row.preview_storage_path,
          });
          if (itemJobId) queuedJobIds.push(itemJobId);

          await recordAuditLog({
            actorUserId: null,
            action: 'photo_purged_7d',
            entityType: 'item',
            entityId: itemId,
            metadata: { reason: '7-day post-return photo deletion policy' },
          });
        });
      } catch (err) {
        if (err instanceof Error && err.message === 'MAINTENANCE_LEASE_LOST') {
          return { purgedPhotos, archivedItems: 0, purgeFailures, leaseLost: true };
        }
        throw err;
      }

      purgedPhotos += 1;
      for (const jobId of queuedJobIds) {
        const jobRes = await processMediaDeletionJob(jobId, options?.deleteMediaFn);
        if (!jobRes.completed) {
          purgeFailures += 1;
          console.error(`7-day photo storage purge deferred for item ${itemId}:`, jobRes.error ?? 'Purge error');
          await recordAuditLog({
            actorUserId: null,
            action: 'photo_purge_failed',
            entityType: 'item',
            entityId: itemId,
            metadata: { error: jobRes.error ?? 'Storage purge failure' },
          });
        }
      }
    }

    if (!(await scheduleLeaseRenewal())) {
      return { purgedPhotos, archivedItems: 0, purgeFailures, leaseLost: true };
    }

    // Expire unattached pending uploads older than 24h (or configured max age)
    const uploadMaxAgeMs = Math.max(0, options?.uploadOrphanMaxAgeMs ?? 24 * 60 * 60 * 1000);
    const uploadCutoffIso = new Date(nowMs - uploadMaxAgeMs).toISOString();
    const staleUploads = await db
      .prepare(
        `SELECT id, original_storage_path, preview_storage_path
         FROM media_uploads
         WHERE status = 'pending' AND created_at <= ?
         ORDER BY created_at ASC
         LIMIT 50`
      )
      .all<{ id: string; original_storage_path: string; preview_storage_path: string }>(uploadCutoffIso);

    if (staleUploads.length > 0) {
      await withTransaction(async () => {
        for (const u of staleUploads) {
          await db
            .prepare(`UPDATE media_uploads SET status = 'purged', purged_at = ? WHERE id = ? AND status = 'pending'`)
            .run(nowIso, u.id);
          await enqueueMediaDeletionJob({
            entityType: 'media_upload',
            entityId: u.id,
            originalStoragePath: u.original_storage_path,
            previewStoragePath: u.preview_storage_path,
          });
        }
      });
    }

    const pendingJobResults = await processPendingMediaDeletionJobs({
      limit: 50,
      deleteMediaFn: options?.deleteMediaFn,
    });
    purgeFailures += pendingJobResults.failed;

    if (!(await scheduleLeaseRenewal())) {
      return { purgedPhotos, archivedItems: 0, purgeFailures, leaseLost: true };
    }

    const archiveRes = await db
      .prepare(
        `UPDATE items SET status = 'archived', updated_at = ?
         WHERE id IN (
           SELECT id FROM items
           WHERE status IN ('unclaimed', 'missing') AND auto_archives_at <= ?
           LIMIT 200
         )`
      )
      .run(nowIso, nowIso);

    if (archiveRes.changes > 0) {
      await recordAuditLog({
        actorUserId: null,
        action: 'items_auto_archived_45d',
        entityType: 'item',
        entityId: null,
        metadata: { count: archiveRes.changes },
      });
    }

    await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
    await db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?').run(nowIso);

    return {
      purgedPhotos,
      archivedItems: archiveRes.changes,
      purgeFailures,
      ...(leaseLost ? { leaseLost: true } : {}),
    };
  } finally {
    if (renewTimer) {
      clearInterval(renewTimer);
    }
    await renewalQueue.catch(() => {});
    if (lockAcquired) {
      try {
        await db
          .prepare('DELETE FROM maintenance_locks WHERE lock_name = ? AND owner_token = ?')
          .run(lockName, ownerToken);
      } catch {
        // TTL lease ensures eventual release
      }
    }
    activeMaintenanceInProcess = false;
  }
}

export const ITEM_SELECT_SQL = `
  SELECT
    i.*,
    u.nickname AS reporter_nickname,
    u.college AS reporter_college,
    u.is_verified AS reporter_verified,
    pu.nickname AS picked_up_by_nickname,
    pu.college AS picked_up_by_college
  FROM items i
  JOIN profiles u ON u.id = i.user_id
  LEFT JOIN profiles pu ON pu.id = i.picked_up_by_user_id
`;
