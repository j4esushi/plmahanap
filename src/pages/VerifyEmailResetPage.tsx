import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, KeyRound, Lock, Mail, MailCheck, RefreshCw, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../api/client.ts';
import { useAuth, type ClientUser } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { clearRegistrationDraft } from '../context/registrationDraft.ts';
import { PasswordChecklist } from '../components/PasswordChecklist.tsx';
import { getPasswordIssues } from '../shared/password.ts';
import BrandLogo from '../components/BrandLogo.tsx';
import ThemeToggle from '../components/ThemeToggle.tsx';
import { FieldError, RequiredLegend, RequiredMark } from '../components/form/FormParts.tsx';
import { useFormValidation } from '../hooks/useFormValidation.ts';
import { EMAIL_FORMAT_ERROR, isValidEmail } from '../shared/masking.ts';

export function VerifyEmailResetPage() {
  const { navigate, getParam, hash } = useRouter();
  const { pendingVerifyEmail, pendingDevOtp, setPendingOtpContext, setUserDirect, refreshMe } = useAuth();

  const initialReset = hash === '#reset' || getParam('mode') === 'reset';
  const [flow, setFlow] = useState<'otp' | 'reset'>(initialReset ? 'reset' : 'otp');

  // OTP state
  const [otpEmail, setOtpEmail] = useState(pendingVerifyEmail || '');
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [secondsLeft, setSecondsLeft] = useState(600);
  const [otpToast, setOtpToast] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpSubmitting, setOtpSubmitting] = useState(false);

  // Reset state
  const [resetEmail, setResetEmail] = useState(pendingVerifyEmail || '');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetSentHint, setResetSentHint] = useState<string | null>(null);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetSubmitting, setResetSubmitting] = useState(false);

  useEffect(() => {
    if (pendingVerifyEmail) {
      setOtpEmail(pendingVerifyEmail);
      setResetEmail(pendingVerifyEmail);
    }
  }, [pendingVerifyEmail]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setSecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const handleDigitChange = (idx: number, val: string) => {
    const cleaned = val.replace(/\D/g, '').slice(-1);
    const next = [...digits];
    next[idx] = cleaned;
    setDigits(next);
    if (cleaned && idx < 5) {
      const nextEl = document.getElementById(`otp-digit-${idx + 1}`);
      nextEl?.focus();
    }
  };

  const otpForm = useFormValidation();
  const resetForm = useFormValidation();

  const handleVerifyOtp = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setOtpError(null);
    const code = digits.join('');
    const ok = otpForm.validate(e.currentTarget, {
      otp: code.length === 6 ? null : 'Enter all 6 digits of the verification code from your email.',
    });
    if (!ok) {
      if (code.length !== 6 && (pendingVerifyEmail || isValidEmail(otpEmail))) {
        document.getElementById(`otp-digit-${Math.min(code.length, 5)}`)?.focus();
      }
      return;
    }
    setOtpSubmitting(true);
    try {
      const res = await apiFetch<{ user: ClientUser }>('/api/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ email: otpEmail, code }),
      });
      setPendingOtpContext(null, null);
      clearRegistrationDraft();
      setUserDirect(res.user);
      await refreshMe();
      navigate('/browse');
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setOtpSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    setOtpError(null);
    setOtpToast(null);
    if (!otpEmail.trim() || !isValidEmail(otpEmail)) {
      otpForm.setFieldError('otpEmail', otpEmail.trim() ? EMAIL_FORMAT_ERROR : 'Enter your email address first.');
      return;
    }
    try {
      const res = await apiFetch<{ message?: string; devOtp?: string }>('/api/auth/resend-otp', {
        method: 'POST',
        body: JSON.stringify({ email: otpEmail, purpose: 'verify_email' }),
      });
      setPendingOtpContext(otpEmail, res.devOtp ?? null);
      setSecondsLeft(600);
      setOtpToast(
        res.devOtp
          ? `A new 6-digit code was issued for ${otpEmail} (Preview OTP: ${res.devOtp}).`
          : res.message || `If ${otpEmail} is eligible, a 6-digit code has been sent.`
      );
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : 'Could not resend OTP.');
    }
  };

  const handleSendResetCode = async () => {
    setResetError(null);
    setResetSentHint(null);
    if (!resetEmail.trim() || !isValidEmail(resetEmail)) {
      resetForm.setFieldError('resetEmail', resetEmail.trim() ? EMAIL_FORMAT_ERROR : 'Email address is required.');
      document.getElementById('reset-email-input')?.focus();
      return;
    }
    resetForm.setFieldError('resetEmail', null);
    try {
      const res = await apiFetch<{ message?: string; devOtp?: string }>('/api/auth/request-reset', {
        method: 'POST',
        body: JSON.stringify({ email: resetEmail }),
      });
      setResetSentHint(
        res.devOtp
          ? `6-digit recovery code sent (Preview OTP: ${res.devOtp}).`
          : res.message || 'If that email address is registered, a 6-digit recovery code has been sent.'
      );
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Failed to send recovery code.');
    }
  };

  const handleResetPassword = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setResetError(null);
    setResetConfirm(false);
    const issues = getPasswordIssues(newPassword);
    const ok = resetForm.validate(e.currentTarget, {
      resetCode: resetCode && resetCode.length !== 6 ? 'The recovery code has 6 digits.' : null,
      newPassword:
        newPassword && issues.length ? `Your new password still needs: ${issues.join(', ').toLowerCase()}.` : null,
    });
    if (!ok) return;
    if (issues.length) {
      setResetError(`Your new password still needs: ${issues.join(', ').toLowerCase()}.`);
      return;
    }
    setResetSubmitting(true);
    try {
      await apiFetch('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email: resetEmail, code: resetCode, newPassword }),
      });
      setResetConfirm(true);
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Could not update password.');
    } finally {
      setResetSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-background text-on-background">
      {/* Left Brand Panel */}
      <aside className="relative lg:w-5/12 bg-brand text-on-brand p-8 lg:p-12 flex flex-col justify-between gap-8 overflow-hidden">
        <img
          src="/assets/images/plm-facade.png"
          alt="Pamantasan ng Lungsod ng Maynila main campus facade"
          className="absolute inset-0 w-full h-full object-cover object-center"
        />
        <div className="absolute inset-0 bg-brand/85" />
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
          className="relative z-10 inline-flex items-center gap-3 self-start"
        >
          <span className="inline-flex items-center px-3 py-1.5 rounded-lg bg-surface">
            <BrandLogo className="h-7 w-auto" />
          </span>
        </a>

        <div className="relative z-10 space-y-4 max-w-md">
          <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-accent text-on-accent font-label text-label-md">
            Email Verification
          </span>
          <h1 className="font-headline text-headline-lg-mobile lg:text-headline-lg text-balance">
            Verify Your Email Address.
          </h1>
          <p className="font-body text-body-lg opacity-90 text-pretty">
            Confirming your email protects the PLMahanap community by unlocking unblurred photos, direct chat,
            and ownership verification.
          </p>
        </div>

        <div className="relative z-10 bg-brand/90 rounded-lg p-4 border border-on-brand/20 flex items-center gap-3 max-w-md">
          <ShieldCheck className="w-5 h-5 text-accent shrink-0" />
          <p className="font-body text-body-sm opacity-90 text-balance">
            PLMahanap never collects student numbers. Only your public nickname and college badge appear to peers.
          </p>
        </div>
      </aside>

      {/* Right Verification / Reset Card */}
      <main className="relative flex-1 flex items-center justify-center p-6 pt-16 sm:p-10 sm:pt-16 lg:p-16">
        <ThemeToggle className="absolute top-4 right-4" />
        <div className="w-full max-w-md bg-surface rounded-xl border border-outline-variant p-6 sm:p-8">
          <div role="tablist" aria-label="Verification or password reset" className="grid grid-cols-2 gap-1 p-1 rounded-md bg-surface-muted mb-6">
            <button
              type="button"
              role="tab"
              aria-selected={flow === 'otp'}
              onClick={() => setFlow('otp')}
              className={
                flow === 'otp'
                  ? 'py-2 rounded font-label text-label-lg bg-surface text-primary border border-outline-variant text-center transition-colors'
                  : 'py-2 rounded font-label text-label-lg text-on-surface-muted hover:text-primary text-center transition-colors'
              }
            >
              Verify Email OTP
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={flow === 'reset'}
              onClick={() => setFlow('reset')}
              className={
                flow === 'reset'
                  ? 'py-2 rounded font-label text-label-lg bg-surface text-primary border border-outline-variant text-center transition-colors'
                  : 'py-2 rounded font-label text-label-lg text-on-surface-muted hover:text-primary text-center transition-colors'
              }
            >
              Reset Password
            </button>
          </div>

          {flow === 'otp' ? (
            <form onSubmit={handleVerifyOtp} onChange={otpForm.handleChange} noValidate className="space-y-5">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm mb-2">
                  <MailCheck className="w-3.5 h-3.5" />
                  <span>Step 2 of 2 • Email Confirmation</span>
                </div>
                <h2 className="font-headline text-headline-md text-on-surface">Enter 6-digit verification code</h2>
                <p className="font-body text-body-md text-on-surface-muted mt-1">
                  We sent a 6-digit OTP to{' '}
                  <span className="font-mono text-on-surface font-medium">
                    {otpEmail || 'your email address'}
                  </span>
                  . Enter it below to activate your account.
                </p>
                <RequiredLegend className="mt-1" />
              </div>

              {!pendingVerifyEmail && (
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Registered Email Address
                    <RequiredMark />
                  </span>
                  <input
                    type="email"
                    name="otpEmail"
                    data-label="Email address"
                    autoComplete="email"
                    inputMode="email"
                    maxLength={254}
                    required
                    {...otpForm.fieldProps('otpEmail')}
                    value={otpEmail}
                    onChange={(e) => setOtpEmail(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                  <FieldError id="otpEmail-error" message={otpForm.errors.otpEmail} />
                </label>
              )}

              {pendingDevOtp && (
                <div className="rounded-lg border border-accent/40 bg-accent-container/40 px-3.5 py-2.5 text-body-sm text-on-accent-container">
                  Preview mode OTP code: <strong className="font-mono">{pendingDevOtp}</strong>
                </div>
              )}

              {otpError && (
                <div role="alert" className="rounded-lg border border-lost/30 bg-lost-container px-3.5 py-2.5 text-body-sm text-on-lost-container font-medium">
                  {otpError}
                </div>
              )}

              <div>
                <p id="otp-label" className="block font-label text-label-md text-on-surface mb-2">
                  6-Digit OTP Code
                  <RequiredMark />
                </p>
                <div role="group" aria-labelledby="otp-label" className="grid grid-cols-6 gap-2">
                  {digits.map((d, idx) => (
                    <input
                      key={idx}
                      id={`otp-digit-${idx}`}
                      type="text"
                      inputMode="numeric"
                      maxLength={1}
                      value={d}
                      onChange={(e) => handleDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Backspace' && !d && idx > 0) {
                          const prevEl = document.getElementById(`otp-digit-${idx - 1}`);
                          prevEl?.focus();
                        }
                      }}
                      onPaste={(e) => {
                        const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
                        if (pasted.length === 6) {
                          e.preventDefault();
                          setDigits(pasted.split(''));
                        }
                      }}
                      aria-label={`Digit ${idx + 1}`}
                      aria-invalid={otpForm.errors.otp && !d ? true : undefined}
                      aria-describedby={otpForm.errors.otp ? 'otp-error' : undefined}
                      className="h-12 text-center font-mono text-title-lg rounded border border-outline-variant bg-surface text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                    />
                  ))}
                </div>
                <div className="mt-2">
                  <FieldError id="otp-error" message={digits.join('').length === 6 ? null : otpForm.errors.otp} />
                </div>
                <div className="flex items-center justify-between mt-2.5">
                  <span className="font-mono text-label-sm text-on-surface-muted">
                    Code expires in <span className="text-on-surface font-medium">{formatTimer(secondsLeft)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleResendOtp}
                    className="font-label text-label-md text-primary hover:underline"
                  >
                    Resend OTP
                  </button>
                </div>
                {otpToast && <p className="mt-2 text-body-sm text-found font-medium">{otpToast}</p>}
              </div>

              <button
                type="submit"
                disabled={otpSubmitting}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg transition-colors disabled:opacity-60"
              >
                <CheckCircle2 className="w-4 h-4" />
                {otpSubmitting ? 'Verifying...' : 'Verify Email & Enter PLMahanap'}
              </button>

              <div className="p-3 rounded-lg bg-surface-muted border border-outline-variant flex items-start gap-2.5">
                <Lock className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                <p className="font-body text-body-sm text-on-surface-muted">
                  No student numbers are stored. Uploaded item photos are permanently purged 7 days after a ticket is marked{' '}
                  <span className="font-medium text-on-surface">Returned</span>.
                </p>
              </div>
            </form>
          ) : (
            <form onSubmit={handleResetPassword} onChange={resetForm.handleChange} noValidate className="space-y-4">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-accent/20 text-primary font-label text-label-sm mb-2">
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Password Recovery</span>
                </div>
                <h2 className="font-headline text-headline-md text-on-surface">Reset your password</h2>
                <p className="font-body text-body-md text-on-surface-muted mt-1">
                  Enter your registered email address to receive a 6-digit recovery code and set a new password.
                </p>
                <RequiredLegend className="mt-1" />
              </div>

              {resetError && (
                <div role="alert" className="rounded-lg border border-lost/30 bg-lost-container px-3.5 py-2.5 text-body-sm text-on-lost-container font-medium">
                  {resetError}
                </div>
              )}

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">
                  Email Address
                  <RequiredMark />
                </span>
                <div className="flex gap-2">
                  <div className="relative flex-1 flex items-center">
                    <span aria-hidden="true" className="absolute left-3.5 text-on-surface-muted pointer-events-none">
                      <Mail className="w-4 h-4" />
                    </span>
                    <input
                      id="reset-email-input"
                      type="email"
                      name="resetEmail"
                      data-label="Email address"
                      autoComplete="email"
                      inputMode="email"
                      maxLength={254}
                      required
                      {...resetForm.fieldProps('resetEmail')}
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="you@gmail.com"
                      className="w-full pl-10 pr-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleSendResetCode}
                    className="px-3 py-2.5 rounded border border-outline-variant bg-surface-muted text-primary font-label text-label-md hover:bg-primary-container shrink-0"
                  >
                    Send Code
                  </button>
                </div>
                <FieldError id="resetEmail-error" message={resetForm.errors.resetEmail} />
              </label>

              {resetSentHint && <p className="text-body-sm text-found font-medium">{resetSentHint}</p>}

              <div className="space-y-3 pt-1">
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    6-Digit Recovery Code
                    <RequiredMark />
                  </span>
                  <input
                    type="text"
                    name="resetCode"
                    data-label="Recovery code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    {...resetForm.fieldProps('resetCode')}
                    value={resetCode}
                    onChange={(e) => setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="e.g. 482916"
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant font-mono text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                  <FieldError id="resetCode-error" message={resetForm.errors.resetCode} />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    New Password
                    <RequiredMark />
                  </span>
                  <input
                    type="password"
                    name="newPassword"
                    data-label="New password"
                    required
                    minLength={8}
                    maxLength={128}
                    autoComplete="new-password"
                    {...resetForm.fieldProps('newPassword', 'reset-password-rules')}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Create a strong password"
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                  <FieldError id="newPassword-error" message={resetForm.errors.newPassword} />
                </label>
              </div>
              {newPassword && <PasswordChecklist id="reset-password-rules" password={newPassword} />}

              <button
                type="submit"
                disabled={resetSubmitting}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg transition-colors disabled:opacity-60"
              >
                <RefreshCw className="w-4 h-4" />
                {resetSubmitting ? 'Updating...' : 'Update Password & Sign In'}
              </button>

              {resetConfirm && (
                <div className="p-3 rounded-lg bg-found-container text-on-found-container font-body text-body-sm font-medium flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Password updated.</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => navigate('/login')}
                    className="font-label text-label-sm underline shrink-0"
                  >
                    Sign In Now →
                  </button>
                </div>
              )}
            </form>
          )}

          <div className="pt-4 mt-5 border-t border-outline-variant flex items-center justify-between text-body-sm">
            <a
              href="/login"
              onClick={(e) => {
                e.preventDefault();
                navigate('/login');
              }}
              className="font-label text-label-md text-on-surface-muted hover:text-primary flex items-center gap-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign In
            </a>
            <a
              href="/register"
              onClick={(e) => {
                e.preventDefault();
                // The registration form restores the saved draft, so nothing has to be retyped.
                navigate('/register');
              }}
              className="font-label text-label-md text-primary hover:underline"
            >
              Edit Registration Details
            </a>
          </div>
        </div>
      </main>
    </div>
  );
}
