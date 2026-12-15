import { AlertCircle } from 'lucide-react';

/** Red asterisk shown after the label of every required field. Screen readers get "required" from the field itself. */
export function RequiredMark() {
  return (
    <span className="text-danger ml-0.5 font-semibold" aria-hidden="true">
      *
    </span>
  );
}

/** Small "* Required field" key placed at the top of each form that has required fields. */
export function RequiredLegend({ className = '' }: { className?: string }) {
  return (
    <p className={`font-body text-body-sm text-on-surface-muted ${className}`}>
      <span className="text-danger font-semibold" aria-hidden="true">
        *
      </span>{' '}
      Required field
    </p>
  );
}

/** Inline validation message under a field. `id` should match the field's aria-describedby. */
export function FieldError({ id, message }: { id: string; message?: string | null }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="flex items-start gap-1.5 font-body text-body-sm text-danger">
      <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

/** Live "12/50" counter. Turns red at the limit so people know why typing stopped. */
export function CharCounter({ id, length, max }: { id: string; length: number; max: number }) {
  const atLimit = length >= max;
  return (
    <span
      id={id}
      aria-live="polite"
      className={`font-mono text-mono-sm tabular-nums ${atLimit ? 'text-danger' : 'text-on-surface-muted'}`}
    >
      {length}/{max}
    </span>
  );
}
