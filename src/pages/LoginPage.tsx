import React, { useState } from 'react';
import { ArrowLeft, BadgeCheck, Eye, EyeOff, Lock, Mail, ShieldCheck, X } from 'lucide-react';
import { ApiError, apiFetch } from '../api/client.ts';
import { useAuth, type ClientUser } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import BrandLogo from '../components/BrandLogo.tsx';
import ThemeToggle from '../components/ThemeToggle.tsx';
import { FieldError, RequiredLegend, RequiredMark } from '../components/form/FormParts.tsx';
import { useFormValidation } from '../hooks/useFormValidation.ts';

export function LoginPage() {
  const { navigate } = useRouter();
  const { setUserDirect, refreshMe, setPendingOtpContext } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [forgotOpen, setForgotOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetStatus, setResetStatus] = useState<string | null>(null);
  const loginForm = useFormValidation();
  const resetForm = useFormValidation();

  const handleLogin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!loginForm.validate(e.currentTarget)) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{ ok: boolean; user: ClientUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, keepSignedIn }),
      });
      setUserDirect(res.user);
      await refreshMe();
      navigate(res.user.role === 'moderator' ? '/admin' : '/browse');
    } catch (err) {
      if (err instanceof ApiError && err.data?.needsVerification) {
        setPendingOtpContext(
          typeof err.data.email === 'string' ? err.data.email : email,
          typeof err.data.devOtp === 'string' ? err.data.devOtp : null
        );
        navigate('/verify-email');
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestReset = async () => {
    setResetStatus(null);
    try {
      const res = await apiFetch<{ email: string; devOtp?: string }>('/api/auth/request-reset', {
        method: 'POST',
        body: JSON.stringify({ email: resetEmail }),
      });
      setPendingOtpContext(res.email, res.devOtp ?? null);
      setForgotOpen(false);
      navigate('/verify-email?mode=reset');
    } catch (err) {
      setResetStatus(err instanceof Error ? err.message : 'Unable to send reset code.');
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
            PLM Community Portal
          </span>
          <h1 className="font-headline text-headline-lg-mobile lg:text-headline-lg text-balance">
            A Campus That Cares, A Community That Shares.
          </h1>
          <p className="font-body text-body-lg opacity-90 text-pretty">
            Sign in with the email address you registered with to report lost belongings and connect directly with
            finders in the PLM community.
          </p>
        </div>

        <div className="relative z-10 bg-brand/90 rounded-lg p-4 border border-on-brand/20 flex items-center gap-3 max-w-md">
          <ShieldCheck className="w-5 h-5 text-accent shrink-0" />
          <p className="font-body text-body-sm opacity-90 text-balance">
            PLMahanap is an independent student-built platform and is not officially affiliated with Pamantasan ng Lungsod ng Maynila (PLM).
          </p>
        </div>
      </aside>

      {/* Right Auth Card */}
      <main className="relative flex-1 flex items-center justify-center p-6 pt-16 sm:p-10 sm:pt-16 lg:p-16">
        <ThemeToggle className="absolute top-4 right-4" />
        <div className="w-full max-w-md bg-surface rounded-xl border border-outline-variant p-6 sm:p-8">
          <div role="tablist" aria-label="Authentication mode" className="grid grid-cols-2 gap-1 p-1 rounded-md bg-surface-muted mb-6">
            <span
              role="tab"
              aria-selected="true"
              className="py-2 rounded font-label text-label-lg bg-surface text-primary border border-outline-variant text-center"
            >
              Sign In
            </span>
            <a
              href="/register"
              role="tab"
              aria-selected="false"
              onClick={(e) => {
                e.preventDefault();
                navigate('/register');
              }}
              className="py-2 rounded font-label text-label-lg text-on-surface-muted hover:text-primary text-center transition-colors duration-state-change"
            >
              Register
            </a>
          </div>

          <form onSubmit={handleLogin} onChange={loginForm.handleChange} noValidate className="space-y-4">
            <div className="mb-2">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm mb-2">
                <BadgeCheck className="w-3.5 h-3.5" />
                <span>Verified Members Only</span>
              </div>
              <h2 className="font-headline text-headline-md text-on-surface">Welcome back</h2>
              <p className="font-body text-body-md text-on-surface-muted">
                Sign in with your verified email address.
              </p>
              <RequiredLegend className="mt-1" />
            </div>

            {error && (
              <div role="alert" className="rounded-lg border border-lost/30 bg-lost-container px-3.5 py-2.5 text-body-sm text-on-lost-container font-medium">
                {error}
              </div>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">
                Email Address
                <RequiredMark />
              </span>
              <div className="relative flex items-center">
                <span aria-hidden="true" className="absolute left-3.5 text-on-surface-muted pointer-events-none">
                  <Mail className="w-4 h-4" />
                </span>
                <input
                  type="email"
                  name="email"
                  data-label="Email address"
                  autoComplete="email"
                  inputMode="email"
                  maxLength={254}
                  required
                  {...loginForm.fieldProps('email')}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@gmail.com"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                />
              </div>
              <FieldError id="email-error" message={loginForm.errors.email} />
              <span className="font-body text-body-sm text-on-surface-muted">
                Only verified accounts can view unblurred photos and claim items.
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="font-label text-label-md text-on-surface">
                  Password
                  <RequiredMark />
                </span>
                <a
                  href="/verify-email?mode=reset"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('/verify-email?mode=reset');
                  }}
                  className="font-label text-label-md text-primary hover:underline"
                >
                  Forgot password?
                </a>
              </div>
              <div className="relative flex items-center">
                <span aria-hidden="true" className="absolute left-3.5 text-on-surface-muted pointer-events-none">
                  <Lock className="w-4 h-4" />
                </span>
                <input
                  type={showPass ? 'text' : 'password'}
                  name="password"
                  data-label="Password"
                  autoComplete="current-password"
                  required
                  {...loginForm.fieldProps('password')}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-10 pr-10 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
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
              <FieldError id="password-error" message={loginForm.errors.password} />
            </label>

            <label className="flex items-center gap-2 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={keepSignedIn}
                onChange={(e) => setKeepSignedIn(e.target.checked)}
                className="rounded border-outline text-primary focus:ring-primary"
              />
              <span className="font-body text-body-md text-on-surface-muted">Keep me signed in on this device</span>
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-primary text-on-primary hover:bg-primary-hover transition-colors duration-state-change disabled:opacity-60"
            >
              <span className="font-label text-label-lg">
                {submitting ? 'Signing In...' : 'Sign In to PLMahanap'}
              </span>
            </button>

            <div className="pt-4 border-t border-outline-variant flex items-center justify-between text-body-sm">
              <a
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/');
                }}
                className="font-label text-label-md text-on-surface-muted hover:text-primary flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back to Home
              </a>
              <button
                type="button"
                onClick={() => setForgotOpen(true)}
                className="font-label text-label-md text-primary hover:underline"
              >
                Reset via Email
              </button>
            </div>
          </form>
        </div>
      </main>

      {forgotOpen && (
        <div
          className="fixed inset-0 z-50 bg-scrim/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="forgot-title"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!resetForm.validate(e.currentTarget)) return;
              void handleRequestReset();
            }}
            onChange={resetForm.handleChange}
            noValidate
            className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="forgot-title" className="font-headline text-headline-sm text-on-surface">
                Reset PLMahanap password
              </h3>
              <button
                type="button"
                onClick={() => setForgotOpen(false)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-full hover:bg-surface-muted flex items-center justify-center text-on-surface-muted"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="font-body text-body-md text-on-surface-muted">
              Enter your registered email address and we will send a 6-digit password reset code.
            </p>
            {resetStatus && (
              <p role="alert" className="text-body-sm text-lost font-medium">{resetStatus}</p>
            )}
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">
                Email Address
                <RequiredMark />
              </span>
              <input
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
                className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
              />
              <FieldError id="resetEmail-error" message={resetForm.errors.resetEmail} />
            </label>
            <RequiredLegend />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setForgotOpen(false)}
                className="px-4 py-2 rounded border border-outline-variant font-label text-label-lg text-on-surface"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded bg-primary text-on-primary font-label text-label-lg"
              >
                Send Reset Code
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
