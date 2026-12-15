import { useCallback, useState, type FormEvent } from 'react';
import { EMAIL_FORMAT_ERROR, isValidEmail } from '../shared/masking.ts';

export type FieldErrors = Record<string, string>;
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function isControl(el: Element): el is Control {
  return el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
}

function fieldKey(el: Control): string {
  return el.name || el.id;
}

/** The field's label as people see it, without the asterisk, e.g. "Item Name". */
export function fieldLabel(el: Control): string {
  if (el.dataset.label) return el.dataset.label;
  const label = el.labels?.[0];
  let text = '';
  if (label) {
    const node = label.querySelector('[data-field-label]') ?? (label.contains(el) ? label.firstElementChild : label);
    text = node?.textContent ?? '';
  }
  text = text || el.getAttribute('aria-label') || ('placeholder' in el ? el.placeholder : '') || '';
  text = text.replace(/\*/g, '').replace(/\((optional|required)\)/gi, '').replace(/\s+/g, ' ').trim();
  return text || 'This field';
}

/** Plain-language message for a field that fails its constraints, or null when it is fine. */
export function validationMessageFor(el: Control): string | null {
  if (el.disabled || (el instanceof HTMLInputElement && (el.type === 'hidden' || el.type === 'submit'))) return null;
  const label = fieldLabel(el);
  const isCheck = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio');
  const raw = el.value;
  const value = isCheck ? raw : raw.trim();

  if (el.required) {
    if (el instanceof HTMLInputElement && el.type === 'checkbox' && !el.checked) {
      return el.dataset.requiredMessage || `Please tick "${label}" to continue.`;
    }
    if (el instanceof HTMLInputElement && el.type === 'radio') {
      const group = el.form?.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(el.name)}"]`);
      if (group && !Array.from(group).some((r) => r.checked)) return el.dataset.requiredMessage || `Please choose an option for ${label.toLowerCase()}.`;
    } else if (!value) {
      if (el.dataset.requiredMessage) return el.dataset.requiredMessage;
      if (el instanceof HTMLSelectElement) {
        const noun = label.toLowerCase();
        return `Please choose ${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun}.`;
      }
      return `${label} is required.`;
    }
  }
  if (!value || isCheck) return null;

  if (el instanceof HTMLInputElement && el.type === 'email' && !isValidEmail(value)) return EMAIL_FORMAT_ERROR;
  if ('minLength' in el && el.minLength > 0 && value.length < el.minLength) {
    return `${label} must be at least ${el.minLength} characters.`;
  }
  if ('maxLength' in el && el.maxLength > 0 && raw.length > el.maxLength) {
    return `${label} can be at most ${el.maxLength} characters.`;
  }
  if (el instanceof HTMLInputElement && el.validity.patternMismatch) return el.title || `${label} is not in the expected format.`;
  if (!el.checkValidity()) return el.validationMessage || `${label} is not valid.`;
  return null;
}

/**
 * Shared form validation: checks every field's constraints (required, email, min/max length, pattern)
 * on submit, shows one clear message per field, focuses the first problem, and clears each message as
 * soon as the field is fixed. Forms using it set noValidate so the browser's own bubbles don't appear.
 */
export function useFormValidation() {
  const [errors, setErrors] = useState<FieldErrors>({});

  const validate = useCallback((form: HTMLFormElement, extra: Record<string, string | null | undefined> = {}) => {
    const next: FieldErrors = {};
    let first: Control | null = null;
    for (const el of Array.from(form.elements)) {
      if (!isControl(el)) continue;
      const key = fieldKey(el);
      if (!key || next[key]) continue;
      const message = extra[key] || validationMessageFor(el);
      if (message) {
        next[key] = message;
        first ??= el;
      }
    }
    for (const [key, message] of Object.entries(extra)) {
      if (message && !next[key]) next[key] = message;
    }
    setErrors(next);
    if (!first) {
      const key = Object.keys(next)[0];
      const el = key ? form.querySelector<HTMLElement>(`[name="${CSS.escape(key)}"], #${CSS.escape(key)}`) : null;
      if (el && isControl(el)) first = el;
    }
    if (first) {
      first.focus({ preventScroll: true });
      first.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    return Object.keys(next).length === 0;
  }, []);

  /** Attach to the form's onChange: re-checks a field that currently shows an error. */
  const handleChange = useCallback((e: FormEvent<HTMLFormElement>) => {
    const target = e.target as Element;
    if (!isControl(target)) return;
    const key = fieldKey(target);
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const message = validationMessageFor(target);
      if (message === prev[key]) return prev;
      const next = { ...prev };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });
  }, []);

  const setFieldError = useCallback((key: string, message: string | null) => {
    setErrors((prev) => {
      const next = { ...prev };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });
  }, []);

  const clearErrors = useCallback(() => setErrors({}), []);

  /** aria props for a field so the error is announced and the red outline shows. */
  const fieldProps = useCallback(
    (key: string, describedBy?: string) => {
      const ids = [errors[key] ? `${key}-error` : null, describedBy ?? null].filter(Boolean).join(' ');
      return {
        'aria-invalid': errors[key] ? true : undefined,
        'aria-describedby': ids || undefined,
      } as const;
    },
    [errors]
  );

  return { errors, validate, handleChange, setFieldError, clearErrors, fieldProps };
}
