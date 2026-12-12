import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { getEnv } from './env.ts';
import { getSupabaseAdmin, SUPABASE_BUCKETS } from './supabase.ts';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOAD_DIR = path.resolve(DATA_DIR, 'uploads');
export const ORIGINALS_DIR = path.resolve(UPLOAD_DIR, 'originals');
export const PREVIEWS_DIR = path.resolve(UPLOAD_DIR, 'previews');
export const PUBLIC_ASSETS_DIR = path.resolve(process.cwd(), 'public', 'assets');

export const ALLOWED_MIME_EXT: Record<'image/png' | 'image/jpeg' | 'image/webp', string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

export type SupportedImageMime = keyof typeof ALLOWED_MIME_EXT;

export function detectImageMimeFromBytes(buf: Buffer): SupportedImageMime | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export async function sanitizeAndGeneratePreview(
  rawBuf: Buffer,
  mime: SupportedImageMime
): Promise<{ cleanOriginal: Buffer; blurredPreview: Buffer; ext: string }> {
  const rotated = sharp(rawBuf, { limitInputPixels: 25_000_000 }).rotate();
  let cleanOriginal: Buffer;
  if (mime === 'image/png') {
    cleanOriginal = await rotated.clone().png({ compressionLevel: 8 }).toBuffer();
  } else if (mime === 'image/webp') {
    cleanOriginal = await rotated.clone().webp({ quality: 88 }).toBuffer();
  } else {
    cleanOriginal = await rotated.clone().jpeg({ quality: 88, mozjpeg: true }).toBuffer();
  }

  const blurredPreview = await rotated
    .clone()
    .resize({ width: 520, withoutEnlargement: true })
    .blur(18)
    .jpeg({ quality: 72 })
    .toBuffer();

  return {
    cleanOriginal,
    blurredPreview,
    ext: ALLOWED_MIME_EXT[mime],
  };
}

export async function generateBlurredAssetPreview(assetRelativeUrl: string): Promise<Buffer | null> {
  if (!assetRelativeUrl.startsWith('/assets/')) return null;
  const cleanRel = assetRelativeUrl.replace(/^\/assets\//, '');
  const resolved = path.resolve(PUBLIC_ASSETS_DIR, cleanRel);
  if (!resolved.startsWith(PUBLIC_ASSETS_DIR + path.sep) || !fs.existsSync(resolved)) {
    return null;
  }
  return sharp(resolved)
    .rotate()
    .resize({ width: 520, withoutEnlargement: true })
    .blur(18)
    .jpeg({ quality: 72 })
    .toBuffer();
}

const UUID_SEGMENT = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ORIGINAL_FILE_KEY_RE = new RegExp(`^${UUID_SEGMENT}\\.(png|jpg|webp)$`, 'i');
const PREVIEW_FILE_KEY_RE = new RegExp(`^${UUID_SEGMENT}\\.jpg$`, 'i');
const ORIGINAL_STORAGE_PATH_RE = new RegExp(`^originals/${UUID_SEGMENT}\\.(png|jpg|webp)$`, 'i');
const PREVIEW_STORAGE_PATH_RE = new RegExp(`^previews/${UUID_SEGMENT}\\.jpg$`, 'i');

export class InvalidStoragePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStoragePathError';
  }
}

export class PartialUploadCleanupError extends Error {
  readonly orphanedPath: string;
  readonly uploadError: string;
  readonly cleanupError: string;

  constructor(params: { orphanedPath: string; uploadError: string; cleanupError: string }) {
    super(
      `Preview upload failed (${params.uploadError}); cleanup of partial original '${params.orphanedPath}' also failed (${params.cleanupError}). Retry removal of '${params.orphanedPath}'.`
    );
    this.name = 'PartialUploadCleanupError';
    this.orphanedPath = params.orphanedPath;
    this.uploadError = params.uploadError;
    this.cleanupError = params.cleanupError;
  }
}

export function validateStorageObjectPath(
  storagePath: unknown,
  expectedBucket: 'originals' | 'previews'
): string {
  if (typeof storagePath !== 'string') {
    throw new InvalidStoragePathError(`Invalid ${expectedBucket} storage path: expected string.`);
  }
  if (
    !storagePath ||
    storagePath !== storagePath.trim() ||
    storagePath.length > 160 ||
    storagePath.includes('\0') ||
    storagePath.includes('\\') ||
    storagePath.includes('..') ||
    storagePath.includes('://') ||
    storagePath.includes('?') ||
    storagePath.includes('#') ||
    storagePath.startsWith('/')
  ) {
    throw new InvalidStoragePathError(
      `Invalid ${expectedBucket} storage path: traversal or forbidden characters detected.`
    );
  }

  const re = expectedBucket === 'originals' ? ORIGINAL_STORAGE_PATH_RE : PREVIEW_STORAGE_PATH_RE;
  if (!re.test(storagePath)) {
    throw new InvalidStoragePathError(
      `Invalid ${expectedBucket} storage path '${storagePath}': unexpected prefix or filename format.`
    );
  }
  return storagePath;
}

export interface StoredMediaResult {
  fileKey: string;
  originalStoragePath: string;
  previewStoragePath: string;
  originalApiUrl: string;
  previewApiUrl: string;
  mime: SupportedImageMime;
}

export interface MediaUploadAdapter {
  uploadOriginal(storagePath: string, data: Buffer, mime: SupportedImageMime): Promise<{ error?: { message: string } | null }>;
  uploadPreview(storagePath: string, data: Buffer): Promise<{ error?: { message: string } | null }>;
  removeOriginal(storagePath: string): Promise<{ error?: { message: string } | null }>;
}

export async function uploadMediaWithBlurredPreview(
  rawBuf: Buffer,
  mime: SupportedImageMime,
  customAdapter?: MediaUploadAdapter
): Promise<StoredMediaResult> {
  const env = getEnv();
  const { cleanOriginal, blurredPreview, ext } = await sanitizeAndGeneratePreview(rawBuf, mime);
  const fileId = crypto.randomUUID();
  const fileKey = `${fileId}.${ext}`;
  const originalStoragePath = validateStorageObjectPath(`originals/${fileKey}`, 'originals');
  const previewStoragePath = validateStorageObjectPath(`previews/${fileId}.jpg`, 'previews');

  const supabase = customAdapter ? null : getSupabaseAdmin();
  const adapter: MediaUploadAdapter | null =
    customAdapter ??
    (supabase
      ? {
          uploadOriginal: (storagePath, data, contentType) =>
            supabase.storage
              .from(SUPABASE_BUCKETS.originals)
              .upload(storagePath, data, { contentType, upsert: false }),
          uploadPreview: (storagePath, data) =>
            supabase.storage
              .from(SUPABASE_BUCKETS.previews)
              .upload(storagePath, data, { contentType: 'image/jpeg', upsert: false }),
          removeOriginal: (storagePath) =>
            supabase.storage.from(SUPABASE_BUCKETS.originals).remove([storagePath]),
        }
      : null);

  if (adapter) {
    const origRes = await adapter.uploadOriginal(originalStoragePath, cleanOriginal, mime);
    if (origRes.error) {
      throw new Error(`Supabase original upload failed: ${origRes.error.message}`);
    }

    let prevErrorMessage: string | null = null;
    try {
      const prevRes = await adapter.uploadPreview(previewStoragePath, blurredPreview);
      if (prevRes.error) {
        prevErrorMessage = prevRes.error.message;
      }
    } catch (err) {
      prevErrorMessage = err instanceof Error ? err.message : 'Preview upload exception';
    }

    if (prevErrorMessage) {
      let cleanupErrorMsg: string | null = null;
      try {
        const cleanupRes = await adapter.removeOriginal(originalStoragePath);
        if (cleanupRes.error) {
          cleanupErrorMsg = cleanupRes.error.message;
        }
      } catch (cleanupErr) {
        cleanupErrorMsg =
          cleanupErr instanceof Error ? cleanupErr.message : 'Partial original cleanup exception';
      }

      if (cleanupErrorMsg) {
        throw new PartialUploadCleanupError({
          orphanedPath: originalStoragePath,
          uploadError: prevErrorMessage,
          cleanupError: cleanupErrorMsg,
        });
      }
      throw new Error(`Supabase preview upload failed: ${prevErrorMessage}`);
    }

    return {
      fileKey,
      originalStoragePath,
      previewStoragePath,
      originalApiUrl: `/api/media/file/${fileKey}`,
      previewApiUrl: `/api/media/preview/${fileId}.jpg`,
      mime,
    };
  }

  if (env.isProduction) {
    throw new Error('Supabase Storage (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) is required in production.');
  }

  fs.mkdirSync(ORIGINALS_DIR, { recursive: true });
  fs.mkdirSync(PREVIEWS_DIR, { recursive: true });
  const origDest = path.resolve(ORIGINALS_DIR, fileKey);
  const prevDest = path.resolve(PREVIEWS_DIR, `${fileId}.jpg`);
  fs.writeFileSync(origDest, cleanOriginal);
  try {
    fs.writeFileSync(prevDest, blurredPreview);
  } catch (err) {
    const uploadErrMsg = err instanceof Error ? err.message : 'Local preview write failed';
    try {
      if (fs.existsSync(origDest)) fs.unlinkSync(origDest);
    } catch (cleanupErr) {
      throw new PartialUploadCleanupError({
        orphanedPath: originalStoragePath,
        uploadError: uploadErrMsg,
        cleanupError: cleanupErr instanceof Error ? cleanupErr.message : 'Local unlink failed',
      });
    }
    throw err;
  }

  return {
    fileKey,
    originalStoragePath,
    previewStoragePath,
    originalApiUrl: `/api/media/file/${fileKey}`,
    previewApiUrl: `/api/media/preview/${fileId}.jpg`,
    mime,
  };
}

export async function readOriginalStorageBuffer(storagePath: string): Promise<{ buffer: Buffer; mime: string } | null> {
  const validPath = validateStorageObjectPath(storagePath, 'originals');
  const ext = path.extname(validPath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';

  const supabase = getSupabaseAdmin();
  if (supabase) {
    const res = await supabase.storage.from(SUPABASE_BUCKETS.originals).download(validPath);
    if (res.error || !res.data) return null;
    const arr = await res.data.arrayBuffer();
    return { buffer: Buffer.from(arr), mime };
  }

  const safeName = validPath.slice('originals/'.length);
  const resolved = path.resolve(ORIGINALS_DIR, safeName);
  if (!resolved.startsWith(ORIGINALS_DIR + path.sep) || !fs.existsSync(resolved)) {
    return null;
  }
  return { buffer: fs.readFileSync(resolved), mime };
}

export async function readPreviewStorageBuffer(storagePath: string): Promise<Buffer | null> {
  const validPath = validateStorageObjectPath(storagePath, 'previews');
  const supabase = getSupabaseAdmin();
  if (supabase) {
    const res = await supabase.storage.from(SUPABASE_BUCKETS.previews).download(validPath);
    if (res.error || !res.data) return null;
    const arr = await res.data.arrayBuffer();
    return Buffer.from(arr);
  }

  const safeName = validPath.slice('previews/'.length);
  const resolved = path.resolve(PREVIEWS_DIR, safeName);
  if (!resolved.startsWith(PREVIEWS_DIR + path.sep) || !fs.existsSync(resolved)) {
    return null;
  }
  return fs.readFileSync(resolved);
}

export async function getSignedOriginalUrl(storagePath: string, expiresInSeconds = 120): Promise<string | null> {
  const validPath = validateStorageObjectPath(storagePath, 'originals');
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;
  const res = await supabase.storage.from(SUPABASE_BUCKETS.originals).createSignedUrl(validPath, expiresInSeconds);
  if (res.error || !res.data?.signedUrl) return null;
  return res.data.signedUrl;
}

export async function getSignedPreviewUrl(storagePath: string, expiresInSeconds = 120): Promise<string | null> {
  const validPath = validateStorageObjectPath(storagePath, 'previews');
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;
  const res = await supabase.storage.from(SUPABASE_BUCKETS.previews).createSignedUrl(validPath, expiresInSeconds);
  if (res.error || !res.data?.signedUrl) return null;
  return res.data.signedUrl;
}

export function collectStorageDeletionCandidates(params: {
  photoUrl?: string | null;
  originalStoragePath?: string | null;
  previewStoragePath?: string | null;
}): { origCandidates: string[]; prevCandidates: string[] } {
  const origCandidates = new Set<string>();
  const prevCandidates = new Set<string>();

  if (params.originalStoragePath) {
    origCandidates.add(validateStorageObjectPath(params.originalStoragePath, 'originals'));
  }
  if (params.previewStoragePath) {
    prevCandidates.add(validateStorageObjectPath(params.previewStoragePath, 'previews'));
  }
  if (params.photoUrl && params.photoUrl.startsWith('/api/media/file/')) {
    const fileKey = params.photoUrl.slice('/api/media/file/'.length);
    if (!ORIGINAL_FILE_KEY_RE.test(fileKey)) {
      throw new InvalidStoragePathError(`Invalid media URL file key in '${params.photoUrl}'.`);
    }
    origCandidates.add(validateStorageObjectPath(`originals/${fileKey}`, 'originals'));
    const stem = fileKey.replace(/\.[^.]+$/, '');
    prevCandidates.add(validateStorageObjectPath(`previews/${stem}.jpg`, 'previews'));
  }

  return {
    origCandidates: [...origCandidates],
    prevCandidates: [...prevCandidates],
  };
}

export async function deleteStoredMediaObject(params: {
  photoUrl?: string | null;
  originalStoragePath?: string | null;
  previewStoragePath?: string | null;
}): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { origCandidates, prevCandidates } = collectStorageDeletionCandidates(params);

  if (supabase) {
    const failures: string[] = [];
    if (origCandidates.length > 0) {
      const res = await supabase.storage.from(SUPABASE_BUCKETS.originals).remove(origCandidates);
      if (res.error) {
        failures.push(`originals [${origCandidates.join(', ')}]: ${res.error.message}`);
      }
    }
    if (prevCandidates.length > 0) {
      const res = await supabase.storage.from(SUPABASE_BUCKETS.previews).remove(prevCandidates);
      if (res.error) {
        failures.push(`previews [${prevCandidates.join(', ')}]: ${res.error.message}`);
      }
    }
    if (failures.length > 0) {
      throw new Error(`Supabase media deletion failed (${failures.join('; ')})`);
    }
    return;
  }

  for (const rel of origCandidates) {
    const validRel = validateStorageObjectPath(rel, 'originals');
    const target = path.resolve(ORIGINALS_DIR, validRel.slice('originals/'.length));
    if (target.startsWith(ORIGINALS_DIR + path.sep) && fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  }
  for (const rel of prevCandidates) {
    const validRel = validateStorageObjectPath(rel, 'previews');
    const target = path.resolve(PREVIEWS_DIR, validRel.slice('previews/'.length));
    if (target.startsWith(PREVIEWS_DIR + path.sep) && fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  }
}

export function isAllowedMediaUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (
    !trimmed ||
    trimmed.length > 500 ||
    trimmed.includes('..') ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return false;
  }
  if (trimmed.startsWith('/assets/')) {
    return /^\/assets\/[A-Za-z0-9._/-]+$/.test(trimmed);
  }
  if (trimmed.startsWith('/api/media/file/')) {
    return ORIGINAL_FILE_KEY_RE.test(trimmed.slice('/api/media/file/'.length));
  }
  if (trimmed.startsWith('/api/media/preview/')) {
    return PREVIEW_FILE_KEY_RE.test(trimmed.slice('/api/media/preview/'.length));
  }
  return false;
}
