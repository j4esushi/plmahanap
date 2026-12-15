import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BadgeCheck, ChevronDown, Eye, EyeOff, Lock, Mail, PencilLine, Search, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../api/client.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { PLM_COLLEGES } from '../shared/domain.ts';
import { EMAIL_FORMAT_ERROR, isValidEmail } from '../shared/masking.ts';
import { FieldError, RequiredLegend, RequiredMark } from '../components/form/FormParts.tsx';
import { useFormValidation } from '../hooks/useFormValidation.ts';
import { getPasswordIssues } from '../shared/password.ts';
import { PasswordChecklist } from '../components/PasswordChecklist.tsx';
import BrandLogo from '../components/BrandLogo.tsx';
import ThemeToggle from '../components/ThemeToggle.tsx';
import {
  clearRegistrationDraft,
  getDraftPassword,
  loadRegistrationDraft,
  saveRegistrationDraft,
  setDraftPassword,
} from '../context/registrationDraft.ts';

export function RegisterPage() {
  const { navigate } = useRouter();
  const { setPendingOtpContext } = useAuth();

  // Restore anything typed earlier (e.g. after "Edit Registration" on the verification screen).
  const [initialDraft] = useState(() => loadRegistrationDraft());
  const [fullName, setFullName] = useState(initialDraft?.fullName ?? '');
  const [nickname, setNickname] = useState(initialDraft?.nickname ?? '');
  const [collegeQuery, setCollegeQuery] = useState(initialDraft?.collegeQuery ?? '');
  const [selectedCollege, setSelectedCollege] = useState(initialDraft?.collegeCode ?? '');
  const [collegeMenuOpen, setCollegeMenuOpen] = useState(false);
  const [email, setEmail] = useState(initialDraft?.email ?? '');
  const [password, setPassword] = useState(() => getDraftPassword());
  const [confirmPassword, setConfirmPassword] = useState(() => getDraftPassword());
  const [confirmTouched, setConfirmTouched] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [agreed, setAgreed] = useState(initialDraft?.agreed ?? false);
  const [passwordTouched, setPasswordTouched] = useState(false);
  const isEditing = Boolean(initialDraft && (initialDraft.email || initialDraft.fullName));

  useEffect(() => {
    saveRegistrationDraft({ fullName, nickname, collegeCode: selectedCollege, collegeQuery, email, agreed });
  }, [fullName, nickname, selectedCollege, collegeQuery, email, agreed]);

  useEffect(() => {
    setDraftPassword(password);
  }, [password]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const collegeWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (collegeWrapRef.current && !collegeWrapRef.current.contains(e.target as Node)) {
        setCollegeMenuOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  const filteredColleges = PLM_COLLEGES.filter((c) => {
    const q = collegeQuery.trim().toLowerCase();
    return !q || c.label.toLowerCase().includes(q);
  });

  const { errors, validate, handleChange, fieldProps } = useFormValidation();

  const handleRegister = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const typedCollege = collegeQuery.trim().toLowerCase();
    const matchedCollege =
      selectedCollege ||
      PLM_COLLEGES.find(
        (c) =>
          c.code.toLowerCase() === typedCollege ||
          c.name.toLowerCase() === typedCollege ||
          c.label.toLowerCase() === typedCollege
      )?.code ||
      '';
    const passwordIssuesForForm = getPasswordIssues(password);
    const formOk = validate(e.currentTarget, {
      college: collegeQuery.trim()
        ? matchedCollege
          ? null
          : 'Please choose your PLM college from the list.'
        : 'Please choose your college.',
      email: email.trim() && !isValidEmail(email) ? EMAIL_FORMAT_ERROR : null,
      password:
        password && passwordIssuesForForm.length
          ? `Your password still needs: ${passwordIssuesForForm.join(', ').toLowerCase()}.`
          : null,
      confirmPassword: confirmPassword && confirmPassword !== password ? 'Passwords do not match.' : null,
    });
    if (!formOk) {
      if (password) setPasswordTouched(true);
      if (confirmPassword) setConfirmTouched(true);
      setError('Please fix the highlighted fields below.');
      return;
    }
    if (!matchedCollege) {
      setError('Please choose your PLM college from the list.');
      return;
    }
    if (!isValidEmail(email)) {
      setError(EMAIL_FORMAT_ERROR);
      return;
    }
    const passwordIssues = getPasswordIssues(password);
    if (passwordIssues.length) {
      setPasswordTouched(true);
      setError(`Your password still needs: ${passwordIssues.join(', ').toLowerCase()}.`);
      return;
    }
    if (confirmPassword !== password) {
      setConfirmTouched(true);
      setError('Passwords do not match. Please re-type the same password in both fields.');
      return;
    }
    if (!agreed) {
      setError('Please agree to the Privacy Policy & Terms.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ email: string; devOtp?: string }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          nickname,
          college: matchedCollege,
          email,
          password,
        }),
      });
      setPendingOtpContext(res.email, res.devOtp ?? null);
      navigate('/verify-email');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register.');
    } finally {
      setSubmitting(false);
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
            Create your PLMahanap account with any email address you use (Gmail, Yahoo, Outlook, PLM and others) to
            post lost or found items, unblur sensitive photos, and message finders directly.
          </p>
        </div>

        <div className="relative z-10 bg-brand/90 rounded-lg p-4 border border-on-brand/20 flex items-center gap-3 max-w-md">
          <ShieldCheck className="w-5 h-5 text-accent shrink-0" />
          <p className="font-body text-body-sm opacity-90 text-balance">
            PLMahanap is an independent student-built platform and is not officially affiliated with Pamantasan ng Lungsod ng Maynila (PLM).
          </p>
        </div>
      </aside>

      {/* Right Registration Card */}
      <main className="relative flex-1 flex items-center justify-center p-6 pt-16 sm:p-10 sm:pt-16 lg:p-16">
        <ThemeToggle className="absolute top-4 right-4" />
        <div className="w-full max-w-md">
          <div className="bg-surface rounded-xl border border-outline-variant p-6 sm:p-8">
            <div role="tablist" aria-label="Authentication mode" className="grid grid-cols-2 gap-1 p-1 rounded-md bg-surface-muted mb-6">
              <a
                href="/login"
                role="tab"
                aria-selected="false"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/login');
                }}
                className="py-2 rounded font-label text-label-lg text-on-surface-muted hover:text-primary text-center transition-colors duration-state-change"
              >
                Sign In
              </a>
              <span
                role="tab"
                aria-selected="true"
                className="py-2 rounded font-label text-label-lg bg-surface text-primary border border-outline-variant text-center"
              >
                Register
              </span>
            </div>

            <form onSubmit={handleRegister} onChange={handleChange} noValidate className="space-y-4">
              <div className="mb-2">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm mb-2">
                  <BadgeCheck className="w-3.5 h-3.5" />
                  <span>Email Verification Required</span>
                </div>
                <h2 className="font-headline text-headline-md text-on-surface">Create your account</h2>
                <p className="font-body text-body-md text-on-surface-muted">
                  Register with your details and any email address you can access. You can use a nickname publicly.
                </p>
                <RequiredLegend className="mt-1" />
              </div>

              {isEditing && (
                <div className="rounded-lg border border-outline-variant bg-primary-container/50 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-body text-body-sm text-on-primary-container">
                    <PencilLine className="w-4 h-4 shrink-0" aria-hidden="true" />
                    Your details are filled in. Change what you need, then submit again for a new code.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      clearRegistrationDraft();
                      setFullName('');
                      setNickname('');
                      setCollegeQuery('');
                      setSelectedCollege('');
                      setEmail('');
                      setPassword('');
                      setConfirmPassword('');
                      setConfirmTouched(false);
                      setAgreed(false);
                      setPasswordTouched(false);
                    }}
                    className="font-label text-label-md text-primary hover:underline self-start sm:self-auto"
                  >
                    Start over
                  </button>
                </div>
              )}

              {error && (
                <div role="alert" className="rounded-lg border border-lost/30 bg-lost-container px-3.5 py-2.5 text-body-sm text-on-lost-container font-medium">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Full Name (Private)
                    <RequiredMark />
                  </span>
                  <input
                    type="text"
                    name="fullName"
                    data-label="Full name"
                    autoComplete="name"
                    required
                    minLength={2}
                    maxLength={120}
                    {...fieldProps('fullName')}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Maria Clara Santos"
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                  <FieldError id="fullName-error" message={errors.fullName} />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Public Nickname
                    <RequiredMark />
                  </span>
                  <input
                    type="text"
                    name="nickname"
                    data-label="Nickname"
                    autoComplete="nickname"
                    required
                    minLength={2}
                    maxLength={24}
                    {...fieldProps('nickname')}
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    placeholder="Maki"
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                  <FieldError id="nickname-error" message={errors.nickname} />
                </label>
              </div>

              <div className="flex flex-col gap-1.5 relative" ref={collegeWrapRef}>
                <label htmlFor="reg-college-search" className="font-label text-label-md text-on-surface">
                  College
                  <RequiredMark />
                </label>
                <div className="relative flex items-center">
                  <span aria-hidden="true" className="absolute left-3.5 text-on-surface-muted pointer-events-none">
                    <Search className="w-4 h-4" />
                  </span>
                  <input
                    id="reg-college-search"
                    name="college"
                    data-label="College"
                    required
                    {...fieldProps('college')}
                    type="text"
                    autoComplete="off"
                    value={collegeQuery}
                    placeholder="Search college acronym or name (e.g., CISTM)..."
                    onFocus={() => setCollegeMenuOpen(true)}
                    onChange={(e) => {
                      setCollegeQuery(e.target.value);
                      setSelectedCollege('');
                      setCollegeMenuOpen(true);
                    }}
                    className="w-full pl-10 pr-9 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setCollegeMenuOpen((v) => !v)}
                    aria-label="Toggle college list"
                    className="absolute right-3 text-on-surface-muted hover:text-on-surface"
                  >
                    <ChevronDown className="w-4 h-4" />
                  </button>
                </div>

                <FieldError id="college-error" message={errors.college} />
                {collegeMenuOpen && (
                  <ul
                    role="listbox"
                    aria-label="PLM Colleges"
                    className="absolute left-0 right-0 top-full mt-1 max-h-56 overflow-y-auto bg-surface border border-outline-variant rounded-lg py-1 z-30"
                  >
                    {filteredColleges.map((c) => (
                      <li key={c.code}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCollege(c.code);
                            setCollegeQuery(c.label);
                            setCollegeMenuOpen(false);
                          }}
                          className="w-full text-left px-3.5 py-2 text-body-sm text-on-surface hover:bg-primary-container/50"
                        >
                          <span className="font-mono font-medium text-primary">{c.code}</span> — {c.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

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
                    required
                    autoComplete="email"
                    inputMode="email"
                    maxLength={254}
                    {...fieldProps('email', 'register-email-help')}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                </div>
                <FieldError id="email-error" message={errors.email} />
                <span id="register-email-help" className="font-body text-body-sm text-on-surface-muted">
                  We&rsquo;ll send a 6-digit code to confirm it&rsquo;s yours. Only you and moderators can see it.
                </span>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">
                  Password
                  <RequiredMark />
                </span>
                <div className="relative flex items-center">
                  <span aria-hidden="true" className="absolute left-3.5 text-on-surface-muted pointer-events-none">
                    <Lock className="w-4 h-4" />
                  </span>
                  <input
                    type={showPass ? 'text' : 'password'}
                    name="password"
                    data-label="Password"
                    required
                    minLength={8}
                    maxLength={128}
                    autoComplete="new-password"
                    {...fieldProps('password', 'register-password-rules')}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setPasswordTouched(true);
                    }}
                    placeholder="Create a strong password"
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
                <FieldError id="password-error" message={errors.password} />
                {(passwordTouched || password) && <PasswordChecklist id="register-password-rules" password={password} />}
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">
                  Confirm password
                  <RequiredMark />
                </span>
                <div className="relative flex items-center">
                  <span aria-hidden="true" className="absolute left-3.5 text-on-surface-muted pointer-events-none">
                    <Lock className="w-4 h-4" />
                  </span>
                  <input
                    id="register-confirm-password"
                    name="confirmPassword"
                    data-label="Password confirmation"
                    data-required-message="Please re-type your password to confirm it."
                    type={showPass ? 'text' : 'password'}
                    required
                    maxLength={128}
                    autoComplete="new-password"
                    aria-invalid={Boolean(errors.confirmPassword) || (confirmTouched && Boolean(confirmPassword) && confirmPassword !== password) || undefined}
                    aria-describedby={errors.confirmPassword ? 'confirmPassword-error' : 'register-confirm-hint'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    onBlur={() => setConfirmTouched(true)}
                    placeholder="Re-type your password"
                    className="w-full pl-10 pr-10 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    aria-label="Toggle confirm password visibility"
                    className="absolute right-3 text-on-surface-muted hover:text-on-surface"
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <FieldError id="confirmPassword-error" message={errors.confirmPassword} />
                {!errors.confirmPassword && (confirmTouched || confirmPassword.length >= password.length) && confirmPassword && (
                  <span
                    id="register-confirm-hint"
                    role="status"
                    className={`font-body text-body-sm ${confirmPassword === password ? 'text-found' : 'text-lost'}`}
                  >
                    {confirmPassword === password ? 'Passwords match.' : 'Passwords do not match.'}
                  </span>
                )}
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-surface-muted border border-outline-variant cursor-pointer">
                <input
                  type="checkbox"
                  name="agreed"
                  data-label="I agree to the Privacy Policy and Terms of Use"
                  data-required-message="Please agree to the Privacy Policy and Terms of Use to create your account."
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  required
                  {...fieldProps('agreed')}
                  className="mt-0.5 rounded border-outline text-primary focus:ring-primary shrink-0"
                />
                <span className="font-body text-body-sm text-on-surface-muted">
                  <RequiredMark />{' '}
                  I agree to the{' '}
                  <a href="/privacy" target="_blank" rel="noopener" className="font-medium text-primary underline">
                    Privacy Policy
                  </a>{' '}
                  and{' '}
                  <a href="/terms" target="_blank" rel="noopener" className="font-medium text-primary underline">
                    Terms of Use
                  </a>
                  . I
                  understand that PLMahanap collects <span className="font-medium text-on-surface">no student numbers</span>{' '}
                  and that all uploaded item photos are{' '}
                  <span className="font-medium text-on-surface">permanently purged 7 days after a ticket is marked Returned</span>.
                </span>
              </label>
              <FieldError id="agreed-error" message={errors.agreed} />

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-primary text-on-primary hover:bg-primary-hover transition-colors duration-state-change disabled:opacity-60"
              >
                <span className="font-label text-label-lg">
                  {submitting ? 'Creating Account...' : isEditing ? 'Save Changes & Send Code' : 'Create Account'}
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
                <a
                  href="/login"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('/login');
                  }}
                  className="font-label text-label-md text-primary hover:underline"
                >
                  Already have an account? Sign In
                </a>
              </div>
            </form>
          </div>
          <p className="font-body text-body-sm text-on-surface-muted text-center mt-4 text-balance">
            PLMahanap is an independent student-run platform and is not officially affiliated with PLM.
          </p>
        </div>
      </main>
    </div>
  );
}
