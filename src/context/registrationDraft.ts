/**
 * Keeps what a person typed on the registration form while they move between
 * Register and Verify Email, so "Edit Registration" brings their details back.
 *
 * Non-sensitive fields live in sessionStorage (cleared when the tab closes).
 * The password is held only in memory: it survives in-app navigation but is never
 * written to storage, so a full page reload asks for it again.
 */
export interface RegistrationDraft {
  fullName: string;
  nickname: string;
  collegeCode: string;
  collegeQuery: string;
  email: string;
  agreed: boolean;
}

const STORAGE_KEY = 'plmahanap.registrationDraft';
let passwordInMemory = '';

export function loadRegistrationDraft(): RegistrationDraft | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RegistrationDraft>;
    return {
      fullName: String(parsed.fullName ?? ''),
      nickname: String(parsed.nickname ?? ''),
      collegeCode: String(parsed.collegeCode ?? ''),
      collegeQuery: String(parsed.collegeQuery ?? ''),
      email: String(parsed.email ?? ''),
      agreed: Boolean(parsed.agreed),
    };
  } catch {
    return null;
  }
}

export function saveRegistrationDraft(draft: RegistrationDraft): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Storage can be unavailable (private mode); the form still works without it.
  }
}

export function getDraftPassword(): string {
  return passwordInMemory;
}

export function setDraftPassword(password: string): void {
  passwordInMemory = password;
}

/** Called after successful verification or when the person starts over. */
export function clearRegistrationDraft(): void {
  passwordInMemory = '';
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
