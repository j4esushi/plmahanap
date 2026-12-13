import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  ClipboardCheck,
  FileText,
  MessageSquare,
  MessageSquareHeart,
  Package,
  PackageCheck,
  Users,
} from 'lucide-react';
import { apiFetch } from '../api/client.ts';
import { AdminFeedbackPanel } from '../components/AdminFeedbackPanel.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { getBuildingByCodeOrName } from '../shared/domain.ts';
import type { PlatformAnalytics, PublicItemDTO } from '../shared/filters.ts';

interface ModerationReportDTO {
  id: string;
  reportCode: string;
  targetType: 'listing' | 'chat';
  itemId: string | null;
  ticketId: string | null;
  itemTitle: string | null;
  itemAuthorNickname: string | null;
  threadId: string | null;
  reporterHandle: string;
  reason: string;
  notes: string;
  status: string;
  transcript: Array<{ senderHandle: string; body: string }>;
  reportedUserId: string | null;
  createdAt: string;
}

interface PendingClaimDTO {
  id: string;
  claimCode: string;
  ticketId: string;
  itemTitle: string;
  itemCategoryLabel: string;
  securityQuestion: string | null;
  securityAnswer: string | null;
  custody: string | null;
  claimantHandle: string;
  finderHandle: string;
  finderVerifiedAt: string | null;
  canDecide: boolean;
  createdAt: string;
}

interface AdminUserDTO {
  id: string;
  fullName: string;
  nickname: string;
  email: string;
  college: string;
  role: 'student' | 'moderator';
  isVerified: boolean;
  isSuspended: boolean;
  createdAt: string;
}

type AdminSection = 'overview' | 'items-mgmt' | 'claims-mgmt' | 'users-mgmt' | 'feedback-mgmt';

export function AdminDashboardPage() {
  const { user, logout } = useAuth();
  const { navigate } = useRouter();

  const [analytics, setAnalytics] = useState<PlatformAnalytics | null>(null);
  const [reports, setReports] = useState<ModerationReportDTO[]>([]);
  const [dropOffLogs, setDropOffLogs] = useState<PublicItemDTO[]>([]);
  const [users, setUsers] = useState<AdminUserDTO[]>([]);
  const [pendingClaims, setPendingClaims] = useState<PendingClaimDTO[]>([]);
  const [lastMaintenanceRun, setLastMaintenanceRun] = useState<{ at?: string; trigger?: string; backupRan?: boolean; smtpLogin?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeNav, setActiveNav] = useState<AdminSection>('overview');
  const [modTab, setModTab] = useState<'listings' | 'chats'>('listings');
  const [itemFilter, setItemFilter] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [newFeedbackCount, setNewFeedbackCount] = useState(0);

  const loadAdminOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        analytics: PlatformAnalytics;
        moderationReports: ModerationReportDTO[];
        pendingClaims?: PendingClaimDTO[];
        lastMaintenanceRun?: { at?: string; trigger?: string; backupRan?: boolean; smtpLogin?: string } | null;
        dropOffLogs: PublicItemDTO[];
        users: AdminUserDTO[];
      }>('/api/admin/overview');
      setAnalytics(res.analytics);
      setReports(res.moderationReports || []);
      setPendingClaims(res.pendingClaims || []);
      setDropOffLogs(res.dropOffLogs || []);
      setUsers(res.users || []);
      setLastMaintenanceRun(res.lastMaintenanceRun ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Moderator Console.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminOverview();
  }, [loadAdminOverview]);

  // Links in admin emails (e.g. /admin#feedback-mgmt) jump straight to their section once loaded.
  useEffect(() => {
    if (loading) return;
    const target = window.location.hash.slice(1);
    if (target === 'feedback-mgmt') {
      setActiveNav('feedback-mgmt');
      document.getElementById(target)?.scrollIntoView({ block: 'start' });
    }
  }, [loading]);

  const scrollToSection = (sectionId: AdminSection) => {
    setActiveNav(sectionId);
    const el = document.getElementById(sectionId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleReportAction = async (
    reportId: string,
    action: 'keep_listing' | 'archive_listing' | 'dismiss_chat' | 'suspend_user',
    targetUserId?: string | null
  ) => {
    setBusyAction(`${reportId}-${action}`);
    setError(null);
    try {
      await apiFetch(`/api/admin/reports/${reportId}/action`, {
        method: 'POST',
        body: JSON.stringify({ action, targetUserId }),
      });
      await loadAdminOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete moderation action.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClaimDecision = async (claim: PendingClaimDTO, decision: 'approve' | 'decline') => {
    if (
      decision === 'decline' &&
      !window.confirm(`Reject claim ${claim.claimCode} for ${claim.ticketId}? The claimant will be notified.`)
    ) {
      return;
    }
    setBusyAction(`claim-${claim.id}-${decision}`);
    setError(null);
    try {
      await apiFetch(`/api/claims/${claim.id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      await loadAdminOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the claim.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleSuspend = async (userId: string) => {
    setBusyAction(`user-${userId}`);
    setError(null);
    try {
      await apiFetch(`/api/admin/users/${userId}/toggle-suspend`, { method: 'POST' });
      await loadAdminOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not toggle user suspension.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleItemArchiveToggle = async (it: PublicItemDTO) => {
    let body: string | undefined;
    if (it.status !== 'archived') {
      const reason = window.prompt(
        `Archive ${it.ticketId} "${it.title}"? It will be hidden from Browse and open claims will be closed.\n\nOptional reason for the poster:`,
        ''
      );
      if (reason === null) return;
      body = JSON.stringify({ reason });
    }
    setBusyAction(`item-${it.id}`);
    setError(null);
    try {
      await apiFetch(`/api/admin/items/${it.id}/${it.status === 'archived' ? 'restore' : 'archive'}`, {
        method: 'POST',
        body,
      });
      await loadAdminOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update this listing.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRoleChange = async (u: AdminUserDTO) => {
    const nextRole = u.role === 'moderator' ? 'student' : 'moderator';
    const ok = window.confirm(
      nextRole === 'moderator'
        ? `Make ${u.nickname} (${u.email}) a moderator?\n\nModerators can see student emails, archive listings and suspend accounts.`
        : `Remove moderator access from ${u.nickname} (${u.email})?`
    );
    if (!ok) return;
    setBusyAction(`role-${u.id}`);
    setError(null);
    try {
      await apiFetch(`/api/admin/users/${u.id}/role`, {
        method: 'POST',
        body: JSON.stringify({ role: nextRole }),
      });
      await loadAdminOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change this role.');
    } finally {
      setBusyAction(null);
    }
  };

  const listingReports = reports.filter((r) => r.targetType === 'listing');
  const chatReports = reports.filter((r) => r.targetType === 'chat');
  const openQueueCount = reports.filter((r) => r.status === 'open').length;

  const filteredDropOffLogs = dropOffLogs.filter((it) => {
    const q = itemFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      it.title.toLowerCase().includes(q) ||
      it.ticketId.toLowerCase().includes(q) ||
      it.reporterNickname.toLowerCase().includes(q) ||
      it.building.toLowerCase().includes(q)
    );
  });

  const barColors = ['bg-primary', 'bg-accent', 'bg-found', 'bg-primary', 'bg-accent', 'bg-found'];

  return (
    <div className="min-h-screen bg-background text-on-surface font-body antialiased flex">
      {/* Floating White Moderator Sidebar */}
      <aside className="w-64 shrink-0 p-4 hidden lg:flex flex-col">
        <div className="flex-1 bg-surface rounded-xl border border-outline-variant p-4 flex flex-col justify-between sticky top-4 max-h-[calc(100vh-2rem)]">
          <div className="space-y-4">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate('/');
              }}
              className="flex flex-col gap-1 px-2 py-2 border-b border-outline-variant pb-4"
            >
              <img src="/assets/images/plmahanap-logo.png" alt="PLMahanap" className="h-7 w-auto object-contain self-start" />
              <span className="font-body text-body-sm text-on-surface-muted">Moderator Console</span>
            </a>

            <nav aria-label="Admin navigation" className="space-y-1">
              <button
                type="button"
                onClick={() => scrollToSection('overview')}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-label text-label-md transition-colors ${
                  activeNav === 'overview'
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-muted hover:bg-surface-muted hover:text-on-surface'
                }`}
              >
                <BarChart3 className="w-4 h-4" aria-hidden="true" />
                <span>Overview</span>
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('items-mgmt')}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-label text-label-md transition-colors ${
                  activeNav === 'items-mgmt'
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-muted hover:bg-surface-muted hover:text-on-surface'
                }`}
              >
                <Package className="w-4 h-4" aria-hidden="true" />
                <span>Drop-off Logs</span>
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('claims-mgmt')}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg font-label text-label-md transition-colors ${
                  activeNav === 'claims-mgmt'
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-muted hover:bg-surface-muted hover:text-on-surface'
                }`}
              >
                <span className="flex items-center gap-3">
                  <ClipboardCheck className="w-4 h-4" aria-hidden="true" />
                  <span>Flagged Queue</span>
                </span>
                <span
                  className={`font-mono text-mono-sm font-medium ${
                    activeNav === 'claims-mgmt' ? 'text-on-primary' : 'text-primary'
                  }`}
                >
                  {openQueueCount}
                </span>
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('users-mgmt')}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-label text-label-md transition-colors ${
                  activeNav === 'users-mgmt'
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-muted hover:bg-surface-muted hover:text-on-surface'
                }`}
              >
                <Users className="w-4 h-4" aria-hidden="true" />
                <span>User Moderation</span>
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('feedback-mgmt')}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg font-label text-label-md transition-colors ${
                  activeNav === 'feedback-mgmt'
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-muted hover:bg-surface-muted hover:text-on-surface'
                }`}
              >
                <span className="flex items-center gap-3">
                  <MessageSquareHeart className="w-4 h-4" aria-hidden="true" />
                  <span>Feedback</span>
                </span>
                <span
                  className={`font-mono text-mono-sm font-medium ${
                    activeNav === 'feedback-mgmt' ? 'text-on-primary' : 'text-primary'
                  }`}
                >
                  {newFeedbackCount}
                </span>
              </button>
            </nav>

            <div className="pt-3 space-y-1">
              <span className="px-3 font-label text-label-sm uppercase tracking-wider text-on-surface-muted block mb-1.5">
                Portal Switch
              </span>
              <button
                type="button"
                onClick={() => navigate('/browse')}
                className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-on-surface-muted hover:bg-surface-muted hover:text-on-surface font-label text-label-md transition-colors"
              >
                <ArrowLeftRight className="w-4 h-4" aria-hidden="true" />
                <span>Browse Feed</span>
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-outline-variant px-2 flex items-center justify-between gap-2">
            <div>
              <p className="font-title text-title-md text-on-surface">{user?.fullName || 'Marco Reyes'}</p>
              <p className="font-body text-body-sm text-on-surface-muted">Platform Moderator</p>
            </div>
            <button
              type="button"
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
              className="font-label text-label-sm text-lost hover:underline"
            >
              Out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 p-4 sm:p-6 lg:pl-2 space-y-6 max-w-6xl">
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 font-body text-body-sm text-on-surface-muted">
              <span>Moderator</span>
              <span>/</span>
              <span className="text-on-surface font-medium">Overview</span>
            </nav>
            <h1 className="font-headline text-headline-sm text-on-surface mt-0.5">
              Platform Moderation &amp; Analytics
            </h1>
            <p className="font-body text-body-sm text-on-surface-muted mt-1" id="last-maintenance-run">
              {lastMaintenanceRun?.at && !Number.isNaN(Date.parse(lastMaintenanceRun.at))
                ? `Daily maintenance last ran ${new Date(lastMaintenanceRun.at).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}${lastMaintenanceRun.trigger === 'vercel-cron' ? ' (scheduled)' : ' (manual)'}${lastMaintenanceRun.backupRan ? ' · backup saved' : ''}${lastMaintenanceRun.smtpLogin === 'ok' ? ' · email login OK' : lastMaintenanceRun.smtpLogin === 'failed' ? ' · EMAIL LOGIN FAILING: check the Gmail App Password' : ''}.`
                : 'Daily maintenance has not recorded a run yet.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-center">
            <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent-container text-on-accent-container font-label text-label-sm">
              Moderator Mode
            </span>
            <button
              type="button"
              onClick={() => navigate('/browse')}
              className="lg:hidden px-3 py-2 rounded-lg border border-outline-variant bg-surface font-label text-label-md text-on-surface"
            >
              Browse Feed
            </button>
            <button
              type="button"
              onClick={() => navigate('/report?type=found')}
              className="px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-hover font-label text-label-md"
            >
              + Log Found Item
            </button>
            <button
              type="button"
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
              className="lg:hidden px-3 py-2 rounded-lg border border-outline-variant bg-surface font-label text-label-md text-lost"
            >
              Log Out
            </button>
          </div>
        </header>

        <nav aria-label="Mobile admin navigation" className="lg:hidden flex flex-wrap gap-2">
          {(
            [
              { id: 'overview', label: 'Overview' },
              { id: 'items-mgmt', label: 'Drop-off Logs' },
              { id: 'claims-mgmt', label: `Flagged Queue (${openQueueCount})` },
              { id: 'users-mgmt', label: 'User Moderation' },
              { id: 'feedback-mgmt', label: `Feedback (${newFeedbackCount})` },
            ] as const
          ).map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => scrollToSection(sec.id)}
              className={`px-3 py-1.5 rounded-full font-label text-label-sm ${
                activeNav === sec.id
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface border border-outline-variant text-on-surface-muted'
              }`}
            >
              {sec.label}
            </button>
          ))}
        </nav>

        {error && (
          <div className="px-4 py-3 rounded-lg bg-lost-container text-on-lost-container font-body text-body-sm">
            {error}
          </div>
        )}

        <main className="flex-1 space-y-6">
          {loading || !analytics ? (
            <div className="bg-surface rounded-xl border border-outline-variant p-8 text-center font-body text-body-md text-on-surface-muted">
              Loading live platform analytics...
            </div>
          ) : (
            <>
              {/* Statistics Cards (Material Dashboard 3 Style) */}
              <section id="overview" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                <article className="bg-surface rounded-xl border border-outline-variant p-4 flex flex-col justify-between">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-body text-body-sm text-on-surface-muted">Total Active Reports</p>
                      <p className="font-headline text-headline-md text-on-surface tabular-nums mt-0.5">
                        {analytics.totalActiveReports}
                      </p>
                    </div>
                    <span className="w-11 h-11 rounded-lg bg-primary text-on-primary flex items-center justify-center shrink-0">
                      <FileText className="w-5 h-5" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="mt-4 pt-3 border-t border-outline-variant font-body text-body-sm text-found font-medium">
                    +{analytics.newTodayCount} new today
                  </div>
                </article>

                <article className="bg-surface rounded-xl border border-outline-variant p-4 flex flex-col justify-between">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-body text-body-sm text-on-surface-muted">Active Claims</p>
                      <p className="font-headline text-headline-md text-on-surface tabular-nums mt-0.5">
                        {analytics.activeClaimsCount}
                      </p>
                    </div>
                    <span className="w-11 h-11 rounded-lg bg-primary text-on-primary flex items-center justify-center shrink-0">
                      <MessageSquare className="w-5 h-5" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="mt-4 pt-3 border-t border-outline-variant font-body text-body-sm text-pending font-medium">
                    Peer-to-peer chat verification
                  </div>
                </article>

                <article className="bg-surface rounded-xl border border-outline-variant p-4 flex flex-col justify-between">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-body text-body-sm text-on-surface-muted">Items Returned (Sem)</p>
                      <p className="font-headline text-headline-md text-on-surface tabular-nums mt-0.5">
                        {analytics.itemsReturnedCount}
                      </p>
                    </div>
                    <span className="w-11 h-11 rounded-lg bg-primary text-on-primary flex items-center justify-center shrink-0">
                      <PackageCheck className="w-5 h-5" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="mt-4 pt-3 border-t border-outline-variant font-body text-body-sm text-on-surface-muted">
                    {analytics.recoveryRatePct}% recovery rate
                  </div>
                </article>

                <article className="bg-surface rounded-xl border border-outline-variant p-4 flex flex-col justify-between">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-body text-body-sm text-on-surface-muted">Verified emails</p>
                      <p className="font-headline text-headline-md text-on-surface tabular-nums mt-0.5">
                        {analytics.verifiedUsersCount.toLocaleString()}
                      </p>
                    </div>
                    <span className="w-11 h-11 rounded-lg bg-primary text-on-primary flex items-center justify-center shrink-0">
                      <Users className="w-5 h-5" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="mt-4 pt-3 border-t border-outline-variant font-body text-body-sm text-on-surface-muted">
                    Student community accounts
                  </div>
                </article>
              </section>

              {/* Ownership claims on found posts: final approval by a moderator who is not part of the claim */}
              <section id="pending-claims" className="bg-surface rounded-xl border border-outline-variant p-6 space-y-4">
                <div>
                  <h2 className="font-headline text-headline-sm text-on-surface">
                    Claims Awaiting Approval ({pendingClaims.length})
                  </h2>
                  <p className="font-body text-body-sm text-on-surface-muted">
                    Ownership claims on found items. The finder verifies the answer; a moderator gives final approval.
                    The item is marked Returned only after the Handover PIN is confirmed at turnover.
                  </p>
                </div>
                {pendingClaims.length === 0 ? (
                  <p className="font-body text-body-md text-on-surface-muted">No ownership claims are waiting.</p>
                ) : (
                  <ul className="divide-y divide-outline-variant">
                    {pendingClaims.map((c) => (
                      <li key={c.id} className="py-4 flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <p className="font-title text-title-md text-on-surface">
                            {c.claimCode} · {c.itemTitle}{' '}
                            <span className="font-mono text-mono-sm text-on-surface-muted">
                              ({c.ticketId} · {c.itemCategoryLabel})
                            </span>
                          </p>
                          <p className="font-body text-body-sm text-on-surface-muted">
                            Claimant {c.claimantHandle} · Finder {c.finderHandle}
                          </p>
                          {c.securityQuestion && (
                            <p className="font-body text-body-sm text-on-surface">
                              <strong>Question:</strong> {c.securityQuestion}
                            </p>
                          )}
                          <p className="font-body text-body-sm text-on-surface">
                            <strong>Answer:</strong> {c.securityAnswer || '—'}
                          </p>
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                              c.finderVerifiedAt
                                ? 'bg-found-container text-on-found-container'
                                : 'bg-review-container text-on-review-container'
                            }`}
                          >
                            {c.finderVerifiedAt ? 'Finder verified the answer' : 'Awaiting finder verification'}
                          </span>
                        </div>
                        {c.canDecide ? (
                          <div className="flex flex-wrap gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleClaimDecision(c, 'approve')}
                              className="px-3 py-1.5 rounded bg-primary text-on-primary font-label text-label-sm hover:bg-primary-hover disabled:opacity-60"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleClaimDecision(c, 'decline')}
                              className="px-3 py-1.5 rounded border border-outline-variant bg-surface text-lost font-label text-label-sm hover:bg-surface-muted disabled:opacity-60"
                            >
                              Reject
                            </button>
                          </div>
                        ) : (
                          <span className="font-body text-body-sm text-on-surface-muted shrink-0">
                            You are part of this claim, so another moderator must decide it.
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Moderation & Flagged Evidence */}
              <section id="claims-mgmt" className="bg-surface rounded-xl border border-outline-variant p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="font-headline text-headline-sm text-on-surface">
                      Moderation &amp; Flagged Evidence
                    </h2>
                    <p className="font-body text-body-sm text-on-surface-muted">
                      Review flagged duplicate listings or reported chat transcripts before suspending accounts.
                    </p>
                  </div>
                  <div role="tablist" className="inline-flex p-1 rounded-lg bg-surface-muted border border-outline-variant gap-1 self-start">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={modTab === 'listings'}
                      onClick={() => setModTab('listings')}
                      className={
                        modTab === 'listings'
                          ? 'mod-tab px-3 py-1.5 rounded bg-primary text-on-primary font-label text-label-sm'
                          : 'mod-tab px-3 py-1.5 rounded text-on-surface-muted font-label text-label-sm'
                      }
                    >
                      Flagged Listings ({listingReports.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={modTab === 'chats'}
                      onClick={() => setModTab('chats')}
                      className={
                        modTab === 'chats'
                          ? 'mod-tab px-3 py-1.5 rounded bg-primary text-on-primary font-label text-label-sm'
                          : 'mod-tab px-3 py-1.5 rounded text-on-surface-muted font-label text-label-sm'
                      }
                    >
                      Flagged Chats ({chatReports.length})
                    </button>
                  </div>
                </div>

                {modTab === 'listings' ? (
                  <div className="divide-y divide-outline-variant">
                    {listingReports.length === 0 ? (
                      <p className="py-4 font-body text-body-sm text-on-surface-muted">No flagged listings.</p>
                    ) : (
                      listingReports.map((r) => (
                        <div key={r.id} className="py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-mono-sm text-on-surface-muted">{r.reportCode}</span>
                              <span
                                className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                                  r.status === 'resolved'
                                    ? 'bg-found-container text-on-found-container'
                                    : r.status === 'archived'
                                    ? 'bg-surface-muted text-on-surface-muted'
                                    : 'bg-pending-container text-on-pending-container'
                                }`}
                              >
                                {r.status === 'open' ? r.reason : r.status === 'resolved' ? 'Resolved' : 'Archived'}
                              </span>
                            </div>
                            <p className="font-title text-title-md text-on-surface">
                              {r.itemTitle || r.ticketId} · Reported by {r.reporterHandle}
                            </p>
                            <p className="font-body text-body-sm text-on-surface-muted">Note: {r.notes}</p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={busyAction !== null || r.status === 'resolved'}
                              onClick={() => void handleReportAction(r.id, 'keep_listing')}
                              className="px-4 py-2 rounded bg-primary text-on-primary font-label text-label-md hover:bg-primary-hover disabled:opacity-50"
                            >
                              Keep Listing
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null || r.status === 'archived'}
                              onClick={() => void handleReportAction(r.id, 'archive_listing')}
                              className="px-4 py-2 rounded border border-outline-variant text-lost font-label text-label-md hover:bg-surface-muted disabled:opacity-50"
                            >
                              {r.status === 'archived' ? 'Archived' : 'Archive'}
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {chatReports.length === 0 ? (
                      <p className="py-4 font-body text-body-sm text-on-surface-muted">No flagged chats.</p>
                    ) : (
                      chatReports.map((r) => (
                        <div key={r.id} className="rounded-lg border border-outline-variant bg-surface-muted/50 p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-mono-sm text-on-surface-muted">{r.reportCode}</span>
                              <span className="px-2.5 py-0.5 rounded-full bg-lost-container text-on-lost-container font-label text-label-sm">
                                {r.reason}
                              </span>
                            </div>
                            <span className="font-body text-body-sm text-on-surface-muted">
                              Thread: {r.ticketId || 'Chat'} · Reported by {r.reporterHandle}
                            </span>
                          </div>
                          {r.transcript.length > 0 && (
                            <div className="bg-surface rounded-lg border border-outline-variant p-3.5 space-y-2 font-body text-body-sm">
                              {r.transcript.map((line, idx) => (
                                <p key={idx}>
                                  <strong className="text-primary">{line.senderHandle}:</strong> &ldquo;{line.body}&rdquo;
                                </p>
                              ))}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={busyAction !== null || r.status === 'dismissed'}
                              onClick={() => void handleReportAction(r.id, 'dismiss_chat')}
                              className="px-3.5 py-1.5 rounded border border-outline-variant bg-surface text-on-surface font-label text-label-sm disabled:opacity-60"
                            >
                              {r.status === 'dismissed' ? 'Dismissed' : 'Dismiss Report'}
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null || r.status === 'resolved' || !r.reportedUserId}
                              onClick={() => void handleReportAction(r.id, 'suspend_user', r.reportedUserId)}
                              className="px-3.5 py-1.5 rounded bg-lost text-on-lost font-label text-label-sm disabled:opacity-60"
                            >
                              {r.status === 'resolved'
                                ? 'Account Suspended ✓'
                                : !r.reportedUserId
                                  ? 'No Target User Identified'
                                  : 'Suspend Reported Account'}
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </section>

              {/* Campus Recovery Analytics */}
              <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="bg-surface rounded-xl border border-outline-variant p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-headline text-headline-sm text-on-surface">Most lost item categories</h2>
                    <span className="font-label text-label-sm text-on-surface-muted">
                      {analytics.recoveryRatePct}% Recovery Rate
                    </span>
                  </div>
                  <div className="space-y-3">
                    {analytics.categoryBreakdown.slice(0, 4).map((cat, idx) => (
                      <div key={cat.category} className="space-y-1">
                        <div className="flex justify-between font-body text-body-sm">
                          <span>{cat.category}</span>
                          <span className="font-mono text-primary tabular-nums">{cat.percentage}%</span>
                        </div>
                        <div className="h-2 rounded-full bg-surface-muted overflow-hidden">
                          <div
                            className={`h-full ${barColors[idx % barColors.length]} rounded-full`}
                            style={{ width: `${cat.percentage}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-surface rounded-xl border border-outline-variant p-6 space-y-4">
                  <div className="space-y-0.5">
                    <h2 className="font-headline text-headline-sm text-on-surface">PLM building hotspots</h2>
                    <span className="font-label text-label-sm text-on-surface-muted block">
                      16 PLM Campus Locations (GV · GK · GL · GB · GA · GEE · GCA · UAC &amp; more)
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {analytics.buildingHotspots.map((spot) => (
                      <div key={spot.label} className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-surface-muted/70">
                        <span className="font-label text-label-md text-on-surface truncate" title={spot.label}>
                          {spot.label}
                        </span>
                        <span className="font-mono text-mono-sm text-primary tabular-nums shrink-0">{spot.count}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-surface rounded-xl border border-outline-variant p-6 space-y-4 md:col-span-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h2 className="font-headline text-headline-sm text-on-surface">
                        Active users &amp; recoveries by college
                      </h2>
                      <p className="font-body text-body-sm text-on-surface-muted">
                        Verified members and completed item returns across all 14 PLM colleges.
                      </p>
                    </div>
                    <span className="font-mono text-mono-sm text-primary self-start sm:self-center">
                      14 Colleges · {analytics.verifiedUsersCount.toLocaleString()} Active
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-7 gap-2.5">
                    {analytics.collegeStats.map((col) => (
                      <div
                        key={col.code}
                        className="p-3 rounded-lg bg-surface-muted/70 border border-outline-variant space-y-1"
                      >
                        <span className="font-mono text-label-md font-semibold text-primary block">{col.code}</span>
                        <p className="font-body text-body-sm text-on-surface tabular-nums">
                          {col.userCount} user{col.userCount === 1 ? '' : 's'}
                        </p>
                        <p className="font-mono text-mono-sm text-found tabular-nums">{col.recoveredCount} recovered</p>
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              {/* Campus Lost & Found Drop-off Logs */}
              <section id="items-mgmt" className="bg-surface rounded-xl border border-outline-variant overflow-hidden">
                <div className="p-6 border-b border-outline-variant flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="font-headline text-headline-sm text-on-surface">
                      Campus Lost &amp; Found drop-off logs
                    </h2>
                    <p className="font-body text-body-sm text-on-surface-muted">
                      Track items surrendered to the Campus Lost &amp; Found Desk and moderate active listings.
                    </p>
                  </div>
                  <input
                    type="search"
                    value={itemFilter}
                    onChange={(e) => setItemFilter(e.target.value)}
                    placeholder="Filter items..."
                    className="px-3.5 py-2 rounded bg-surface-muted border border-outline-variant text-body-md text-on-surface"
                  />
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-surface-muted border-b border-outline-variant">
                      <tr>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted">Item &amp; ID</th>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted">Reporter</th>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted">Custody / Location</th>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted">Status</th>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant">
                      {filteredDropOffLogs.map((it) => (
                        <tr key={it.id}>
                          <td className="px-5 py-3.5">
                            <span className="font-title text-title-md block">{it.title}</span>
                            <span className="font-mono text-mono-sm text-on-surface-muted">{it.ticketId}</span>
                          </td>
                          <td className="px-5 py-3.5 font-body text-body-md text-on-surface-muted">
                            {it.reporterNickname} ({it.reporterCollege})
                          </td>
                          <td className="px-5 py-3.5 font-body text-body-md text-on-surface-muted">
                            {it.custody === 'surrendered'
                              ? `Surrendered · ${it.deskLocation || 'Lost & Found Desk'}`
                              : getBuildingByCodeOrName(it.building).selectLabel}
                          </td>
                          <td className="px-5 py-3.5">
                            <span
                              className={`px-2.5 py-1 rounded-full font-label text-label-sm ${
                                it.status === 'archived'
                                  ? 'bg-surface-muted text-on-surface-muted'
                                  : it.status === 'returned' || it.status === 'closed'
                                  ? 'bg-returned-container text-on-returned-container'
                                  : it.type === 'lost'
                                  ? 'bg-lost-container text-on-lost-container'
                                  : 'bg-found-container text-on-found-container'
                              }`}
                            >
                              {it.status === 'unclaimed'
                                ? 'Unclaimed'
                                : it.status === 'missing'
                                ? 'Lost'
                                : it.status.replaceAll('_', ' ')}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => navigate(`/items/${it.ticketId}`)}
                              className="font-label text-label-md text-primary hover:underline"
                            >
                              View
                            </button>
                            {it.status !== 'returned' && (
                              <button
                                type="button"
                                disabled={busyAction === `item-${it.id}`}
                                onClick={() => void handleItemArchiveToggle(it)}
                                className={`ml-4 font-label text-label-md hover:underline disabled:opacity-50 ${
                                  it.status === 'archived' ? 'text-found' : 'text-lost'
                                }`}
                              >
                                {it.status === 'archived' ? 'Restore' : 'Archive'}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* User Accounts, Email Verification & Ban Controls */}
              <section id="users-mgmt" className="bg-surface rounded-xl border border-outline-variant overflow-hidden">
                <div className="p-6 border-b border-outline-variant flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="font-headline text-headline-sm text-on-surface">
                      User accounts &amp; email verification
                    </h2>
                    <p className="font-body text-body-sm text-on-surface-muted">
                      {analytics.verifiedUsersCount.toLocaleString()} verified accounts · Only platform
                      moderators can view student emails or suspend accounts. No student numbers are stored.
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-surface-muted border-b border-outline-variant">
                      <tr>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted">Public Nickname</th>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted">
                          Email (Admin Only)
                        </th>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted">Verification</th>
                        <th className="px-5 py-3 font-label text-label-md text-on-surface-muted text-right">
                          Moderation
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant">
                      {users.map((u) => (
                        <tr key={u.id}>
                          <td className="px-5 py-3.5 font-title text-title-md text-on-surface">
                            {u.nickname}{' '}
                            <span className="font-mono text-mono-sm text-on-surface-muted">({u.college})</span>
                          </td>
                          <td className="px-5 py-3.5 font-mono text-mono-sm text-on-surface-muted">{u.email}</td>
                          <td className="px-5 py-3.5">
                            {u.isSuspended ? (
                              <span className="px-2.5 py-1 rounded-full bg-lost-container text-on-lost-container font-label text-label-sm">
                                Suspended
                              </span>
                            ) : u.isVerified ? (
                              <span className="px-2.5 py-1 rounded-full bg-found-container text-on-found-container font-label text-label-sm">
                                {u.role === 'moderator' ? 'Moderator' : 'Verified'}
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-full bg-pending-container text-on-pending-container font-label text-label-sm">
                                Pending OTP
                              </span>
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-right whitespace-nowrap">
                            {u.id === user?.id ? (
                              <span className="font-label text-label-sm text-on-surface-muted">You</span>
                            ) : (
                              <>
                                {(u.role === 'moderator' || (u.isVerified && !u.isSuspended)) && (
                                  <button
                                    type="button"
                                    disabled={busyAction === `role-${u.id}`}
                                    onClick={() => void handleRoleChange(u)}
                                    className="font-label text-label-md text-primary hover:underline disabled:opacity-50"
                                  >
                                    {u.role === 'moderator' ? 'Remove moderator' : 'Make moderator'}
                                  </button>
                                )}
                                {u.role !== 'moderator' && (
                                  <button
                                    type="button"
                                    disabled={busyAction === `user-${u.id}`}
                                    onClick={() => void handleToggleSuspend(u.id)}
                                    className={`ml-4 font-label text-label-md hover:underline disabled:opacity-50 ${
                                      u.isSuspended ? 'text-found' : 'text-lost'
                                    }`}
                                  >
                                    {u.isSuspended ? 'Reactivate' : 'Suspend'}
                                  </button>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <AdminFeedbackPanel onNewCountChange={setNewFeedbackCount} />
            </>
          )}
        </main>
      </div>
    </div>
  );
}
