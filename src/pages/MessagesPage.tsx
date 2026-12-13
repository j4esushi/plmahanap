import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Flag, Lock, PackageCheck, Search, Send, X } from 'lucide-react';
import { apiFetch, formatRelativeTime } from '../api/client.ts';
import { PortalNavbar } from '../components/PortalNavbar.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { ITEM_PLACEHOLDER_IMAGE_URL, SAFE_MEETUP_CHIPS } from '../shared/domain.ts';
import { getClaimStatusLabel } from '../shared/claimStatus.ts';
import { getInitials } from '../shared/masking.ts';

interface ThreadDTO {
  id: string;
  itemId: string;
  ticketId: string;
  itemTitle: string;
  itemCategoryLabel?: string;
  itemType: string;
  itemLocation: string;
  itemPhotoUrl: string | null;
  itemStatus: string;
  isOwner: boolean;
  isFinder: boolean;
  canApproveClaim: boolean;
  canVerifyClaim?: boolean;
  finderVerifiedAt?: string | null;
  claimId: string | null;
  claimCode: string | null;
  claimKind: 'ownership_claim' | 'found_match';
  claimStatus: string;
  securityAnswer: string | null;
  proofPhotoUrl: string | null;
  claimCustody: string | null;
  handoverPin: string | null;
  peerNickname: string;
  peerCollege: string;
  peerRoleLabel: string;
  isFlagged: boolean;
  lastMessage: string;
  lastMessageAt: string;
  unreadCount: number;
}

interface MessageDTO {
  id: string;
  senderUserId: string;
  senderNickname: string;
  isMine: boolean;
  body: string;
  createdAt: string;
}

export function MessagesPage() {
  const { refreshMe } = useAuth();
  const { navigate, getParam } = useRouter();
  const requestedThreadId = getParam('thread')?.trim() || null;

  const [threads, setThreads] = useState<ThreadDTO[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(requestedThreadId);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [composer, setComposer] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [sending, setSending] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [flagModalOpen, setFlagModalOpen] = useState(false);
  const [flagReason, setFlagReason] = useState("Extortion / Finder's Fee Demand");
  const [flagNotes, setFlagNotes] = useState('');
  const [flagging, setFlagging] = useState(false);

  const msgEndRef = useRef<HTMLDivElement | null>(null);

  const loadThreads = useCallback(async () => {
    try {
      const res = await apiFetch<{ threads: ThreadDTO[] }>('/api/threads');
      const list = res.threads || [];
      setThreads(list);
      setSelectedId((prev) => {
        if (prev && list.some((t) => t.id === prev)) return prev;
        if (requestedThreadId && list.some((t) => t.id === requestedThreadId)) return requestedThreadId;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load conversations.');
    } finally {
      setLoadingThreads(false);
    }
  }, [requestedThreadId]);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const loadMessages = useCallback(
    async (threadId: string) => {
      setLoadingMsgs(true);
      try {
        const res = await apiFetch<{ messages: MessageDTO[] }>(`/api/threads/${threadId}/messages`);
        setMessages(res.messages || []);
        setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, unreadCount: 0 } : t)));
        await refreshMe();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load chat messages.');
      } finally {
        setLoadingMsgs(false);
      }
    },
    [refreshMe]
  );

  useEffect(() => {
    setPinInput('');
    setError(null);
    setStatusNotice(null);
    if (selectedId) {
      void loadMessages(selectedId);
    } else {
      setMessages([]);
    }
  }, [selectedId, loadMessages]);

  useEffect(() => {
    msgEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const activeThread = threads.find((t) => t.id === selectedId) ?? null;

  const filteredThreads = threads.filter((t) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      t.peerNickname.toLowerCase().includes(q) ||
      t.itemTitle.toLowerCase().includes(q) ||
      t.ticketId.toLowerCase().includes(q) ||
      t.lastMessage.toLowerCase().includes(q)
    );
  });

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeThread || !composer.trim()) return;
    setSending(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: MessageDTO }>(
        `/api/threads/${activeThread.id}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({ body: composer.trim() }),
        }
      );
      setMessages((prev) => [...prev, res.message]);
      setThreads((prev) =>
        prev.map((t) =>
          t.id === activeThread.id
            ? { ...t, lastMessage: res.message.body, lastMessageAt: res.message.createdAt }
            : t
        )
      );
      setComposer('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleDecision = async (decision: 'approve' | 'verify' | 'decline' | 'revoke' | 'not_my_item') => {
    if (!activeThread?.claimId) return;
    setActionBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      await apiFetch(`/api/claims/${activeThread.claimId}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setPinInput('');
      await loadThreads();
      await refreshMe();
      setStatusNotice(
        decision === 'approve'
          ? 'Approved! The item is now Awaiting Item Turnover. It is marked Returned only after the Handover PIN is confirmed at meetup.'
          : decision === 'verify'
          ? 'Answer marked as verified. A PLMahanap moderator will give final approval.'
          : decision === 'revoke'
          ? 'Approval revoked, Handover PIN invalidated, and listing reopened.'
          : decision === 'not_my_item'
          ? 'Match marked as Not My Item.'
          : 'Claim rejected.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update verification status.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCompleteReturn = async (requireEnteredPin = false) => {
    if (!activeThread?.claimId) return;
    const cleanPin = pinInput.trim();
    if (requireEnteredPin && !/^\d{4}$/.test(cleanPin)) {
      setError('Invalid 4-digit Handover PIN. Please ask the owner for the correct code.');
      return;
    }
    setActionBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      await apiFetch(`/api/claims/${activeThread.claimId}/complete-return`, {
        method: 'POST',
        body: JSON.stringify({ handoverPin: requireEnteredPin ? cleanPin : undefined }),
      });
      setPinInput('');
      await loadThreads();
      await refreshMe();
      setStatusNotice('Item marked as Returned! Custody log updated and photos scheduled to purge in 7 days.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not mark item returned.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSubmitFlag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeThread) return;
    setFlagging(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; reportCode: string }>(
        `/api/threads/${activeThread.id}/flag`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: flagReason, notes: flagNotes.trim() }),
        }
      );
      setFlagModalOpen(false);
      setFlagNotes('');
      await loadThreads();
      setStatusNotice(`Chat flagged (${res.reportCode}) and sent to PLMahanap moderators for review.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not flag conversation.');
    } finally {
      setFlagging(false);
    }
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
              <span className="text-on-surface font-medium">Messages</span>
            </nav>
            <h1 className="font-headline text-headline-sm text-on-surface mt-0.5">Verification &amp; Meetup Chat</h1>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface border border-outline-variant font-label text-label-sm text-on-surface-muted self-start sm:self-center">
            <Lock className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            Owner ↔ Finder Direct Chat
          </span>
        </header>

        {error && (
          <div className="px-4 py-3 rounded-lg bg-lost-container text-on-lost-container font-body text-body-sm">
            {error}
          </div>
        )}
        {statusNotice && (
          <div className="px-4 py-3 rounded-lg bg-found-container text-on-found-container font-body text-body-sm">
            {statusNotice}
          </div>
        )}

        <main className="flex-1">
          <div className="bg-surface rounded-xl border border-outline-variant overflow-hidden grid grid-cols-1 md:grid-cols-12 min-h-[680px]">
            {/* Left: Conversation List */}
            <div className="md:col-span-4 border-b md:border-b-0 md:border-r border-outline-variant flex flex-col">
              <div className="p-4 border-b border-outline-variant">
                <div className="relative flex items-center">
                  <Search className="w-4 h-4 text-on-surface-muted absolute left-3 pointer-events-none" aria-hidden="true" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search conversations..."
                    className="w-full pl-9 pr-3 py-2 rounded bg-surface-muted border-0 text-body-md text-on-surface placeholder:text-on-surface-muted focus:ring-2 focus:ring-primary"
                  />
                </div>
              </div>

              <div className="divide-y divide-outline-variant flex-1 overflow-y-auto">
                {loadingThreads ? (
                  <div className="p-6 text-center font-body text-body-sm text-on-surface-muted">
                    Loading conversations...
                  </div>
                ) : filteredThreads.length === 0 ? (
                  <div className="p-6 text-center font-body text-body-sm text-on-surface-muted">
                    No active verification conversations yet.
                  </div>
                ) : (
                  filteredThreads.map((t) => {
                    const active = t.id === activeThread?.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSelectedId(t.id)}
                        className={`thread-btn w-full text-left p-4 transition-colors flex items-center gap-3 ${
                          active ? 'bg-primary-container/40 hover:bg-primary-container/60' : 'hover:bg-surface-muted'
                        }`}
                      >
                        <img
                          src={t.itemPhotoUrl || ITEM_PLACEHOLDER_IMAGE_URL}
                          alt={t.itemTitle}
                          className="w-11 h-11 rounded-md object-cover shrink-0 bg-surface-muted"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-title text-title-md text-on-surface truncate">{t.peerNickname}</span>
                            <span className="font-body text-body-sm text-on-surface-muted shrink-0">
                              {formatRelativeTime(t.lastMessageAt)}
                            </span>
                          </div>
                          <p
                            className={`font-label text-label-sm truncate ${
                              t.peerRoleLabel === 'Owner' ? 'text-found' : 'text-primary'
                            }`}
                          >
                            {t.peerRoleLabel} · {t.itemTitle}
                          </p>
                          <p className="font-body text-body-sm text-on-surface-muted truncate mt-0.5">{t.lastMessage}</p>
                        </div>
                        {t.unreadCount > 0 && <span className="w-2.5 h-2.5 rounded-full bg-accent shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right: Active Chat Panel */}
            <div className="md:col-span-8 flex flex-col justify-between bg-background/50">
              {!activeThread ? (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
                  <p className="font-title text-title-md text-on-surface">Select a conversation</p>
                  <p className="font-body text-body-md text-on-surface-muted max-w-md">
                    Verification chats unlock automatically after answering a finder&apos;s security question or reporting a
                    found match.
                  </p>
                </div>
              ) : (
                <>
                  {/* Chat Header */}
                  <div className="bg-surface p-4 border-b border-outline-variant flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="w-10 h-10 rounded-full bg-primary text-on-primary flex items-center justify-center font-label text-label-lg shrink-0">
                        {getInitials(activeThread.peerNickname)}
                      </span>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="font-title text-title-md text-on-surface">{activeThread.peerNickname}</h2>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm">
                            Verified • {activeThread.peerCollege}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                            {activeThread.peerRoleLabel}
                          </span>
                        </div>
                        <p className="font-body text-body-sm text-on-surface-muted">
                          Item: {activeThread.itemTitle}
                          {activeThread.itemCategoryLabel ? ` (${activeThread.itemCategoryLabel})` : ''} · {activeThread.itemLocation}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {activeThread.itemStatus === 'returned' || activeThread.claimStatus === 'returned' ? (
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-returned-container text-on-returned-container font-label text-label-md">
                          <PackageCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Returned · Successfully Claimed ✓</span>
                        </span>
                      ) : activeThread.claimStatus === 'approved' ? (
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-accent-container text-on-accent-container font-label text-label-md">
                          <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Approved · Awaiting Item Turnover</span>
                        </span>
                      ) : activeThread.claimStatus === 'revoked' ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-surface-muted text-on-surface-muted font-label text-label-sm">
                          Approval Revoked · Reopened
                        </span>
                      ) : activeThread.claimStatus === 'declined' || activeThread.claimStatus === 'not_my_item' ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-lost-container text-on-lost-container font-label text-label-sm">
                          Rejected
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-review-container text-on-review-container font-label text-label-sm">
                          {getClaimStatusLabel({
                            status: activeThread.claimStatus,
                            itemStatus: activeThread.itemStatus,
                            kind: activeThread.claimKind,
                            finderVerifiedAt: activeThread.finderVerifiedAt,
                          })}
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => navigate(`/items/${activeThread.ticketId}`)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-outline-variant bg-surface text-primary font-label text-label-md hover:bg-surface-muted"
                      >
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>View Item</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setFlagModalOpen(true)}
                        title="Report User / Flag Chat"
                        aria-label="Report User / Flag Chat"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-outline-variant bg-surface text-lost hover:bg-lost-container/40 font-label text-label-sm"
                      >
                        <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">
                          {activeThread.isFlagged ? 'Flagged ✓' : 'Flag Chat'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Pinned Verification Summary Card (Found Item Thread vs Lost Match Thread) */}
                  {activeThread.claimKind === 'ownership_claim' ? (
                    <div className="bg-accent-container/40 border-b border-outline-variant px-5 py-3.5 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <span className="font-label text-label-sm text-on-accent-container uppercase tracking-wider">
                            Pinned Verification Answer · {activeThread.ticketId}
                          </span>
                          <p className="font-body text-body-sm text-on-surface">
                            <strong>Answer:</strong> &ldquo;{activeThread.securityAnswer || 'Verification submitted'}&rdquo;
                          </p>
                        </div>

                        {activeThread.canVerifyClaim && (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {(activeThread.claimStatus === 'pending' || activeThread.claimStatus === 'revoked') &&
                              activeThread.itemStatus !== 'returned' && (
                                <>
                                  {activeThread.claimStatus === 'pending' && !activeThread.finderVerifiedAt ? (
                                    <button
                                      type="button"
                                      disabled={actionBusy}
                                      onClick={() => void handleDecision('verify')}
                                      className="px-3 py-1.5 rounded bg-primary text-on-primary font-label text-label-sm hover:bg-primary-hover disabled:opacity-60"
                                    >
                                      Answer Matches · Send for Approval
                                    </button>
                                  ) : (
                                    <span className="px-3 py-1.5 rounded bg-review-container text-on-review-container font-label text-label-sm">
                                      Verified · Awaiting Moderator Approval
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    disabled={actionBusy}
                                    onClick={() => void handleDecision('decline')}
                                    className="px-3 py-1.5 rounded border border-outline-variant bg-surface text-lost font-label text-label-sm hover:bg-surface-muted disabled:opacity-60"
                                  >
                                    Reject
                                  </button>
                                </>
                              )}
                            {activeThread.claimStatus === 'declined' && (
                              <span className="px-3 py-1.5 rounded bg-lost-container text-on-lost-container font-label text-label-sm">
                                Rejected
                              </span>
                            )}
                            {activeThread.claimStatus === 'approved' && activeThread.itemStatus !== 'returned' && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleDecision('revoke')}
                                className="px-3 py-1.5 rounded border border-outline-variant bg-surface text-on-surface-muted font-label text-label-sm hover:text-primary disabled:opacity-60"
                              >
                                Revoke Approval / Reopen Listing
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Role-Separated Handover PIN Bar */}
                      {activeThread.claimStatus === 'approved' && activeThread.itemStatus !== 'returned' && (
                        <div className="rounded-lg bg-surface border border-outline-variant p-3 flex flex-wrap items-center justify-between gap-3">
                          {activeThread.isOwner ? (
                            <div className="flex flex-wrap items-center gap-3">
                              <span
                                data-testid="owner-handover-pin"
                                className="px-2.5 py-1 rounded bg-primary text-on-primary font-mono text-title-md tracking-widest"
                              >
                                PIN: {activeThread.handoverPin}
                              </span>
                              <p className="font-body text-body-sm text-on-surface-muted">
                                Share this 4-digit <strong className="text-on-surface">Handover PIN</strong> with the finder
                                only at meetup after inspecting your item.
                              </p>
                            </div>
                          ) : (
                            <>
                              <p className="font-body text-body-sm text-on-surface-muted">
                                Meetup scheduled: ask the owner for their 4-digit{' '}
                                <strong className="text-on-surface">Handover PIN</strong> to confirm return.
                              </p>
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  pattern="[0-9]*"
                                  maxLength={4}
                                  value={pinInput}
                                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                  placeholder="Enter PIN"
                                  aria-label="Enter 4-digit Handover PIN"
                                  className="w-24 px-2.5 py-1 rounded border border-outline-variant font-mono text-body-sm text-on-surface"
                                />
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void handleCompleteReturn(true)}
                                  className="px-3 py-1 rounded bg-found text-on-found font-label text-label-sm disabled:opacity-60"
                                >
                                  Confirm Item Returned
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Lost-Item Match Card */
                    <div className="bg-primary-container/40 border-b border-outline-variant px-5 py-3.5 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          {/* Each photo is labelled with whose it is, so the lost report's photo is never shown as the finder's. */}
                          <div className="flex items-start gap-2 shrink-0">
                            <figure className="flex flex-col items-center gap-0.5">
                              {activeThread.itemPhotoUrl ? (
                                <img
                                  src={activeThread.itemPhotoUrl}
                                  alt={`Lost report photo for ${activeThread.itemTitle}`}
                                  className="w-12 h-12 rounded-md object-cover border border-outline-variant"
                                />
                              ) : (
                                <span className="w-12 h-12 rounded-md border border-dashed border-outline-variant flex items-center justify-center text-center font-label text-[10px] leading-tight text-on-surface-muted">
                                  No photo
                                </span>
                              )}
                              <figcaption className="font-label text-[10px] text-on-surface-muted">Lost report</figcaption>
                            </figure>
                            <figure className="flex flex-col items-center gap-0.5">
                              {activeThread.proofPhotoUrl ? (
                                <img
                                  src={activeThread.proofPhotoUrl}
                                  alt="Photo uploaded by the finder"
                                  className="w-12 h-12 rounded-md object-cover border border-outline-variant"
                                />
                              ) : (
                                <span className="w-12 h-12 rounded-md border border-dashed border-outline-variant flex items-center justify-center text-center font-label text-[10px] leading-tight text-on-surface-muted">
                                  No photo
                                </span>
                              )}
                              <figcaption className="font-label text-[10px] text-on-surface-muted">Finder&apos;s photo</figcaption>
                            </figure>
                          </div>
                          <div>
                            <span className="font-label text-label-sm text-primary uppercase tracking-wider">
                              Lost Match Report · {activeThread.ticketId}
                            </span>
                            <p className="font-body text-body-sm text-on-surface">
                              <strong>Custody:</strong>{' '}
                              {activeThread.claimCustody === 'surrendered' ? 'Surrendered to Desk' : 'With Finder'} (
                              {activeThread.peerNickname} • {activeThread.peerCollege})
                            </p>
                          </div>
                        </div>
                        {activeThread.canApproveClaim && (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {activeThread.claimStatus === 'approved' && activeThread.itemStatus !== 'returned' ? (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleDecision('revoke')}
                                className="px-3 py-1.5 rounded border border-outline-variant bg-surface text-on-surface-muted font-label text-label-sm hover:text-primary disabled:opacity-60"
                              >
                                Revoke Approval / Reopen Listing
                              </button>
                            ) : activeThread.claimStatus === 'not_my_item' ? (
                              <span className="px-3 py-1.5 rounded bg-lost-container text-on-lost-container font-label text-label-sm">
                                Marked Not My Item
                              </span>
                            ) : activeThread.claimStatus === 'returned' || activeThread.itemStatus === 'returned' ? null : (
                              <>
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void handleDecision('approve')}
                                  className="px-3 py-1.5 rounded bg-found text-on-found font-label text-label-sm disabled:opacity-60"
                                >
                                  Confirm Match
                                </button>
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void handleDecision('not_my_item')}
                                  className="px-3 py-1.5 rounded border border-outline-variant bg-surface text-lost font-label text-label-sm disabled:opacity-60"
                                >
                                  Not My Item
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Role-Separated Handover PIN Bar for Lost Match */}
                      {activeThread.claimStatus === 'approved' && activeThread.itemStatus !== 'returned' && (
                        <div className="rounded-lg bg-surface border border-outline-variant p-3 flex flex-wrap items-center justify-between gap-3">
                          {activeThread.isOwner ? (
                            <div className="flex flex-wrap items-center gap-3">
                              <span
                                data-testid="owner-handover-pin"
                                className="px-2.5 py-1 rounded bg-primary text-on-primary font-mono text-title-md tracking-widest"
                              >
                                PIN: {activeThread.handoverPin}
                              </span>
                              <p className="font-body text-body-sm text-on-surface-muted">
                                Share this 4-digit <strong className="text-on-surface">Handover PIN</strong> with the finder
                                only at meetup after inspecting your item.
                              </p>
                            </div>
                          ) : (
                            <>
                              <p className="font-body text-body-sm text-on-surface-muted">
                                Match confirmed: ask the owner for their 4-digit{' '}
                                <strong className="text-on-surface">Handover PIN</strong> at meetup to mark{' '}
                                <strong className="text-on-surface">Returned</strong>.
                              </p>
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  pattern="[0-9]*"
                                  maxLength={4}
                                  value={pinInput}
                                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                  placeholder="Enter PIN"
                                  aria-label="Enter 4-digit Handover PIN"
                                  className="w-24 px-2.5 py-1 rounded border border-outline-variant font-mono text-body-sm text-on-surface"
                                />
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void handleCompleteReturn(true)}
                                  className="px-3 py-1 rounded bg-found text-on-found font-label text-label-sm disabled:opacity-60"
                                >
                                  Confirm Item Returned
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Messages Thread */}
                  <div
                    className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[380px] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                    role="log"
                    aria-label="Conversation messages"
                    aria-live="polite"
                    tabIndex={0}
                  >
                    {loadingMsgs ? (
                      <div className="text-center font-body text-body-sm text-on-surface-muted py-6">
                        Loading messages...
                      </div>
                    ) : (
                      messages.map((m) =>
                        m.isMine ? (
                          <div key={m.id} className="flex justify-end">
                            <div className="max-w-md bg-primary text-on-primary rounded-xl rounded-br-sm px-4 py-3 space-y-1">
                              <p className="font-body text-body-md">{m.body}</p>
                              <span className="font-body text-body-sm opacity-75 block text-right">
                                {formatRelativeTime(m.createdAt)}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div key={m.id} className="flex justify-start">
                            <div className="max-w-md bg-surface border border-outline-variant text-on-surface rounded-xl rounded-bl-sm px-4 py-3 space-y-1">
                              <p className="font-body text-body-md">{m.body}</p>
                              <span className="font-body text-body-sm text-on-surface-muted block">
                                {formatRelativeTime(m.createdAt)}
                              </span>
                            </div>
                          </div>
                        )
                      )
                    )}
                    <div ref={msgEndRef} />
                  </div>

                  {/* Safe Campus Meetup Chips + Composer */}
                  {activeThread.itemStatus === 'returned' ||
                  activeThread.itemStatus === 'closed' ||
                  activeThread.itemStatus === 'archived' ||
                  activeThread.claimStatus === 'returned' ? (
                    <div className="bg-surface p-4 border-t border-outline-variant text-center font-body text-body-sm text-on-surface-muted">
                      This item is marked{' '}
                      <strong className="text-on-surface">
                        {activeThread.itemStatus === 'archived'
                          ? 'Archived'
                          : activeThread.itemStatus === 'closed'
                            ? 'Closed'
                            : 'Returned'}
                      </strong>
                      . Verification chat is now closed.
                    </div>
                  ) : (
                    <div className="bg-surface p-4 border-t border-outline-variant space-y-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-label text-label-sm text-on-surface-muted mr-1">Safe Campus Meetup:</span>
                        {SAFE_MEETUP_CHIPS.map((chip) => (
                          <button
                            key={chip.label}
                            type="button"
                            onClick={() => setComposer(chip.message)}
                            className="px-2.5 py-1 rounded-full bg-surface-muted hover:bg-primary-container text-on-surface font-label text-label-sm transition-colors"
                          >
                            {chip.label}
                          </button>
                        ))}
                      </div>
                      <form onSubmit={handleSendMessage} className="flex items-center gap-2">
                        <input
                          id="msg-input"
                          type="text"
                          value={composer}
                          onChange={(e) => setComposer(e.target.value)}
                          placeholder={`Write a message to ${activeThread.peerNickname}...`}
                          className="flex-1 px-4 py-2.5 rounded-lg bg-surface-muted border-0 text-body-md text-on-surface placeholder:text-on-surface-muted focus:ring-2 focus:ring-primary"
                        />
                        <button
                          type="submit"
                          disabled={sending || !composer.trim()}
                          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg disabled:opacity-60"
                        >
                          <span>Send</span>
                          <Send className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </form>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </main>
      </div>

      {/* Flag Chat Modal */}
      {flagModalOpen && activeThread && (
        <div
          className="fixed inset-0 z-50 bg-primary/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSubmitFlag}
            className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-headline text-headline-sm text-on-surface">Flag Chat for Moderators</h2>
              <button
                type="button"
                onClick={() => setFlagModalOpen(false)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-full hover:bg-surface-muted flex items-center justify-center text-on-surface-muted"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="font-body text-body-sm text-on-surface-muted">
              Moderators will review the conversation transcript with {activeThread.peerNickname} before taking account action.
            </p>
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">Reason</span>
              <select
                value={flagReason}
                onChange={(e) => setFlagReason(e.target.value)}
                className="px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface"
              >
                <option value="Extortion / Finder's Fee Demand">Extortion / Finder&apos;s Fee Demand</option>
                <option value="Harassment or Unsafe Meetup Request">Harassment or Unsafe Meetup Request</option>
                <option value="Suspected False Claim / Impersonation">Suspected False Claim / Impersonation</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">Additional Context</span>
              <textarea
                rows={3}
                value={flagNotes}
                onChange={(e) => setFlagNotes(e.target.value)}
                placeholder="Describe what happened..."
                className="p-3 rounded bg-surface border border-outline-variant text-body-md text-on-surface"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setFlagModalOpen(false)}
                className="px-4 py-2 rounded border border-outline-variant font-label text-label-lg text-on-surface"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={flagging}
                className="px-4 py-2 rounded bg-lost text-on-lost font-label text-label-lg disabled:opacity-60"
              >
                {flagging ? 'Submitting...' : 'Submit Flag'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
