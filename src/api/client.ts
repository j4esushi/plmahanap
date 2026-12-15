export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`,
      res.status,
      data
    );
  }
  return data as T;
}

/** Largest original file we will attempt to process in the browser before compressing. */
const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;
/**
 * Upload payloads are sent as base64 JSON. Vercel Functions reject request bodies over 4.5 MB,
 * so encoded images are kept under ~2.8 MB (≈3.8 MB as base64). The server enforces 3 MB.
 */
const MAX_UPLOAD_IMAGE_BYTES = Math.floor(2.8 * 1024 * 1024);
const PASSTHROUGH_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_DIMENSION = 2000;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read selected file.'));
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(blob);
  });
}

async function decodeImage(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      // fall back to <img> decoding below
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('This image format is not supported. Please choose a PNG, JPG, or WebP photo.');
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/**
 * Downscales and re-encodes large photos (including phone camera images) so the upload fits
 * within the serverless request-size limit. Small PNG/JPG/WebP files are sent unchanged.
 */
export async function compressImageForUpload(file: File): Promise<Blob> {
  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error('Image must be 20MB or smaller.');
  }
  if (PASSTHROUGH_TYPES.has(file.type) && file.size <= MAX_UPLOAD_IMAGE_BYTES) {
    return file;
  }

  const decoded = await decodeImage(file);
  try {
    for (const maxDim of [MAX_IMAGE_DIMENSION, 1600, 1200]) {
      const scale = Math.min(1, maxDim / Math.max(decoded.width, decoded.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(decoded.width * scale));
      canvas.height = Math.max(1, Math.round(decoded.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Your browser could not process this image.');
      ctx.fillStyle = '#ffffff'; // JPEG has no alpha channel
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.75, 0.65]) {
        const blob = await canvasToBlob(canvas, quality);
        if (blob && blob.size <= MAX_UPLOAD_IMAGE_BYTES) return blob;
      }
    }
  } finally {
    decoded.close();
  }
  throw new Error('This image is too large to upload. Please choose a smaller photo.');
}

/** Compresses a photo and returns it as a data URL, ready to send inside a JSON request. */
export async function imageFileToDataUrl(file: File): Promise<string> {
  return blobToDataUrl(await compressImageForUpload(file));
}

export async function uploadImageFile(file: File): Promise<string> {
  const prepared = await compressImageForUpload(file);
  const dataUrl = await blobToDataUrl(prepared);
  const res = await apiFetch<{ url: string }>('/api/uploads', {
    method: 'POST',
    body: JSON.stringify({ dataUrl, fileName: file.name }),
  });
  return res.url;
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }) + ' · ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export function formatRelativeTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const diffMin = Math.floor((Date.now() - ms) / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin} minute${diffMin === 1 ? '' : 's'} ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hour${diffHr === 1 ? '' : 's'} ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  return formatShortDate(iso);
}
