import React from 'react';
import { Check, X } from 'lucide-react';
import { PASSWORD_RULES } from '../shared/password.ts';

/** Live password requirement list shown under password fields while the user types. */
export function PasswordChecklist({ password, id }: { password: string; id?: string }) {
  return (
    <ul id={id} aria-live="polite" className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 mt-1">
      {PASSWORD_RULES.map((rule) => {
        const met = rule.test(password);
        return (
          <li
            key={rule.id}
            className={`flex items-center gap-1.5 font-body text-body-sm ${
              met ? 'text-found' : password ? 'text-lost' : 'text-on-surface-muted'
            }`}
          >
            {met ? (
              <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <X className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>
              {rule.label}
              <span className="sr-only">{met ? ' (met)' : ' (not met yet)'}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
