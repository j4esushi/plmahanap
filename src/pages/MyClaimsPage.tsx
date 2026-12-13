import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, formatShortDate } from '../api/client.ts';
import { PortalNavbar } from '../components/PortalNavbar.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { ITEM_PLACEHOLDER_IMAGE_URL, getBuildingByCodeOrName } from '../shared/domain.ts';
import { getClaimStatusLabel } from '../shared/claimStatus.ts';

interface ClaimRecord {
  id: string;
  claimCode: string;
  itemId: string;
  ticketId: string;
  itemTitle: string;
  itemCategoryLabel?: string;
  itemBuilding: string;
  itemLandmark: string;
  itemPhotoUrl: string | null;
  itemStatus: string;
  posterNickname: string;
  posterCollege: string;
  kind: string;
  status: string;
  finderVerifiedAt?: string | null;
  custody: string | null;
  deskLocation: string | null;
  handoverPin: string | null;
  threadId: string | null;
  createdAt: string;
  updatedAt: string;
}

export function MyClaimsPage() {
  const { navigate } = useRouter();
  const [tab, setTab] = useState<'claims' | 'matches'>('claims');
  const [ownershipClaims, setOwnershipClaims] = useState<ClaimRecord[]>([]);
  const [foundMatches, setFoundMatches] = useState<ClaimRecord[]>([]);
  const [history, setHistory] = useState<ClaimRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadClaims = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        ownershipClaims: ClaimRecord[];
        foundMatches: ClaimRecord[];
        history: ClaimRecord[];
      }>('/api/my-claims');
      setOwnershipClaims(res.ownershipClaims || []);
      setFoundMatches(res.foundMatches || []);
      setHistory(res.history || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load claims and matches.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadClaims();
  }, [loadClaims]);

  const openChat = (c: ClaimRecord) => {
    if (c.threadId) {
      navigate(`/messages?thread=${c.threadId}`);
    } else {
      navigate('/messages');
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
              <span className="text-on-surface font-medium">My Claims &amp; Matches</span>
            </nav>
            <h1 className="font-headline text-headline-sm text-on-surface mt-0.5">My Claims &amp; Matches</h1>
          </div>
          <button
            type="button"
            onClick={() => navigate('/browse')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-primary text-primary bg-surface hover:bg-primary-container font-label text-label-md self-start sm:self-center"
          >
            Browse Items
          </button>
        </header>

        <main className="flex-1 space-y-8">
          {error && (
            <div className="px-4 py-3 rounded-lg bg-lost-container text-on-lost-container font-body text-body-sm">
              {error}
            </div>
          )}

          {/* Two-Tab Switcher */}
          <div role="tablist" className="flex flex-wrap items-center gap-2 border-b border-outline-variant pb-3">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'claims'}
              onClick={() => setTab('claims')}
              className={
                tab === 'claims'
                  ? 'claims-tab px-4 py-2 rounded-full bg-primary text-on-primary font-label text-label-md'
                  : 'claims-tab px-4 py-2 rounded-full bg-surface border border-outline-variant text-on-surface-muted font-label text-label-md'
              }
            >
              My Ownership Claims ({ownershipClaims.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'matches'}
              onClick={() => setTab('matches')}
              className={
                tab === 'matches'
                  ? 'claims-tab px-4 py-2 rounded-full bg-primary text-on-primary font-label text-label-md'
                  : 'claims-tab px-4 py-2 rounded-full bg-surface border border-outline-variant text-on-surface-muted font-label text-label-md'
              }
            >
              Found Matches Reported ({foundMatches.length})
            </button>
          </div>

          {loading ? (
            <div className="bg-surface rounded-xl border border-outline-variant p-8 text-center font-body text-body-md text-on-surface-muted">
              Loading your claims and matches...
            </div>
          ) : (
            <>
              {/* Tab 1: My Ownership Claims */}
              {tab === 'claims' && (
                <section id="tab-panel-claims" className="space-y-4">
                  <h2 className="font-headline text-headline-md text-on-surface">Submitted ownership claims</h2>
                  {ownershipClaims.length === 0 ? (
                    <div className="bg-surface rounded-xl border border-outline-variant p-8 text-center space-y-2">
                      <p className="font-title text-title-md text-on-surface">No active ownership claims</p>
                      <p className="font-body text-body-sm text-on-surface-muted">
                        Browse Found Items and answer a finder&apos;s security question to start an ownership claim.
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                      {ownershipClaims.map((c) => {
                        const approved = c.status === 'approved';
                        return (
                          <article key={c.id} className="bg-surface rounded-xl border border-outline-variant p-4 sm:p-5 flex gap-3.5 sm:gap-4">
                            <img
                              src={c.itemPhotoUrl || ITEM_PLACEHOLDER_IMAGE_URL}
                              alt={c.itemTitle}
                              className="w-20 h-20 sm:w-24 sm:h-24 rounded-lg object-cover shrink-0 bg-surface-muted"
                            />
                            <div className="flex-1 space-y-2 min-w-0">
                              <div className="flex flex-wrap items-start justify-between gap-1.5 sm:gap-2">
                                <div className="min-w-0 max-w-full">
                                  <span className="font-mono text-mono-sm text-on-surface-muted whitespace-nowrap">
                                    {c.ticketId}
                                    {c.itemCategoryLabel ? ` · ${c.itemCategoryLabel}` : ''}
                                  </span>
                                  <h3 className="font-title text-title-md text-on-surface truncate">{c.itemTitle}</h3>
                                </div>
                                  {approved ? (
                                    <span className="px-2.5 py-1 rounded-full bg-found-container text-on-found-container font-label text-label-sm shrink-0">
                                      Approved · Awaiting Item Turnover{c.handoverPin ? ` • PIN: ${c.handoverPin}` : ''}
                                    </span>
                                  ) : (
                                    <span className="px-2.5 py-1 rounded-full bg-review-container text-on-review-container font-label text-label-sm shrink-0">
                                      {getClaimStatusLabel({
                                        status: c.status,
                                        itemStatus: c.itemStatus,
                                        kind: c.kind,
                                        finderVerifiedAt: c.finderVerifiedAt,
                                      })}
                                    </span>
                                  )}
                                </div>
                                <p className="font-body text-body-sm text-on-surface-muted">
                                  {approved
                                    ? 'Awaiting item turnover · Share this Handover PIN with the finder only when you receive your item'
                                    : `${c.finderVerifiedAt ? 'Finder verified your answer · awaiting moderator approval' : 'Awaiting finder verification'} · ${getBuildingByCodeOrName(c.itemBuilding).selectLabel}`}
                                </p>
                                {approved && c.handoverPin && (
                                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-primary text-on-primary font-mono text-label-lg tracking-widest">
                                    Handover PIN: {c.handoverPin}
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-3 pt-0.5">
                                  <button
                                    type="button"
                                    onClick={() => openChat(c)}
                                    className="inline-flex items-center gap-1 font-label text-label-md text-primary hover:underline"
                                  >
                                    {approved ? 'Open Chat' : 'Open Verification Chat'}
                                  </button>
                                </div>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}

                {/* Tab 2: Found Matches Reported */}
                {tab === 'matches' && (
                  <section id="tab-panel-matches" className="space-y-4">
                    <h2 className="font-headline text-headline-md text-on-surface">
                      Found matches I reported on Lost posts
                    </h2>
                    {foundMatches.length === 0 ? (
                      <div className="bg-surface rounded-xl border border-outline-variant p-8 text-center space-y-2">
                        <p className="font-title text-title-md text-on-surface">No found matches submitted yet</p>
                        <p className="font-body text-body-sm text-on-surface-muted">
                          If you recognize a missing item from a Lost report, click &ldquo;I Found This&rdquo; on its page.
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                        {foundMatches.map((m) => (
                          <article key={m.id} className="bg-surface rounded-xl border border-outline-variant p-4 sm:p-5 flex gap-3.5 sm:gap-4">
                            <img
                              src={m.itemPhotoUrl || ITEM_PLACEHOLDER_IMAGE_URL}
                              alt={m.itemTitle}
                              className="w-20 h-20 sm:w-24 sm:h-24 rounded-lg object-cover shrink-0 bg-surface-muted"
                            />
                            <div className="flex-1 space-y-2 min-w-0">
                              <div className="flex flex-wrap items-start justify-between gap-1.5 sm:gap-2">
                                <div className="min-w-0 max-w-full">
                                  <span className="font-mono text-mono-sm text-on-surface-muted whitespace-nowrap">{m.ticketId}</span>
                                  <h3 className="font-title text-title-md text-on-surface truncate">{m.itemTitle}</h3>
                                </div>
                                <span
                                  className={
                                    m.status === 'approved'
                                      ? 'px-2.5 py-1 rounded-full bg-found-container text-on-found-container font-label text-label-sm shrink-0'
                                      : 'px-2.5 py-1 rounded-full bg-accent-container text-on-accent-container font-label text-label-sm shrink-0'
                                  }
                                >
                                  {getClaimStatusLabel({ status: m.status, itemStatus: m.itemStatus, kind: 'found_match' })}
                                </span>
                              </div>
                              <p className="font-body text-body-sm text-on-surface-muted">
                                {m.status === 'approved'
                                  ? `Meetup scheduled with ${m.posterNickname} · Enter owner's 4-digit PIN in Chat`
                                  : `Owner: ${m.posterNickname} (${m.posterCollege}) · Custody: ${
                                      m.custody === 'surrendered' ? 'Surrendered to Desk' : 'With Finder'
                                    }`}
                              </p>
                              <div className="flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => openChat(m)}
                                  className="inline-flex items-center gap-1 font-label text-label-md text-primary hover:underline"
                                >
                                  {m.status === 'approved' ? 'Enter Handover PIN in Chat' : 'Open Match Thread'}
                                </button>
                              </div>
                            </div>
                          </article>
                        ))}
                    </div>
                  )}
                </section>
              )}

              {/* Claim History */}
              <section className="bg-surface rounded-xl border border-outline-variant p-6 space-y-4">
                <h2 className="font-headline text-headline-sm text-on-surface">Claim history</h2>
                {history.length === 0 ? (
                  <p className="font-body text-body-md text-on-surface-muted">No completed or past claims yet.</p>
                ) : (
                  <div className="divide-y divide-outline-variant">
                    {history.map((h) => (
                      <div key={h.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <p className="font-title text-title-md text-on-surface">
                            {h.claimCode} · {h.itemTitle}
                          </p>
                          <p className="font-body text-body-sm text-on-surface-muted">
                            {h.status === 'returned'
                              ? 'Verified with finder & returned'
                              : h.status === 'not_my_item'
                              ? 'Marked Not My Item'
                              : h.status === 'revoked'
                              ? 'Approval revoked & listing reopened'
                              : 'Claim rejected'}{' '}
                            · {formatShortDate(h.updatedAt)}
                          </p>
                        </div>
                        <span
                          className={
                            h.status === 'returned'
                              ? 'self-start sm:self-auto px-3 py-1 rounded-full bg-returned-container text-on-returned-container font-label text-label-sm'
                              : 'self-start sm:self-auto px-3 py-1 rounded-full bg-lost-container text-on-lost-container font-label text-label-sm'
                          }
                        >
                          {getClaimStatusLabel({ status: h.status, itemStatus: h.itemStatus, kind: h.kind })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
