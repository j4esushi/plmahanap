import React, { useCallback, useEffect, useState } from 'react';
import { Mail, Trash2 } from 'lucide-react';
import { apiFetch, formatDateTime } from '../api/client.ts';

export interface AdminFeedbackDTO {
  id: string;
  kind: 'bug' | 'suggestion' | 'feature' | 'general' | string;
  subject: string;
  message: string;
  name: string | null;
  email: string | null;
  userNickname: string | null;
  userEmail: string | null;
  pagePath: string | null;
  /** Moderator-only URL of the screenshot attached to a bug report. */
  photoUrl: string | null;
  status: 'new' | 'reviewed' | 'resolved' | string;
  createdAt: string;
}

type StatusFilter = 'new' | 'reviewed' | 'resolved' | 'all';

const KIND_META: Record<string, { label: string; className: string }> = {
  bug: { label: 'Bug Report', className: 'bg-lost-container text-on-lost-container' },
  suggestion: { label: 'Suggestion', className: 'bg-review-container text-on-review-container' },
  feature: { label: 'Feature Request', className: 'bg-accent-container text-on-accent-container' },
  general: { label: 'General Feedback', className: 'bg-surface-muted text-on-surface-muted' },
};

const STATUS_META: Record<string, { label: string; className: string }> = {
  new: { label: 'New', className: 'bg-pending-container text-on-pending-container' },
  reviewed: { label: 'Reviewed', className: 'bg-review-container text-on-review-container' },
  resolved: { label: 'Resolved', className: 'bg-found-container text-on-found-container' },
};

/** Moderator Console section listing homepage feedback, with status and delete actions. */
export function AdminFeedbackPanel({ onNewCountChange }: { onNewCountChange?: (count: number) => void }) {
  const [filter, setFilter] = useState<StatusFilter>('new');
  const [entries, setEntries] = useState<AdminFeedbackDTO[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({ new: 0, reviewed: 0, resolved: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ feedback: AdminFeedbackDTO[]; counts: Record<string, number> }>(
        `/api/admin/feedback${filter === 'all' ? '' : `?status=${filter}`}`
      );
      setEntries(res.feedback);
      setCounts(res.counts);
      onNewCountChange?.(res.counts.new ?? 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load feedback.');
    } finally {
      setLoading(false);
    }
  }, [filter, onNewCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const setStatus = async (entry: AdminFeedbackDTO, status: 'new' | 'reviewed' | 'resolved') => {
    setBusy(entry.id);
    setError(null);
    try {
      await apiFetch(`/api/admin/feedback/${entry.id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update feedback.');
    } finally {
      setBusy(null);
    }
  };

  const remove = async (entry: AdminFeedbackDTO) => {
    if (!window.confirm(`Delete the feedback "${entry.subject}"? This cannot be undone.`)) return;
    setBusy(entry.id);
    setError(null);
    try {
      await apiFetch(`/api/admin/feedback/${entry.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete feedback.');
    } finally {
      setBusy(null);
    }
  };

  const total = (counts.new ?? 0) + (counts.reviewed ?? 0) + (counts.resolved ?? 0);
  const filters: Array<{ id: StatusFilter; label: string }> = [
    { id: 'new', label: `New (${counts.new ?? 0})` },
    { id: 'reviewed', label: `Reviewed (${counts.reviewed ?? 0})` },
    { id: 'resolved', label: `Resolved bugs (${counts.resolved ?? 0})` },
    { id: 'all', label: `All (${total})` },
  ];

  return (
    <section id="feedback-mgmt" className="bg-surface rounded-xl border border-outline-variant overflow-hidden">
      <div className="p-6 border-b border-outline-variant flex flex-col gap-3">
        <div>
          <h2 className="font-headline text-headline-sm text-on-surface">Feedback &amp; bug reports</h2>
          <p className="font-body text-body-sm text-on-surface-muted">
            Sent from the homepage form. Each new submission is also emailed to the site admin. Entries are deleted
            automatically after one year.
          </p>
        </div>
        <div role="tablist" aria-label="Feedback status" className="flex flex-wrap gap-2">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 rounded-full font-label text-label-sm ${
                filter === f.id
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface border border-outline-variant text-on-surface-muted hover:text-on-surface'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="mx-6 mt-4 px-4 py-3 rounded-lg bg-lost-container text-on-lost-container font-body text-body-sm">
          {error}
        </div>
      )}

      {loading ? (
        <p className="p-6 font-body text-body-md text-on-surface-muted">Loading feedback…</p>
      ) : entries.length === 0 ? (
        <p className="p-6 font-body text-body-md text-on-surface-muted">
          {filter === 'new' ? 'No new feedback. You are all caught up.' : 'No feedback here yet.'}
        </p>
      ) : (
        <ul className="divide-y divide-outline-variant">
          {entries.map((f) => {
            const kind = KIND_META[f.kind] ?? KIND_META.general;
            const status = STATUS_META[f.status] ?? STATUS_META.new;
            const replyTo = f.email || f.userEmail;
            const isLong = f.message.length > 320;
            const isOpen = expanded.has(f.id);
            return (
              <li key={f.id} className="p-5 sm:p-6 flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`px-2.5 py-1 rounded-full font-label text-label-sm ${kind.className}`}>
                    {kind.label}
                  </span>
                  <span className={`px-2.5 py-1 rounded-full font-label text-label-sm ${status.className}`}>
                    {status.label}
                  </span>
                  <span className="font-body text-body-sm text-on-surface-muted">{formatDateTime(f.createdAt)}</span>
                </div>
                <h3 className="font-title text-title-md text-on-surface break-words">{f.subject}</h3>
                <p className="font-body text-body-md text-on-surface whitespace-pre-line break-words">
                  {isLong && !isOpen ? `${f.message.slice(0, 320)}…` : f.message}
                </p>
                {isLong && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpanded((prev) => {
                        const next = new Set(prev);
                        if (next.has(f.id)) next.delete(f.id);
                        else next.add(f.id);
                        return next;
                      })
                    }
                    className="self-start font-label text-label-sm text-primary hover:underline"
                  >
                    {isOpen ? 'Show less' : 'Show full message'}
                  </button>
                )}
                {f.photoUrl && (
                  <a
                    href={f.photoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="self-start block rounded-lg border border-outline-variant overflow-hidden hover:opacity-90"
                    aria-label={`Open the photo attached to "${f.subject}" in a new tab`}
                  >
                    <img
                      src={f.photoUrl}
                      alt={`Screenshot attached to the bug report "${f.subject}"`}
                      loading="lazy"
                      className="block max-h-48 max-w-full sm:max-w-sm object-contain bg-surface-muted"
                    />
                  </a>
                )}
                <p className="font-body text-body-sm text-on-surface-muted break-words">
                  From {f.name || (f.userNickname ? `@${f.userNickname}` : 'an anonymous visitor')}
                  {f.userNickname && f.name ? ` (signed in as @${f.userNickname})` : ''}
                  {replyTo ? ` · ${replyTo}` : ' · no email left'}
                  {f.pagePath ? ` · sent from ${f.pagePath}` : ''}
                </p>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {replyTo && (
                    <a
                      href={`mailto:${encodeURIComponent(replyTo)}?subject=${encodeURIComponent(`Re: ${f.subject}`)}`}
                      className="inline-flex items-center gap-1.5 font-label text-label-md text-primary hover:underline"
                    >
                      <Mail className="w-4 h-4" aria-hidden="true" />
                      Reply
                    </a>
                  )}
                  {f.status !== 'reviewed' && f.status !== 'resolved' && (
                    <button
                      type="button"
                      disabled={busy === f.id}
                      onClick={() => void setStatus(f, 'reviewed')}
                      className="font-label text-label-md text-primary hover:underline disabled:opacity-50"
                    >
                      Mark reviewed
                    </button>
                  )}
                  {/* Only bug reports have a resolution; other feedback is just reviewed. */}
                  {f.kind === 'bug' && f.status !== 'resolved' && (
                    <button
                      type="button"
                      disabled={busy === f.id}
                      onClick={() => void setStatus(f, 'resolved')}
                      className="font-label text-label-md text-found hover:underline disabled:opacity-50"
                    >
                      Mark resolved
                    </button>
                  )}
                  {f.status !== 'new' && (
                    <button
                      type="button"
                      disabled={busy === f.id}
                      onClick={() => void setStatus(f, 'new')}
                      className="font-label text-label-md text-on-surface-muted hover:underline disabled:opacity-50"
                    >
                      Reopen
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy === f.id}
                    onClick={() => void remove(f)}
                    className="inline-flex items-center gap-1.5 font-label text-label-md text-lost hover:underline disabled:opacity-50"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
