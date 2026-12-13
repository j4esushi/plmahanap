/**
 * Password policy shared by the registration and password-reset forms and the API.
 * Existing accounts keep signing in with their current password; the policy applies
 * whenever a password is set.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export interface PasswordRule {
  id: 'length' | 'uppercase' | 'number' | 'symbol';
  label: string;
  test: (password: string) => boolean;
}

export const PASSWORD_RULES: readonly PasswordRule[] = [
  {
    id: 'length',
    label: `At least ${PASSWORD_MIN_LENGTH} characters`,
    test: (p) => p.length >= PASSWORD_MIN_LENGTH && p.length <= PASSWORD_MAX_LENGTH,
  },
  { id: 'uppercase', label: 'One uppercase letter (A–Z)', test: (p) => /[A-Z]/.test(p) },
  { id: 'number', label: 'One number (0–9)', test: (p) => /[0-9]/.test(p) },
  { id: 'symbol', label: 'One special character (e.g. @ # $ !)', test: (p) => /[^A-Za-z0-9\s]/.test(p) },
];

/** Labels of the rules the password does not meet yet (empty when it is acceptable). */
export function getPasswordIssues(password: string): string[] {
  return PASSWORD_RULES.filter((r) => !r.test(password)).map((r) => r.label);
}

/** Single error sentence for API responses, or null when the password is acceptable. */
export function describePasswordIssues(password: string): string | null {
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
  }
  const issues = getPasswordIssues(password);
  if (!issues.length) return null;
  return `Password needs: ${issues.map((i) => i.charAt(0).toLowerCase() + i.slice(1)).join(', ')}.`;
}
