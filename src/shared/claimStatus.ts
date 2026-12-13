/**
 * One set of claim status labels for every screen, so the workflow reads the same everywhere:
 * Pending → Approved · Awaiting Item Turnover → Returned · Successfully Claimed (or Rejected).
 */
export function getClaimStatusLabel(input: {
  status: string;
  itemStatus?: string | null;
  kind?: string | null;
  finderVerifiedAt?: string | null;
}): string {
  if (input.status === 'returned' || (input.status === 'approved' && input.itemStatus === 'returned')) {
    return 'Returned · Successfully Claimed';
  }
  if (input.status === 'approved') return 'Approved · Awaiting Item Turnover';
  if (input.status === 'declined' || input.status === 'not_my_item') return 'Rejected';
  if (input.status === 'revoked') return 'Approval Revoked · Reopened';
  if (input.kind === 'found_match') return 'Pending · Awaiting Owner Confirmation';
  return input.finderVerifiedAt ? 'Pending · Awaiting Moderator Approval' : 'Pending · Awaiting Finder Verification';
}
