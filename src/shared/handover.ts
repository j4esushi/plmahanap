export type ClaimKind = 'ownership_claim' | 'found_match';

export function isValidHandoverPinFormat(pin: string): boolean {
  return /^\d{4}$/.test(pin.trim());
}

/**
 * Resolves who is the true Item Owner vs. the Finder for a claim/match record.
 * - For `ownership_claim` (a Found item posted by Finder, claimed by Owner):
 *   claimant = Owner, item poster = Finder.
 * - For `found_match` (a Lost item posted by Owner, matched by Finder):
 *   item poster = Owner, claimant = Finder.
 */
export function resolveClaimParticipants(
  kind: string,
  itemPosterId: string,
  claimantUserId: string
): { ownerUserId: string; finderUserId: string } {
  if (kind === 'found_match') {
    return {
      ownerUserId: itemPosterId,
      finderUserId: claimantUserId,
    };
  }
  return {
    ownerUserId: claimantUserId,
    finderUserId: itemPosterId,
  };
}

/**
 * Only the verified Owner of the item may view the active 4-digit Handover PIN.
 * The Finder must never receive or see the PIN in API responses or UI.
 */
export function getVisibleHandoverPin(params: {
  claimStatus: string;
  decryptedPin: string | null | undefined;
  viewerIsOwner: boolean;
}): string | null {
  if (!params.viewerIsOwner) return null;
  if (params.claimStatus !== 'approved') return null;
  if (!params.decryptedPin || !isValidHandoverPinFormat(params.decryptedPin)) return null;
  return params.decryptedPin.trim();
}

export function validateHandoverPinAttempt(params: {
  hasStoredPinHash: boolean;
  pinMatched: boolean;
  enteredPin: string | null | undefined;
  viewerIsFinder: boolean;
  viewerIsModerator?: boolean;
  attemptsCount?: number;
  maxAttempts?: number;
}): { ok: true } | { ok: false; status: number; error: string } {
  if (!params.viewerIsFinder && !params.viewerIsModerator) {
    return {
      ok: false,
      status: 403,
      error: 'Only the finder holding the item can enter the owner’s 4-digit Handover PIN.',
    };
  }
  const maxAttempts = params.maxAttempts ?? 5;
  if ((params.attemptsCount ?? 0) >= maxAttempts) {
    return {
      ok: false,
      status: 429,
      error: 'Handover PIN locked after too many incorrect attempts. Ask the author to revoke and reissue approval.',
    };
  }
  if (!params.hasStoredPinHash) {
    return {
      ok: false,
      status: 400,
      error: 'No active Handover PIN is set for this claim.',
    };
  }
  const cleanEntered = typeof params.enteredPin === 'string' ? params.enteredPin.trim() : '';
  if (!isValidHandoverPinFormat(cleanEntered) || !params.pinMatched) {
    return {
      ok: false,
      status: 400,
      error: 'Invalid 4-digit Handover PIN. Please ask the owner for the correct code.',
    };
  }
  return { ok: true };
}

export function computeHandoverCompletionMeta(params: {
  kind: string;
  itemPosterId: string;
  claimantUserId: string;
  nowMs?: number;
}): {
  pickedUpByUserId: string;
  pickedUpAtIso: string;
  purgePhotoAtIso: string;
} {
  const nowMs = params.nowMs ?? Date.now();
  const { ownerUserId } = resolveClaimParticipants(
    params.kind,
    params.itemPosterId,
    params.claimantUserId
  );
  return {
    pickedUpByUserId: ownerUserId,
    pickedUpAtIso: new Date(nowMs).toISOString(),
    purgePhotoAtIso: new Date(nowMs + 7 * 86400000).toISOString(),
  };
}
