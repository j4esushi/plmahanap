import React, { useState } from 'react';
import { Eye, EyeOff, MailCheck } from 'lucide-react';
import { apiFetch } from '../api/client.ts';
import type { ClientUser } from '../context/AuthContext.tsx';

/**
 * Change the account's login email. The current email stays active until the 6-digit code sent to the
 * new address is entered; the account itself (ID, role, reports, claims) never changes.
 */
export function ChangeEmailCard({ user, onChanged }: { user: ClientUser; onChanged: (user: ClientUser) => void }) {
  const [step, setStep] = useState<'idle' | 'form' | 'code'>('idle');
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [pendingEmail, setPendingEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reset = () => {
    setStep('idle');
    setNewEmail('');
    setPassword('');
    setCode('');
    setPendingEmail('');
    setError(null);
  };

  const requestCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ pendingEmail: string; message: string; devOtp?: string }>('/api/profile/email/request', {
        method: 'POST',
        body: JSON.stringify({ newEmail: step === 'code' ? pendingEmail : newEmail, currentPassword: password }),
      });
      setPendingEmail(res.pendingEmail);
      setCode('');
      setStep('code');
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send the code.');
    } finally {
      setBusy(false);
    }
  };

  const confirmCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ user: ClientUser; message: string }>('/api/profile/email/confirm', {
        method: 'POST',
        body: JSON.stringify({ newEmail: pendingEmail, code: code.trim() }),
      });
      onChanged(res.user);
      reset();
      setNotice(`${res.message} Sign in with ${res.user.email} from now on.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to confirm the code.');
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'w-full px-3.5 py-2.5 rounded-lg bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none';

  return (
    <section id="change-email" className="bg-surface rounded-xl border border-outline-variant p-6 space-y-4">
      <div className="flex items-start gap-3">
        <MailCheck className="w-5 h-5 text-primary mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <h3 className="font-headline text-headline-sm text-on-surface">Login email</h3>
          <p className="font-body text-body-sm text-on-surface-muted">
            You sign in, reset your password and get alerts at{' '}
            <span className="font-mono text-mono-sm text-on-surface break-all">{user.email}</span>.
          </p>
        </div>
      </div>

      {notice && (
        <p role="status" className="font-body text-body-sm text-found">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="font-body text-body-sm text-lost">
          {error}
        </p>
      )}

      {step === 'idle' && (
        <button
          type="button"
          onClick={() => {
            setNotice(null);
            setStep('form');
          }}
          className="px-4 py-2 rounded-lg border border-outline-variant font-label text-label-md text-on-surface hover:bg-surface-muted"
        >
          Change email
        </button>
      )}

      {step === 'form' && (
        <form onSubmit={requestCode} className="space-y-3">
          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-md text-on-surface">New email address</span>
            <input
              id="change-email-new"
              type="email"
              required
              maxLength={254}
              autoComplete="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="name@gmail.com"
              className={inputClass}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-md text-on-surface">Current password</span>
            <div className="relative flex items-center">
              <input
                id="change-email-password"
                type={showPass ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={`${inputClass} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                aria-label="Toggle password visibility"
                className="absolute right-3 text-on-surface-muted hover:text-on-surface"
              >
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </label>
          <p className="font-body text-body-sm text-on-surface-muted">
            We&rsquo;ll send a 6-digit code to the new address. Your current email keeps working until you enter it.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-primary text-on-primary font-label text-label-md disabled:opacity-60"
            >
              {busy ? 'Sending…' : 'Send code'}
            </button>
            <button type="button" onClick={reset} className="px-4 py-2 rounded-lg font-label text-label-md text-on-surface-muted">
              Cancel
            </button>
          </div>
        </form>
      )}

      {step === 'code' && (
        <form onSubmit={confirmCode} className="space-y-3">
          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-md text-on-surface">
              6-digit code sent to <span className="font-mono break-all">{pendingEmail}</span>
            </span>
            <input
              id="change-email-code"
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              required
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className={`${inputClass} font-mono tracking-[0.4em] max-w-[12rem]`}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy || code.length !== 6}
              className="px-4 py-2 rounded-lg bg-primary text-on-primary font-label text-label-md disabled:opacity-60"
            >
              {busy ? 'Checking…' : 'Confirm new email'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void requestCode()}
              className="px-4 py-2 rounded-lg border border-outline-variant font-label text-label-md text-on-surface disabled:opacity-60"
            >
              Resend code
            </button>
            <button type="button" onClick={reset} className="px-4 py-2 rounded-lg font-label text-label-md text-on-surface-muted">
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
