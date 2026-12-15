import React, { useEffect, useRef, useState } from 'react';
import { MessageSquareWarning, X } from 'lucide-react';
import { apiFetch, formatDateTime } from '../api/client.ts';

export interface FlaggedChatSummary {
  id: string;
  reportCode: string;
  reason: string;
  notes: string;
  status: string;
  ticketId: string | null;
  itemTitle: string | null;
  threadId: string | null;
  reporterHandle: string;
  reportedUserId: string | null;
  reportedUserHandle: string | null;
  messageCount: number;
  createdAt: string;
}

interface ConversationMessage {
  id: string;
  senderHandle: string;
  isReporter: boolean;
  body: string;
  createdAt: string;
}

interface Props {
  report: FlaggedChatSummary;
  busy: boolean;
  onClose: () => void;
  onDismiss: () => void;
  onSuspend: () => void;
}

/** Full review of one flagged chat: report details, the whole conversation and the moderator actions. */
export function FlaggedChatDetailsModal({ report, busy, onClose, onDismiss, onSuspend }: Props) {
  const [messages, setMessages] = useState<ConversationMessage[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    setMessages(null);
    setError(null);
    apiFetch<{ messages: ConversationMessage[]; truncated: boolean }>(`/api/admin/reports/${report.id}/conversation`)
      .then((res) => {
        if (cancelled) return;
        setMessages(res.messages);
        setTruncated(res.truncated);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load the conversation.');
      });
    return () => {
      cancelled = true;
    };
  }, [report.id]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const isOpen = report.status === 'open';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="flagged-chat-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-surface rounded-xl border border-outline-variant max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        <header className="px-5 sm:px-6 py-4 border-b border-outline-variant flex items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <span className="w-10 h-10 rounded-md bg-brand text-on-brand flex items-center justify-center shrink-0">
              <MessageSquareWarning className="w-5 h-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="flagged-chat-title" className="font-headline text-headline-sm text-on-surface">
                  Flagged chat
                </h2>
                <span className="font-mono text-mono-sm text-on-surface-muted">{report.reportCode}</span>
              </div>
              <span className="inline-block mt-1 px-2.5 py-0.5 rounded-full bg-lost-container text-on-lost-container font-label text-label-sm break-words">
                {report.reason}
              </span>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close details"
            className="w-9 h-9 rounded-full hover:bg-surface-muted flex items-center justify-center text-on-surface-muted shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 font-body text-body-sm">
            <div className="min-w-0">
              <dt className="text-on-surface-muted">Reported user</dt>
              <dd className="text-on-surface break-words">{report.reportedUserHandle ?? 'Not identified'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-on-surface-muted">Reported by</dt>
              <dd className="text-on-surface break-words">{report.reporterHandle}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-on-surface-muted">Thread ID</dt>
              <dd className="font-mono text-mono-sm text-on-surface break-all">{report.threadId ?? '—'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-on-surface-muted">Item</dt>
              <dd className="text-on-surface break-words">
                {report.ticketId ? `${report.ticketId}${report.itemTitle ? ` · ${report.itemTitle}` : ''}` : '—'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-on-surface-muted">Flagged on</dt>
              <dd className="text-on-surface">{formatDateTime(report.createdAt)}</dd>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-on-surface-muted">Reporter&apos;s note</dt>
              <dd className="text-on-surface whitespace-pre-line break-words">{report.notes}</dd>
            </div>
          </dl>

          <section aria-labelledby="flagged-chat-conversation" className="space-y-2">
            <h3 id="flagged-chat-conversation" className="font-title text-title-md text-on-surface">
              Conversation ({report.messageCount} {report.messageCount === 1 ? 'message' : 'messages'})
            </h3>
            {error ? (
              <p role="alert" className="font-body text-body-sm text-danger">
                {error}
              </p>
            ) : messages === null ? (
              <p className="font-body text-body-sm text-on-surface-muted">Loading conversation…</p>
            ) : messages.length === 0 ? (
              <p className="font-body text-body-sm text-on-surface-muted">This conversation has no messages.</p>
            ) : (
              <ol className="rounded-lg border border-outline-variant bg-surface-muted/50 p-3 space-y-2.5">
                {messages.map((m) => (
                  <li key={m.id} className="font-body text-body-sm">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <strong className={m.isReporter ? 'text-on-surface-muted' : 'text-primary'}>
                        {m.senderHandle}
                        {m.isReporter ? ' (reporter)' : ''}
                      </strong>
                      <span className="text-label-sm text-on-surface-muted">{formatDateTime(m.createdAt)}</span>
                    </div>
                    <p className="text-on-surface whitespace-pre-line break-words">{m.body}</p>
                  </li>
                ))}
              </ol>
            )}
            {truncated && (
              <p className="font-body text-body-sm text-on-surface-muted">Showing the first 500 messages.</p>
            )}
          </section>
        </div>

        <footer className="px-5 sm:px-6 py-3 border-t border-outline-variant flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy || !isOpen}
            onClick={onDismiss}
            className="px-3.5 py-2 rounded border border-outline-variant bg-surface text-on-surface font-label text-label-md disabled:opacity-60"
          >
            {report.status === 'dismissed' ? 'Dismissed' : 'Dismiss Report'}
          </button>
          <button
            type="button"
            disabled={busy || !isOpen || !report.reportedUserId}
            onClick={onSuspend}
            className="px-3.5 py-2 rounded bg-lost text-on-lost font-label text-label-md disabled:opacity-60"
          >
            {report.status === 'resolved'
              ? 'Account Suspended ✓'
              : !report.reportedUserId
                ? 'No Target User Identified'
                : 'Suspend Reported Account'}
          </button>
        </footer>
      </div>
    </div>
  );
}
