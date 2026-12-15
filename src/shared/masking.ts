/**
 * Registration accepts any real email address (Gmail, Yahoo, Outlook, PLM and others);
 * ownership is proven by the 6-digit code sent to it. Addresses are stored lowercased.
 */
export const EMAIL_MAX_LENGTH = 254;
// local@domain.tld. The top-level domain may be letters (com, ph, education...) or an
// internationalised "xn--" label, so less common but legitimate domains are accepted.
export const EMAIL_REGEX =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/;

export const EMAIL_FORMAT_ERROR = 'Enter a valid email address, for example name@gmail.com or name@plm.edu.ph.';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  const clean = normalizeEmail(email);
  if (!clean || clean.length > EMAIL_MAX_LENGTH) return false;
  const local = clean.split('@')[0] ?? '';
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const domain = clean.slice(clean.lastIndexOf('@') + 1);
  if (domain.length > 253) return false;
  return EMAIL_REGEX.test(clean);
}

export function maskPrintedIdName(fullName: string, collegeCode = 'CISTM'): string {
  const parts = fullName
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const initials = parts.length
    ? parts.map((p) => `${p[0].toUpperCase()}.`).join(' ')
    : 'M. C. S.';
  return `${initials} • ${collegeCode || 'PLM'}`;
}

export function formatAutoArchiveCountdown(autoArchivesAtIso: string, nowMs = Date.now()): string {
  const target = Date.parse(autoArchivesAtIso);
  if (Number.isNaN(target)) return 'Auto-archives in 45d';
  const diffDays = Math.max(0, Math.ceil((target - nowMs) / (1000 * 60 * 60 * 24)));
  return `Auto-archives in ${diffDays}d`;
}

export function isOver72HoursUnclaimed(
  createdAtIso: string,
  status: string,
  custody: string | null,
  category: string,
  nowMs = Date.now()
): boolean {
  if (custody !== 'with_finder') return false;
  if (status !== 'unclaimed' && status !== 'verification_pending') return false;
  if (category !== 'IDs & Cards' && category !== 'Wallets & Bags') return false;
  const created = Date.parse(createdAtIso);
  if (Number.isNaN(created)) return false;
  return nowMs - created >= 72 * 60 * 60 * 1000;
}

export function generateTicketId(type: 'lost' | 'found', sequenceNumber: number): string {
  return `${ticketIdPrefix(type)}${String(sequenceNumber).padStart(4, '0')}`;
}

export function ticketIdPrefix(type: 'lost' | 'found'): string {
  return type === 'found' ? 'PLM-FND-' : 'PLM-LST-';
}

export function claimCodePrefix(year = new Date().getFullYear()): string {
  return `CLM-${year}-`;
}

export function generateClaimCode(sequenceNumber: number, year = new Date().getFullYear()): string {
  return `${claimCodePrefix(year)}${String(sequenceNumber).padStart(3, '0')}`;
}

export function listingReportCodePrefix(year = new Date().getFullYear()): string {
  return `RPT-${year}-`;
}

export const CHAT_FLAG_CODE_PREFIX = 'CHAT-FLG-';

export function generateListingReportCode(sequenceNumber: number, year = new Date().getFullYear()): string {
  return `${listingReportCodePrefix(year)}${String(sequenceNumber).padStart(3, '0')}`;
}

export function generateChatFlagCode(sequenceNumber: number): string {
  return `${CHAT_FLAG_CODE_PREFIX}${String(sequenceNumber).padStart(3, '0')}`;
}

export function sanitizePublicHandle(nickname: string, college: string): string {
  return `${nickname} • ${college}`;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'PL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
