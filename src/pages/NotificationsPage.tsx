import React, { useCallback, useEffect, useState } from 'react';
import { CheckCheck, CheckCircle2, PackageCheck, ShieldAlert, ShieldCheck, Sparkles, MessageSquare } from 'lucide-react';
import { apiFetch, formatRelativeTime } from '../api/client.ts';
import { PortalNavbar } from '../components/PortalNavbar.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';

interface NotificationDTO {
  id: string;
  kind: string;
  title: string;
  body: string;
  linkPath: string;
  isRead: boolean;
  createdAt: string;
}

export function NotificationsPage() {
  const { navigate } = useRouter();
  const { refreshMe } = useAuth();
  const [notifications, setNotifications] = useState<NotificationDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [markingAll, setMarkingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ notifications: NotificationDTO[] }>('/api/notifications');
      setNotifications(res.notifications || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const handleMarkAllRead = async () => {
    setMarkingAll(true);
    setError(null);
    try {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      await refreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to mark notifications as read.');
    } finally {
      setMarkingAll(false);
    }
  };

  const handleOpenNotif = async (notif: NotificationDTO) => {
    setError(null);
    if (!notif.isRead) {
      try {
        await apiFetch(`/api/notifications/${notif.id}/read`, { method: 'POST' });
        setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, isRead: true } : n)));
        await refreshMe();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not update notification status.');
      }
    }
    if (notif.linkPath) {
      navigate(notif.linkPath);
    }
  };

  const renderIcon = (kind: string) => {
    if (kind === 'claim_approved') {
      return (
        <span className="w-10 h-10 rounded-full bg-found-container text-on-found-container flex items-center justify-center shrink-0">
          <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
        </span>
      );
    }
    if (kind === 'verification_pending') {
      return (
        <span className="w-10 h-10 rounded-full bg-review-container text-on-review-container flex items-center justify-center shrink-0">
          <ShieldCheck className="w-5 h-5" aria-hidden="true" />
        </span>
      );
    }
    if (kind === 'smart_match') {
      return (
        <span className="w-10 h-10 rounded-full bg-accent-container text-on-accent-container flex items-center justify-center shrink-0">
          <Sparkles className="w-5 h-5" aria-hidden="true" />
        </span>
      );
    }
    if (kind === 'message') {
      return (
        <span className="w-10 h-10 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
          <MessageSquare className="w-5 h-5" aria-hidden="true" />
        </span>
      );
    }
    if (kind === 'moderation') {
      return (
        <span className="w-10 h-10 rounded-full bg-lost-container text-on-lost-container flex items-center justify-center shrink-0">
          <ShieldAlert className="w-5 h-5" aria-hidden="true" />
        </span>
      );
    }
    return (
      <span className="w-10 h-10 rounded-full bg-surface-muted text-on-surface-muted flex items-center justify-center shrink-0">
        <PackageCheck className="w-5 h-5" aria-hidden="true" />
      </span>
    );
  };

  return (
    <div className="min-h-screen flex flex-col bg-background text-on-surface font-body antialiased">
      <PortalNavbar />

      <div className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 font-body text-body-sm text-on-surface-muted">
              <span>Browse</span>
              <span>/</span>
              <span className="text-on-surface font-medium">Notifications</span>
            </nav>
            <h1 className="font-headline text-headline-sm text-on-surface mt-0.5">Notifications</h1>
          </div>
          <button
            type="button"
            disabled={markingAll}
            onClick={() => void handleMarkAllRead()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-outline-variant bg-surface text-primary hover:bg-surface-muted font-label text-label-md self-start sm:self-center disabled:opacity-60"
          >
            <CheckCheck className="w-4 h-4" aria-hidden="true" />
            <span>Mark All as Read</span>
          </button>
        </header>

        <main className="flex-1 space-y-4">
          {error && (
            <div className="rounded-xl border border-lost/30 bg-lost-container px-4 py-3 flex items-center justify-between gap-3">
              <p className="font-body text-body-sm text-on-lost-container">{error}</p>
              <button
                type="button"
                onClick={() => void loadNotifications()}
                className="font-label text-label-sm text-primary hover:underline shrink-0"
              >
                Retry
              </button>
            </div>
          )}
          <div className="bg-surface rounded-xl border border-outline-variant divide-y divide-outline-variant overflow-hidden">
            {loading ? (
              <div className="p-8 text-center font-body text-body-md text-on-surface-muted">Loading notifications...</div>
            ) : notifications.length === 0 ? (
              <div className="p-8 text-center font-body text-body-md text-on-surface-muted">
                You are all caught up. Alerts for claims, matches, and messages will appear here.
              </div>
            ) : (
              notifications.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => void handleOpenNotif(n)}
                  className={`notif-item w-full text-left p-5 flex items-center justify-between gap-4 hover:bg-surface-muted/40 transition-colors ${
                    !n.isRead ? 'bg-primary-container/35' : ''
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    {renderIcon(n.kind)}
                    <div>
                      <p className="font-title text-title-md text-on-surface">{n.title}</p>
                      <p className="font-body text-body-md text-on-surface-muted">{n.body}</p>
                      <span className="font-body text-body-sm text-on-surface-muted block mt-1">
                        {formatRelativeTime(n.createdAt)}
                      </span>
                    </div>
                  </div>
                  {!n.isRead && (
                    <span className="unread-dot w-2.5 h-2.5 rounded-full bg-accent shrink-0" aria-label="Unread" />
                  )}
                </button>
              ))
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
