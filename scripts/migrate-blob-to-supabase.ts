/**
 * Non-destructive Vercel Blob / Legacy Uploads -> Supabase Storage migration script.
 *
 * - Scans Supabase PostgreSQL `items.photo_url` and `claims.proof_photo_url` for legacy Vercel Blob
 *   (`*.blob.vercel-storage.com`) or `/uploads/*` URLs.
 * - Downloads each source file into `data/backups/blob-backup-<timestamp>/` BEFORE uploading.
 * - Strips EXIF metadata, stores the original in Supabase private `item-originals` bucket,
 *   and uploads a Gaussian-blurred JPEG preview into Supabase private `item-previews` bucket.
 * - Updates Supabase records idempotently.
 * - NEVER deletes source Vercel Blob objects.
 *
 * Usage:
 *   npx tsx scripts/migrate-blob-to-supabase.ts
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import {
  detectImageMimeFromBytes,
  uploadMediaWithBlurredPreview,
} from '../server/storage.ts';
import { buildPostgresSslConfig } from '../server/db.ts';
import { getEnv } from '../server/env.ts';

async function downloadLegacyFile(url: string): Promise<Buffer | null> {
  if (url.startsWith('/uploads/')) {
    const localPath = path.resolve(process.cwd(), 'data', 'uploads', path.basename(url));
    if (!fs.existsSync(localPath)) return null;
    return fs.readFileSync(localPath);
  }
  if (url.startsWith('https://')) {
    const headers: Record<string, string> = {};
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      headers.Authorization = `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`;
    }
    const resp = await fetch(url, { headers });
    if (!resp.ok) {
      throw new Error(`Failed downloading ${url} (${resp.status})`);
    }
    return Buffer.from(await resp.arrayBuffer());
  }
  return null;
}

async function run(): Promise<void> {
  const env = getEnv();
  if (!env.supabase) {
    throw new Error('SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_DATABASE_URL must be configured.');
  }

  const backupDir = path.resolve(process.cwd(), 'data', 'backups', `blob-backup-${Date.now()}`);
  fs.mkdirSync(backupDir, { recursive: true });

  const pool = new Pool({
    connectionString: env.supabase.databaseUrl,
    ssl: buildPostgresSslConfig(env.supabase.databaseUrl),
  });

  try {
    const itemRows = await pool.query<{ id: string; ticket_id: string; photo_url: string }>(
      `SELECT id, ticket_id, photo_url FROM public.items
       WHERE photo_url IS NOT NULL
         AND photo_url NOT LIKE '/assets/%'
         AND photo_storage_path IS NULL`
    );

    let migratedItems = 0;
    for (const row of itemRows.rows) {
      const buf = await downloadLegacyFile(row.photo_url);
      if (!buf) continue;
      const mime = detectImageMimeFromBytes(buf);
      if (!mime) {
        console.warn(`Skipping non-image legacy media on item ${row.ticket_id}`);
        continue;
      }

      fs.writeFileSync(path.resolve(backupDir, `item-${row.ticket_id}-${path.basename(row.photo_url.split('?')[0])}`), buf);
      const uploaded = await uploadMediaWithBlurredPreview(buf, mime);

      await pool.query(
        `UPDATE public.items
         SET photo_url = $1, preview_photo_url = $2, photo_storage_path = $3, preview_storage_path = $4, updated_at = NOW()
         WHERE id = $5`,
        [uploaded.originalApiUrl, uploaded.previewApiUrl, uploaded.originalStoragePath, uploaded.previewStoragePath, row.id]
      );
      migratedItems += 1;
    }

    const claimRows = await pool.query<{ id: string; claim_code: string; proof_photo_url: string }>(
      `SELECT id, claim_code, proof_photo_url FROM public.claims
       WHERE proof_photo_url IS NOT NULL
         AND proof_photo_url NOT LIKE '/assets/%'
         AND proof_storage_path IS NULL`
    );

    let migratedClaims = 0;
    for (const row of claimRows.rows) {
      const buf = await downloadLegacyFile(row.proof_photo_url);
      if (!buf) continue;
      const mime = detectImageMimeFromBytes(buf);
      if (!mime) continue;

      fs.writeFileSync(path.resolve(backupDir, `claim-${row.claim_code}-${path.basename(row.proof_photo_url.split('?')[0])}`), buf);
      const uploaded = await uploadMediaWithBlurredPreview(buf, mime);

      await pool.query(
        `UPDATE public.claims
         SET proof_photo_url = $1, proof_storage_path = $2, updated_at = NOW()
         WHERE id = $3`,
        [uploaded.originalApiUrl, uploaded.originalStoragePath, row.id]
      );
      migratedClaims += 1;
    }

    console.log(
      `Blob migration complete: ${migratedItems} item photos and ${migratedClaims} claim proofs migrated to Supabase Storage. Backups saved at ${backupDir}. Source blobs untouched.`
    );
  } finally {
    await pool.end();
  }
}

run().catch((err) => {
  console.error('Blob migration failed:', err);
  process.exit(1);
});
