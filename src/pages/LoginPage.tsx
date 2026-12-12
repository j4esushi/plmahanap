import React, { useState } from 'react';
import { ArrowLeft, BadgeCheck, Eye, EyeOff, Lock, Mail, ShieldCheck, X } from 'lucide-react';
import { ApiError, apiFetch } from '../api/client.ts';
import { useAuth, type ClientUser } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';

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

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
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
      <aside className="relative lg:w-5/12 bg-primary text-on-primary p-8 lg:p-12 flex flex-col justify-between gap-8 overflow-hidden">
        <img
          src="/assets/images/plm-facade.png"
          alt="Pamantasan ng Lungsod ng Maynila main campus facade"
          className="absolute inset-0 w-full h-full object-cover object-center"
        />
        <div className="absolute inset-0 bg-primary/85" />
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
          className="relative z-10 inline-flex items-center gap-3 self-start"
        >
          <span className="inline-flex items-center px-3 py-1.5 rounded-lg bg-surface">
            <img src="/assets/images/plmahanap-logo.png" alt="PLMahanap" className="h-7 w-auto object-contain" />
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
            Sign in with your @plm.edu.ph email to verify PLM community membership, report lost belongings, and connect
            directly with finders.
          </p>
        </div>

        <div className="relative z-10 bg-primary/90 rounded-lg p-4 border border-on-primary/20 flex items-center gap-3 max-w-md">
          <ShieldCheck className="w-5 h-5 text-accent shrink-0" />
          <p className="font-body text-body-sm opacity-90 text-balance">
            PLMahanap is an independent student-built platform and is not officially affiliated with Pamantasan ng Lungsod ng Maynila (PLM).
          </p>
        </div>
      </aside>

      {/* Right Auth Card */}
      <main className="flex-1 flex items-center justify-center p-6 sm:p-10 lg:p-16">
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

          <form onSubmit={handleLogin} className="space-y-4">
            <div className="mb-2">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm mb-2">
                <BadgeCheck className="w-3.5 h-3.5" />
                <span>Exclusive @plm.edu.ph Access</span>
              </div>
              <h2 className="font-headline text-headline-md text-on-surface">Welcome back</h2>
              <p className="font-body text-body-md text-on-surface-muted">
                Sign in with your verified PLM institutional email.
              </p>
            </div>

            {error && (
              <div className="rounded-lg border border-lost/30 bg-lost-container px-3.5 py-2.5 text-body-sm text-on-lost-container font-medium">
                {error}
              </div>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">PLM Institutional Email</span>
              <div className="relative flex items-center">
                <span aria-hidden="true" className="absolute left-3.5 text-on-surface-muted pointer-events-none">
                  <Mail className="w-4 h-4" />
                </span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="mcsantos2023@plm.edu.ph"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                />
              </div>
              <span className="font-body text-body-sm text-on-surface-muted">
                Only @plm.edu.ph accounts can view unblurred photos and claim items.
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="font-label text-label-md text-on-surface">Password</span>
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
                  required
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
          className="fixed inset-0 z-50 bg-primary/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="forgot-title"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRequestReset();
            }}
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
              Enter your @plm.edu.ph email and we will send a 6-digit password reset code.
            </p>
            {resetStatus && (
              <p className="text-body-sm text-lost font-medium">{resetStatus}</p>
            )}
            <input
              type="email"
              required
              value={resetEmail}
              onChange={(e) => setResetEmail(e.target.value)}
              placeholder="mcsantos2023@plm.edu.ph"
              className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface"
            />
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
