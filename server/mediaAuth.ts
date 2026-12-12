import { db, type ViewerContext } from './db.ts';

export type MediaAccessDecision =
  | { allowed: true }
  | { allowed: false; status: 400 | 401 | 403 | 404; error: string };

export interface ItemMediaAuthRecord {
  id: string;
  userId: string;
  status: string;
  isPrivacyBlurred: boolean;
  hasPhoto: boolean;
}

export interface ClaimFileAuthRecord {
  claimantUserId: string;
  itemOwnerId: string;
  itemStatus: string;
}

export interface UploadRecord {
  id: string;
  fileKey: string;
  uploaderUserId: string;
  status: string;
  attachedEntityType: string | null;
  attachedEntityId: string | null;
}

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const ORIGINAL_FILE_KEY_REGEX = new RegExp(`^${UUID_PATTERN}\\.(png|jpg|webp)$`, 'i');
export const PREVIEW_FILE_KEY_REGEX = new RegExp(`^${UUID_PATTERN}\\.jpg$`, 'i');

export function isVerifiedActiveViewer(viewer: ViewerContext | null | undefined): viewer is ViewerContext {
  return Boolean(viewer && viewer.isVerified && !viewer.isSuspended);
}

export function isItemAuthorOrModerator(itemUserId: string, viewer: ViewerContext | null | undefined): boolean {
  return Boolean(
    isVerifiedActiveViewer(viewer) && (viewer.id === itemUserId || viewer.role === 'moderator')
  );
}

export function extractFileKeyFromApiUrl(url: string | null | undefined): string | null {
  if (!url || !url.startsWith('/api/media/file/')) return null;
  const fileKey = url.slice('/api/media/file/'.length);
  return ORIGINAL_FILE_KEY_REGEX.test(fileKey) ? fileKey : null;
}

export function evaluateItemMediaAccess(params: {
  item: ItemMediaAuthRecord | null;
  variant: 'preview' | 'original';
  viewer: ViewerContext | null;
}): MediaAccessDecision {
  const { item, variant, viewer } = params;
  if (!item || !item.hasPhoto) {
    return { allowed: false, status: 404, error: 'Item image not found.' };
  }

  const verifiedActive = isVerifiedActiveViewer(viewer);
  const authorOrMod = isItemAuthorOrModerator(item.userId, viewer);

  if (item.status === 'archived' && !authorOrMod) {
    return { allowed: false, status: 404, error: 'Item image not found.' };
  }

  if (variant === 'preview') {
    return { allowed: true };
  }

  if (!viewer) {
    return {
      allowed: false,
      status: 401,
      error: 'Sign in with a verified @plm.edu.ph account to view original item images.',
    };
  }
  if (!verifiedActive) {
    return {
      allowed: false,
      status: 403,
      error: 'Verify your @plm.edu.ph account to view original item images.',
    };
  }
  if (item.isPrivacyBlurred && !authorOrMod) {
    return {
      allowed: false,
      status: 403,
      error: 'Privacy-masked item photos are restricted to the item poster and moderators.',
    };
  }

  return { allowed: true };
}

export function evaluateFileAccess(params: {
  claims: ClaimFileAuthRecord[];
  items: ItemMediaAuthRecord[];
  hasProfileAvatarRef: boolean;
  upload: UploadRecord | null;
  viewer: ViewerContext | null;
}): MediaAccessDecision {
  const { claims, items, hasProfileAvatarRef, upload, viewer } = params;

  if (!viewer) {
    return {
      allowed: false,
      status: 401,
      error: 'Sign in with a verified @plm.edu.ph account to continue.',
    };
  }
  if (!isVerifiedActiveViewer(viewer)) {
    return {
      allowed: false,
      status: 403,
      error: 'Verified active @plm.edu.ph account required.',
    };
  }

  // 1. Claim proof photo authorization
  if (claims.length > 0) {
    let sawArchivedDenied = false;
    let sawNonParticipantDenied = false;

    for (const c of claims) {
      const isItemOwnerOrMod = c.itemOwnerId === viewer.id || viewer.role === 'moderator';
      if (c.itemStatus === 'archived' && !isItemOwnerOrMod) {
        sawArchivedDenied = true;
        continue;
      }
      const isParticipant = c.claimantUserId === viewer.id || isItemOwnerOrMod;
      if (isParticipant) {
        return { allowed: true };
      }
      sawNonParticipantDenied = true;
    }

    if (sawNonParticipantDenied) {
      return { allowed: false, status: 403, error: 'You are not authorized to inspect this claim proof photo.' };
    }
    if (sawArchivedDenied) {
      return { allowed: false, status: 404, error: 'Media object not found.' };
    }
  }

  // 2. Item listing photo authorization (including archived & privacy-blurred enforcement)
  if (items.length > 0) {
    let sawArchivedDenied = false;
    let sawPrivacyBlurredDenied = false;

    for (const item of items) {
      const authorOrMod = isItemAuthorOrModerator(item.userId, viewer);
      if (item.status === 'archived' && !authorOrMod) {
        sawArchivedDenied = true;
        continue;
      }
      if (item.isPrivacyBlurred && !authorOrMod) {
        sawPrivacyBlurredDenied = true;
        continue;
      }
      return { allowed: true };
    }

    if (sawPrivacyBlurredDenied) {
      return {
        allowed: false,
        status: 403,
        error: 'Privacy-masked item photos are restricted to the item poster and moderators.',
      };
    }
    if (sawArchivedDenied) {
      return { allowed: false, status: 404, error: 'Media object not found.' };
    }
  }

  // 3. Attached profile avatar
  if (hasProfileAvatarRef) {
    return { allowed: true };
  }

  // 4. Unattached pending upload (fail-closed: only active uploader or moderator may inspect before attachment)
  if (upload && upload.status === 'pending') {
    if (upload.uploaderUserId === viewer.id || viewer.role === 'moderator') {
      return { allowed: true };
    }
    return { allowed: false, status: 404, error: 'Media object not found.' };
  }

  return { allowed: false, status: 404, error: 'Media object not found.' };
}

export function evaluatePreviewAccess(params: {
  items: ItemMediaAuthRecord[];
  upload: UploadRecord | null;
  viewer: ViewerContext | null;
}): MediaAccessDecision {
  const { items, upload, viewer } = params;

  if (items.length > 0) {
    for (const item of items) {
      const authorOrMod = isItemAuthorOrModerator(item.userId, viewer);
      if (item.status === 'archived' && !authorOrMod) {
        continue;
      }
      return { allowed: true };
    }
    return { allowed: false, status: 404, error: 'Preview media object not found.' };
  }

  if (upload && upload.status === 'pending') {
    if (
      isVerifiedActiveViewer(viewer) &&
      (upload.uploaderUserId === viewer.id || viewer.role === 'moderator')
    ) {
      return { allowed: true };
    }
    return { allowed: false, status: 404, error: 'Preview media object not found.' };
  }

  return { allowed: false, status: 404, error: 'Preview media object not found.' };
}

export async function authorizeFileKeyAccess(
  fileKey: string,
  viewer: ViewerContext | null
): Promise<MediaAccessDecision> {
  if (!ORIGINAL_FILE_KEY_REGEX.test(fileKey)) {
    return { allowed: false, status: 400, error: 'Invalid media identifier.' };
  }

  const apiUrl = `/api/media/file/${fileKey}`;
  const storagePath = `originals/${fileKey}`;

  const [claimRows, itemRows, profileRow, uploadRow] = await Promise.all([
    db
      .prepare(
        `SELECT c.claimant_user_id, i.user_id AS item_owner_id, i.status AS item_status
         FROM claims c JOIN items i ON i.id = c.item_id
         WHERE c.proof_photo_url = ? OR c.proof_storage_path = ? LIMIT 10`
      )
      .all<{ claimant_user_id: string; item_owner_id: string; item_status: string }>(apiUrl, storagePath),
    db
      .prepare(
        `SELECT id, user_id, status, is_privacy_blurred
         FROM items
         WHERE photo_url = ? OR photo_storage_path = ? LIMIT 10`
      )
      .all<{ id: string; user_id: string; status: string; is_privacy_blurred: number | boolean }>(
        apiUrl,
        storagePath
      ),
    db
      .prepare('SELECT id FROM profiles WHERE avatar_url = ? LIMIT 1')
      .get<{ id: string }>(apiUrl),
    db
      .prepare(
        `SELECT id, file_key, uploader_user_id, status, attached_entity_type, attached_entity_id
         FROM media_uploads
         WHERE file_key = ? OR original_storage_path = ? LIMIT 1`
      )
      .get<{
        id: string;
        file_key: string;
        uploader_user_id: string;
        status: string;
        attached_entity_type: string | null;
        attached_entity_id: string | null;
      }>(fileKey, storagePath),
  ]);

  return evaluateFileAccess({
    claims: claimRows.map((c) => ({
      claimantUserId: String(c.claimant_user_id),
      itemOwnerId: String(c.item_owner_id),
      itemStatus: String(c.item_status),
    })),
    items: itemRows.map((i) => ({
      id: String(i.id),
      userId: String(i.user_id),
      status: String(i.status),
      isPrivacyBlurred: Boolean(i.is_privacy_blurred),
      hasPhoto: true,
    })),
    hasProfileAvatarRef: Boolean(profileRow),
    upload: uploadRow
      ? {
          id: String(uploadRow.id),
          fileKey: String(uploadRow.file_key),
          uploaderUserId: String(uploadRow.uploader_user_id),
          status: String(uploadRow.status),
          attachedEntityType: uploadRow.attached_entity_type ? String(uploadRow.attached_entity_type) : null,
          attachedEntityId: uploadRow.attached_entity_id ? String(uploadRow.attached_entity_id) : null,
        }
      : null,
    viewer,
  });
}

export async function authorizePreviewKeyAccess(
  fileKey: string,
  viewer: ViewerContext | null
): Promise<MediaAccessDecision> {
  if (!PREVIEW_FILE_KEY_REGEX.test(fileKey)) {
    return { allowed: false, status: 400, error: 'Invalid preview media identifier.' };
  }

  const previewPath = `previews/${fileKey}`;
  const previewApiUrl = `/api/media/preview/${fileKey}`;

  const [itemRows, uploadRow] = await Promise.all([
    db
      .prepare(
        `SELECT id, user_id, status, is_privacy_blurred
         FROM items
         WHERE preview_storage_path = ? OR preview_photo_url = ? OR preview_photo_url LIKE ? LIMIT 10`
      )
      .all<{ id: string; user_id: string; status: string; is_privacy_blurred: number | boolean }>(
        previewPath,
        previewApiUrl,
        `%/${previewPath}`
      ),
    db
      .prepare(
        `SELECT id, file_key, uploader_user_id, status, attached_entity_type, attached_entity_id
         FROM media_uploads
         WHERE preview_storage_path = ? LIMIT 1`
      )
      .get<{
        id: string;
        file_key: string;
        uploader_user_id: string;
        status: string;
        attached_entity_type: string | null;
        attached_entity_id: string | null;
      }>(previewPath),
  ]);

  return evaluatePreviewAccess({
    items: itemRows.map((i) => ({
      id: String(i.id),
      userId: String(i.user_id),
      status: String(i.status),
      isPrivacyBlurred: Boolean(i.is_privacy_blurred),
      hasPhoto: true,
    })),
    upload: uploadRow
      ? {
          id: String(uploadRow.id),
          fileKey: String(uploadRow.file_key),
          uploaderUserId: String(uploadRow.uploader_user_id),
          status: String(uploadRow.status),
          attachedEntityType: uploadRow.attached_entity_type ? String(uploadRow.attached_entity_type) : null,
          attachedEntityId: uploadRow.attached_entity_id ? String(uploadRow.attached_entity_id) : null,
        }
      : null,
    viewer,
  });
}

export async function assertCanAttachMediaUrl(params: {
  user: ViewerContext;
  mediaUrl: string | null | undefined;
  entityType: 'item' | 'claim' | 'profile';
  entityId?: string | null;
  existingPhotoUrl?: string | null;
}): Promise<{ ok: true; fileKey: string | null } | { ok: false; status: 400 | 403 | 409; error: string }> {
  const { user, mediaUrl, entityType, entityId, existingPhotoUrl } = params;
  if (!mediaUrl || mediaUrl.startsWith('/assets/')) {
    return { ok: true, fileKey: null };
  }
  if (existingPhotoUrl && mediaUrl === existingPhotoUrl) {
    return { ok: true, fileKey: null };
  }
  if (mediaUrl.startsWith('/api/media/preview/')) {
    return {
      ok: false,
      status: 400,
      error: 'Please attach the uploaded file reference returned by /api/uploads.',
    };
  }

  const fileKey = extractFileKeyFromApiUrl(mediaUrl);
  if (!fileKey) {
    return { ok: false, status: 400, error: 'Unsupported media URL reference.' };
  }

  const uploadRow = await db
    .prepare(
      `SELECT id, uploader_user_id, status, attached_entity_type, attached_entity_id
       FROM media_uploads
       WHERE file_key = ? OR original_storage_path = ? LIMIT 1`
    )
    .get<{
      id: string;
      uploader_user_id: string;
      status: string;
      attached_entity_type: string | null;
      attached_entity_id: string | null;
    }>(fileKey, `originals/${fileKey}`);

  if (!uploadRow) {
    return {
      ok: false,
      status: 403,
      error: 'Uploaded media record was not found or does not belong to your account.',
    };
  }
  if (String(uploadRow.uploader_user_id) !== user.id && user.role !== 'moderator') {
    return {
      ok: false,
      status: 403,
      error: 'You are not authorized to attach an upload created by another account.',
    };
  }
  if (uploadRow.status === 'purged') {
    return {
      ok: false,
      status: 400,
      error: 'This uploaded image has been purged and can no longer be attached.',
    };
  }
  if (
    uploadRow.status === 'attached' &&
    !(
      entityId &&
      uploadRow.attached_entity_type === entityType &&
      uploadRow.attached_entity_id === entityId
    )
  ) {
    return {
      ok: false,
      status: 409,
      error: 'This uploaded image is already attached to another record.',
    };
  }

  return { ok: true, fileKey };
}

export async function markMediaUploadAttached(params: {
  fileKey: string | null;
  entityType: 'item' | 'claim' | 'profile';
  entityId: string;
}): Promise<void> {
  if (!params.fileKey) return;
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `UPDATE media_uploads
       SET status = 'attached', attached_entity_type = ?, attached_entity_id = ?, attached_at = ?
       WHERE file_key = ? AND status != 'purged'`
    )
    .run(params.entityType, params.entityId, nowIso, params.fileKey);
}

export function resolveSanitizedMediaVariantUrl(params: {
  itemId: string;
  itemUserId: string;
  itemStatus: string;
  photoUrl: string | null | undefined;
  isPrivacyBlurred: boolean;
  viewer: ViewerContext | null;
}): string | null {
  const { itemId, itemUserId, itemStatus, photoUrl, isPrivacyBlurred, viewer } = params;
  if (!photoUrl) return null;

  const verifiedActive = isVerifiedActiveViewer(viewer);
  const authorOrMod = isItemAuthorOrModerator(itemUserId, viewer);

  if (itemStatus === 'archived' && !authorOrMod) {
    return null;
  }

  const canViewOriginal = verifiedActive && (!isPrivacyBlurred || authorOrMod);
  if (String(photoUrl).startsWith('/assets/')) {
    return isPrivacyBlurred && !authorOrMod ? `/api/media/item/${itemId}?variant=preview` : String(photoUrl);
  }

  return canViewOriginal
    ? `/api/media/item/${itemId}?variant=original`
    : `/api/media/item/${itemId}?variant=preview`;
}
