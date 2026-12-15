import { LegalLinks } from '../components/LegalLinks.tsx';
import React, { useEffect, useRef, useState } from 'react';
import { BadgeCheck, ChevronDown, Lock, MailCheck, Search, ShieldCheck } from 'lucide-react';
import { apiFetch, uploadImageFile } from '../api/client.ts';
import { PortalNavbar } from '../components/PortalNavbar.tsx';
import { useAuth, type ClientUser } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { DEFAULT_AVATAR_URL, PLM_COLLEGES, getCollegeByCode } from '../shared/domain.ts';
import { FieldError, RequiredLegend, RequiredMark } from '../components/form/FormParts.tsx';
import { useFormValidation } from '../hooks/useFormValidation.ts';

export function ProfilePage() {
  const { user, setUserDirect, logout } = useAuth();
  const { navigate } = useRouter();

  const [nickname, setNickname] = useState(user?.nickname || '');
  const [selectedCollege, setSelectedCollege] = useState(user?.college || 'CISTM');
  const [collegeSearch, setCollegeSearch] = useState(getCollegeByCode(user?.college || 'CISTM').label);
  const [collegeListOpen, setCollegeListOpen] = useState(false);
  const [preferredContact, setPreferredContact] = useState(
    user?.preferredContact || 'PLM Email & In-App Alerts'
  );
  const [notifClaimUpdates, setNotifClaimUpdates] = useState(user?.notifClaimUpdates ?? true);
  const [notifSmartAlerts, setNotifSmartAlerts] = useState(user?.notifSmartAlerts ?? true);
  const [avatarUrl, setAvatarUrl] = useState(user?.avatarUrl || DEFAULT_AVATAR_URL);

  const [saving, setSaving] = useState(false);
  const [savedLabel, setSavedLabel] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoUpdated, setPhotoUpdated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const detailsForm = useFormValidation();
  const deleteForm = useFormValidation();

  const handleDeleteAccount = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setDeleteError(null);
    if (
      !deleteForm.validate(e.currentTarget, {
        deleteConfirm: deleteConfirm && deleteConfirm !== 'DELETE' ? 'Type DELETE in capital letters to confirm.' : null,
      })
    ) {
      return;
    }
    if (deleteConfirm !== 'DELETE') {
      setDeleteError('Type DELETE in capital letters to confirm.');
      return;
    }
    setDeleteBusy(true);
    try {
      await apiFetch('/api/profile/delete', {
        method: 'POST',
        body: JSON.stringify({ password: deletePassword, confirmText: deleteConfirm }),
      });
      setUserDirect(null);
      navigate('/');
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Could not delete your account.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const collegeWrapRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!user) return;
    setNickname(user.nickname);
    setSelectedCollege(user.college);
    setCollegeSearch(getCollegeByCode(user.college).label);
    setPreferredContact(user.preferredContact);
    setNotifClaimUpdates(user.notifClaimUpdates);
    setNotifSmartAlerts(user.notifSmartAlerts);
    setAvatarUrl(user.avatarUrl || DEFAULT_AVATAR_URL);
  }, [user]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (collegeWrapRef.current && !collegeWrapRef.current.contains(e.target as Node)) {
        setCollegeListOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  if (!user) return null;

  const currentCollege = getCollegeByCode(selectedCollege);
  const displayedNick = nickname.trim() || user.nickname;

  const filteredColleges = PLM_COLLEGES.filter((c) => {
    const q = collegeSearch.trim().toLowerCase();
    if (!q || q === currentCollege.label.toLowerCase()) return true;
    return c.label.toLowerCase().includes(q) || c.code.toLowerCase().includes(q);
  });

  const persistProfile = async (overrides: Partial<{
    nickname: string;
    college: string;
    preferredContact: string;
    notifClaimUpdates: boolean;
    notifSmartAlerts: boolean;
    avatarUrl: string;
  }> = {}) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; user: ClientUser }>('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          nickname: overrides.nickname ?? displayedNick,
          college: overrides.college ?? selectedCollege,
          preferredContact: overrides.preferredContact ?? preferredContact,
          notifClaimUpdates: overrides.notifClaimUpdates ?? notifClaimUpdates,
          notifSmartAlerts: overrides.notifSmartAlerts ?? notifSmartAlerts,
          avatarUrl: overrides.avatarUrl ?? avatarUrl,
        }),
      });
      setUserDirect(res.user);
      setSavedLabel(true);
      setTimeout(() => setSavedLabel(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile changes.');
    } finally {
      setSaving(false);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPhotoBusy(true);
    setError(null);
    try {
      const url = await uploadImageFile(file);
      setAvatarUrl(url);
      await persistProfile({ avatarUrl: url });
      setPhotoUpdated(true);
      setTimeout(() => setPhotoUpdated(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update profile photo.');
    } finally {
      setPhotoBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-background text-on-surface font-body antialiased">
      <PortalNavbar />

      <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 font-body text-body-sm text-on-surface-muted">
              <span>Account</span>
              <span>/</span>
              <span className="text-on-surface font-medium">Profile</span>
            </nav>
            <h1 className="font-headline text-headline-sm text-on-surface mt-0.5">Profile &amp; Account Settings</h1>
          </div>
          <button
            type="button"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-outline-variant bg-surface text-lost hover:bg-lost-container/40 font-label text-label-md self-start sm:self-center"
          >
            Sign Out
          </button>
        </header>

        <main className="flex-1 space-y-6">
          {error && (
            <div className="px-4 py-3 rounded-lg bg-lost-container text-on-lost-container font-body text-body-sm">
              {error}
            </div>
          )}

          {/* Identity Card */}
          <section className="bg-surface rounded-xl border border-outline-variant p-6 flex flex-col sm:flex-row items-center gap-6">
            <img
              src={avatarUrl || DEFAULT_AVATAR_URL}
              alt={displayedNick}
              className="w-24 h-24 rounded-full object-cover ring-4 ring-primary-container shrink-0"
            />
            <div className="text-center sm:text-left space-y-1.5 flex-1 min-w-0">
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                <h2 className="font-headline text-headline-md text-on-surface">{displayedNick}</h2>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm">
                  <BadgeCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Verified • {selectedCollege}</span>
                </span>
              </div>
              <p className="font-body text-body-md text-on-surface-muted">{currentCollege.label}</p>
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-0.5">
                <span className="inline-flex items-center gap-1 font-mono text-mono-sm text-primary">
                  <Lock className="w-3 h-3 text-on-surface-muted" aria-hidden="true" />
                  <span>Email visible to you &amp; moderators only</span>
                </span>
                <span className="text-on-surface-muted hidden sm:inline">·</span>
                <span className="font-mono text-mono-sm text-on-surface-muted">{user.email}</span>
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handlePhotoUpload}
            />
            <button
              type="button"
              disabled={photoBusy}
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 rounded-lg border border-outline-variant font-label text-label-lg text-on-surface hover:bg-surface-muted shrink-0 disabled:opacity-60"
            >
              {photoBusy ? 'Uploading...' : photoUpdated ? 'Photo Updated' : 'Change Photo'}
            </button>
          </section>

          {/* Public Nickname & Account Details Form */}
          <form
            noValidate
            onChange={detailsForm.handleChange}
            onSubmit={(e) => {
              e.preventDefault();
              const typed = collegeSearch.trim().toLowerCase();
              const collegeOk =
                Boolean(selectedCollege) &&
                PLM_COLLEGES.some((c) => c.code === selectedCollege && (!typed || c.label.toLowerCase() === typed || c.code.toLowerCase() === typed));
              const ok = detailsForm.validate(e.currentTarget, {
                college: collegeSearch.trim() && !collegeOk ? 'Please choose your PLM college from the list.' : null,
              });
              if (ok) void persistProfile();
            }}
            className="bg-surface rounded-xl border border-outline-variant p-6 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="font-headline text-headline-sm text-on-surface">Public nickname &amp; details</h3>
                <p className="font-body text-body-sm text-on-surface-muted mt-0.5">
                  Other students only see your nickname, college, and verified badge. Your legal name and email address are
                  visible only to you and platform moderators.
                </p>
                <RequiredLegend className="mt-1" />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">
                  Public Nickname
                  <RequiredMark />
                </span>
                <input
                  id="nickname-input"
                  name="nickname"
                  data-label="Nickname"
                  type="text"
                  required
                  minLength={2}
                  value={nickname}
                  maxLength={24}
                  {...detailsForm.fieldProps('nickname')}
                  onChange={(e) => setNickname(e.target.value)}
                  className="px-3.5 py-2.5 rounded-lg bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-0"
                />
                <FieldError id="nickname-error" message={detailsForm.errors.nickname} />
                <span className="font-body text-body-sm text-on-surface-muted">
                  Shown publicly instead of your legal name.
                </span>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface flex items-center justify-between">
                  <span>Verified Legal Name (Private)</span>
                  <span className="inline-flex items-center gap-1 font-label text-label-sm text-found">
                    <Lock className="w-3 h-3" aria-hidden="true" />
                    You &amp; Moderators Only
                  </span>
                </span>
                <input
                  type="text"
                  value={user.fullName}
                  disabled
                  className="px-3.5 py-2.5 rounded-lg bg-surface-muted border border-outline-variant text-body-md text-on-surface-muted"
                />
                <span className="font-body text-body-sm text-on-surface-muted">Hidden from other students.</span>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface flex items-center justify-between">
                  <span>Email (Private)</span>
                  <span className="inline-flex items-center gap-1 font-label text-label-sm text-on-surface-muted">
                    <Lock className="w-3 h-3" aria-hidden="true" />
                    You &amp; Moderators Only
                  </span>
                </span>
                <input
                  type="email"
                  value={user.email}
                  disabled
                  className="px-3.5 py-2.5 rounded-lg bg-surface-muted border border-outline-variant text-body-md text-on-surface-muted"
                />
              </label>

              <div className="flex flex-col gap-1.5 relative" ref={collegeWrapRef}>
                <label htmlFor="prof-college-search" className="font-label text-label-md text-on-surface">
                  College
                  <RequiredMark />
                </label>
                <div className="relative flex items-center">
                  <span aria-hidden="true" className="absolute left-3.5 text-on-surface-muted pointer-events-none">
                    <Search className="w-4 h-4" />
                  </span>
                  <input
                    id="prof-college-search"
                    name="college"
                    data-label="College"
                    required
                    {...detailsForm.fieldProps('college')}
                    type="text"
                    autoComplete="off"
                    value={collegeSearch}
                    placeholder="Search college acronym or name..."
                    onFocus={() => setCollegeListOpen(true)}
                    onChange={(e) => {
                      setCollegeSearch(e.target.value);
                      setCollegeListOpen(true);
                    }}
                    className="w-full pl-10 pr-9 py-2.5 rounded-lg bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-0"
                  />
                  <button
                    type="button"
                    onClick={() => setCollegeListOpen((v) => !v)}
                    aria-label="Toggle college list"
                    className="absolute right-3 text-on-surface-muted hover:text-on-surface"
                  >
                    <ChevronDown className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>

                <FieldError id="college-error" message={detailsForm.errors.college} />
                {collegeListOpen && (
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
                            setCollegeSearch(c.label);
                            setCollegeListOpen(false);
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

              <label className="flex flex-col gap-1.5 sm:col-span-2">
                <span className="font-label text-label-md text-on-surface">
                  Preferred Pickup / Contact
                  <RequiredMark />
                </span>
                <select
                  name="preferredContact"
                  required
                  value={preferredContact}
                  onChange={(e) => setPreferredContact(e.target.value)}
                  className="px-3.5 py-2.5 rounded-lg bg-surface border border-outline-variant text-body-md text-on-surface"
                >
                  <option value="PLM Email & In-App Alerts">Email &amp; In-App Alerts</option>
                  <option value="In-App Alerts Only">In-App Alerts Only</option>
                </select>
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-lg bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg disabled:opacity-60"
              >
                {saving ? 'Saving...' : savedLabel ? 'Changes Saved' : 'Save Changes'}
              </button>
            </div>
          </form>

          {/* Verification & Public Badge */}
          <section className="bg-surface rounded-xl border border-outline-variant p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-headline text-headline-sm text-on-surface">Identity verification</h3>
                <p className="font-body text-body-sm text-on-surface-muted mt-0.5">
                  Verify your email address so others trust your nickname. Student numbers are never collected on
                  this independent platform.
                </p>
              </div>
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface-muted border border-outline-variant self-start sm:self-center shrink-0">
                <span className="font-body text-body-sm text-on-surface-muted">Public preview:</span>
                <span className="font-title text-title-md text-on-surface">{displayedNick}</span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm">
                  <BadgeCheck className="w-3 h-3" aria-hidden="true" />
                  <span>Verified • {selectedCollege}</span>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-lg border border-outline-variant p-4 flex items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-lg bg-found-container text-on-found-container flex items-center justify-center shrink-0">
                    <MailCheck className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="font-title text-title-md text-on-surface">Email Address</p>
                    <p className="font-body text-body-sm text-on-surface-muted mt-0.5">
                      <span className="font-mono text-mono-sm text-on-surface">{user.email}</span> · Private
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm shrink-0">
                  Verified
                </span>
              </div>

              <div className="rounded-lg border border-outline-variant p-4 flex items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-lg bg-found-container text-on-found-container flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="font-title text-title-md text-on-surface">Public Nickname &amp; College</p>
                    <p className="font-body text-body-sm text-on-surface-muted mt-0.5">
                      {displayedNick} · {selectedCollege}
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm shrink-0">
                  Active
                </span>
              </div>
            </div>
          </section>

          {/* Notification Preferences */}
          <section className="bg-surface rounded-xl border border-outline-variant p-6 space-y-4">
            <h3 className="font-headline text-headline-sm text-on-surface">Notification preferences</h3>
            <label className="flex items-center justify-between py-2 cursor-pointer">
              <div>
                <p className="font-title text-title-md text-on-surface">Claim &amp; verification updates</p>
                <p className="font-body text-body-sm text-on-surface-muted">
                  Claims on my posts, claim decisions, new chat messages and withdrawn listings
                </p>
              </div>
              <input
                type="checkbox"
                checked={notifClaimUpdates}
                onChange={(e) => {
                  const next = e.target.checked;
                  setNotifClaimUpdates(next);
                  void persistProfile({ notifClaimUpdates: next });
                }}
                className="rounded border-outline text-primary focus:ring-primary w-5 h-5"
              />
            </label>
            <label className="flex items-center justify-between py-2 cursor-pointer border-t border-outline-variant">
              <div>
                <p className="font-title text-title-md text-on-surface">Smart item match alerts</p>
                <p className="font-body text-body-sm text-on-surface-muted">
                  Alert me when a new report looks like a match for one of mine (same category, place, date or words)
                </p>
              </div>
              <input
                type="checkbox"
                checked={notifSmartAlerts}
                onChange={(e) => {
                  const next = e.target.checked;
                  setNotifSmartAlerts(next);
                  void persistProfile({ notifSmartAlerts: next });
                }}
                className="rounded border-outline text-primary focus:ring-primary w-5 h-5"
              />
            </label>
          </section>

          {/* Delete account */}
          <section
            aria-labelledby="delete-account-heading"
            className="bg-surface rounded-xl border border-lost/40 p-6 space-y-4"
          >
            <div>
              <h3 id="delete-account-heading" className="font-headline text-headline-sm text-lost">
                Delete my account
              </h3>
              <p className="font-body text-body-sm text-on-surface-muted mt-1">
                This permanently deletes your profile, your lost and found posts and their photos, your claims, chats
                and notifications. It cannot be undone. Read what we keep in the{' '}
                <a
                  href="/privacy"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('/privacy');
                  }}
                  className="text-primary underline"
                >
                  Privacy Policy
                </a>
                .
              </p>
            </div>
            <form
              onSubmit={(e) => void handleDeleteAccount(e)}
              onChange={deleteForm.handleChange}
              noValidate
              className="grid grid-cols-1 sm:grid-cols-2 gap-3"
            >
              <RequiredLegend className="sm:col-span-2" />
              <label className="block">
                <span className="font-label text-label-md text-on-surface">
                  Your password
                  <RequiredMark />
                </span>
                <input
                  type="password"
                  name="deletePassword"
                  data-label="Password"
                  autoComplete="current-password"
                  required
                  {...deleteForm.fieldProps('deletePassword')}
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  className="mt-1 w-full px-3.5 py-2 rounded border border-outline-variant bg-surface text-body-md text-on-surface"
                />
                <span className="block mt-1">
                  <FieldError id="deletePassword-error" message={deleteForm.errors.deletePassword} />
                </span>
              </label>
              <label className="block">
                <span className="font-label text-label-md text-on-surface">
                  Type DELETE to confirm
                  <RequiredMark />
                </span>
                <input
                  type="text"
                  name="deleteConfirm"
                  data-label="Confirmation"
                  data-required-message="Type DELETE in capital letters to confirm."
                  autoComplete="off"
                  required
                  {...deleteForm.fieldProps('deleteConfirm')}
                  value={deleteConfirm}
                  onChange={(e) => setDeleteConfirm(e.target.value)}
                  className="mt-1 w-full px-3.5 py-2 rounded border border-outline-variant bg-surface text-body-md text-on-surface"
                />
                <span className="block mt-1">
                  <FieldError id="deleteConfirm-error" message={deleteForm.errors.deleteConfirm} />
                </span>
              </label>
              {deleteError && (
                <p role="alert" className="sm:col-span-2 font-body text-body-sm text-lost">
                  {deleteError}
                </p>
              )}
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={deleteBusy || deleteConfirm !== 'DELETE' || !deletePassword}
                  className="px-4 py-2 rounded bg-lost text-on-lost font-label text-label-lg hover:opacity-90 disabled:opacity-50"
                >
                  {deleteBusy ? 'Deleting…' : 'Permanently delete my account'}
                </button>
              </div>
            </form>
          </section>
        </main>
      </div>

      <footer className="bg-brand text-on-brand py-5 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-body-sm">
          <span>PLMahanap · Independent Student-Built Platform · Not officially affiliated with PLM.</span>
          <LegalLinks className="text-accent" />
          <button
            type="button"
            onClick={() => navigate('/browse')}
            className="font-label text-accent hover:underline"
          >
            Browse Found Items →
          </button>
        </div>
      </footer>
    </div>
  );
}
