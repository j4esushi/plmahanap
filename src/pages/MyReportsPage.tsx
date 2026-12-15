import React, { useCallback, useEffect, useState } from 'react';
import { ClockAlert, X } from 'lucide-react';
import { apiFetch, formatDateTime, formatShortDate } from '../api/client.ts';
import { PortalNavbar } from '../components/PortalNavbar.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { DESK_LOCATIONS, getBuildingByCodeOrName, getDistinctLandmark, getDisplayFloor } from '../shared/domain.ts';
import type { PublicItemDTO } from '../shared/filters.ts';
import { isOver72HoursUnclaimed } from '../shared/masking.ts';
import { RequiredLegend, RequiredMark } from '../components/form/FormParts.tsx';

export function MyReportsPage() {
  const { navigate } = useRouter();
  const [items, setItems] = useState<PublicItemDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'all' | 'lost' | 'found'>('all');
  const [error, setError] = useState<string | null>(null);

  const [custodyTarget, setCustodyTarget] = useState<PublicItemDTO | null>(null);
  const [deskLocation, setDeskLocation] = useState<string>(DESK_LOCATIONS[0]);
  const [handoverNotes, setHandoverNotes] = useState('');
  const [dropOffTime, setDropOffTime] = useState(() => formatDateTime(new Date().toISOString()));
  const [savingAction, setSavingAction] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ items: PublicItemDTO[] }>('/api/my-reports');
      setItems(res.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your reports.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const handleCloseLostPost = async (itemId: string) => {
    setSavingAction(itemId);
    setError(null);
    try {
      await apiFetch(`/api/items/${itemId}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'close_found_myself' }),
      });
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not close report.');
    } finally {
      setSavingAction(null);
    }
  };

  const handleWithdraw = async (item: PublicItemDTO) => {
    const ok = window.confirm(
      `Withdraw "${item.title}" (${item.ticketId})?\n\nIt will be hidden from Browse and any pending claims on it will be closed. A moderator can restore it if needed.`
    );
    if (!ok) return;
    setSavingAction(item.id);
    setError(null);
    try {
      await apiFetch(`/api/items/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'withdraw' }),
      });
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not withdraw this post.');
    } finally {
      setSavingAction(null);
    }
  };

  const handleConfirmReturned = async (itemId: string) => {
    setSavingAction(itemId);
    setError(null);
    try {
      await apiFetch(`/api/items/${itemId}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'confirm_returned' }),
      });
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not mark as returned.');
    } finally {
      setSavingAction(null);
    }
  };

  const handleSaveSurrender = async () => {
    if (!custodyTarget) return;
    setSavingAction(custodyTarget.id);
    setError(null);
    try {
      await apiFetch(`/api/items/${custodyTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'surrender_to_desk',
          deskLocation,
          handoverNotes: `${handoverNotes.trim() || 'Surrendered to the Lost & Found Desk.'} (${dropOffTime})`,
        }),
      });
      setCustodyTarget(null);
      setHandoverNotes('');
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update custody.');
    } finally {
      setSavingAction(null);
    }
  };

  const lostCount = items.filter((i) => i.type === 'lost').length;
  const foundCount = items.filter((i) => i.type === 'found').length;
  const visibleItems = items.filter((i) => (tab === 'all' ? true : i.type === tab));

  const renderStatusPill = (item: PublicItemDTO) => {
    if (item.status === 'returned') {
      return (
        <span className="status-pill px-2.5 py-1 rounded-full bg-returned-container text-on-returned-container font-label text-label-sm">
          Returned
        </span>
      );
    }
    if (item.status === 'closed') {
      return (
        <span className="status-pill px-2.5 py-1 rounded-full bg-returned-container text-on-returned-container font-label text-label-sm">
          Closed · Found Myself
        </span>
      );
    }
    if (item.status === 'verification_pending') {
      return (
        <span className="status-pill px-2.5 py-1 rounded-full bg-review-container text-on-review-container font-label text-label-sm">
          Verification Pending
        </span>
      );
    }
    if (item.status === 'claim_approved') {
      return (
        <span className="status-pill px-2.5 py-1 rounded-full bg-found-container text-on-found-container font-label text-label-sm">
          Approved · Awaiting Item Turnover
        </span>
      );
    }
    if (item.status === 'archived') {
      return (
        <span className="status-pill px-2.5 py-1 rounded-full bg-surface-muted text-on-surface-muted font-label text-label-sm">
          Archived
        </span>
      );
    }
    return (
      <span className="status-pill px-2.5 py-1 rounded-full bg-pending-container text-on-pending-container font-label text-label-sm">
        {item.type === 'lost' ? 'Missing' : 'Unclaimed'}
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
              <span className="text-on-surface font-medium">My Reports</span>
            </nav>
            <h1 className="font-headline text-headline-sm text-on-surface mt-0.5">My Reports</h1>
          </div>
          <button
            type="button"
            onClick={() => navigate('/report')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-hover font-label text-label-md self-start sm:self-center"
          >
            + Report Item
          </button>
        </header>

        <main className="flex-1 space-y-6">
          {error && (
            <div className="px-4 py-3 rounded-lg bg-lost-container text-on-lost-container font-body text-body-sm">
              {error}
            </div>
          )}

          {/* Lost and Found Tabs */}
          <div className="flex flex-wrap items-center gap-2 border-b border-outline-variant pb-3">
            <button
              type="button"
              onClick={() => setTab('all')}
              className={
                tab === 'all'
                  ? 'rep-tab px-4 py-2 rounded-full bg-primary text-on-primary font-label text-label-md'
                  : 'rep-tab px-4 py-2 rounded-full bg-surface border border-outline-variant text-on-surface-muted font-label text-label-md'
              }
            >
              All Reports ({items.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('lost')}
              className={
                tab === 'lost'
                  ? 'rep-tab px-4 py-2 rounded-full bg-primary text-on-primary font-label text-label-md'
                  : 'rep-tab px-4 py-2 rounded-full bg-surface border border-outline-variant text-on-surface-muted font-label text-label-md'
              }
            >
              Lost Reports ({lostCount})
            </button>
            <button
              type="button"
              onClick={() => setTab('found')}
              className={
                tab === 'found'
                  ? 'rep-tab px-4 py-2 rounded-full bg-primary text-on-primary font-label text-label-md'
                  : 'rep-tab px-4 py-2 rounded-full bg-surface border border-outline-variant text-on-surface-muted font-label text-label-md'
              }
            >
              Found Reports ({foundCount})
            </button>
          </div>

          {/* Reports Table */}
          <div className="bg-surface rounded-lg border border-outline-variant overflow-x-auto">
            {loading ? (
              <div className="p-8 text-center font-body text-body-md text-on-surface-muted">Loading your reports...</div>
            ) : visibleItems.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="font-title text-title-md text-on-surface">No item reports yet in this tab</p>
                <p className="font-body text-body-md text-on-surface-muted">
                  Post a Lost or Found item report whenever you lose or recover an item on campus.
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/report')}
                  className="px-4 py-2 rounded-lg bg-primary text-on-primary font-label text-label-md"
                >
                  + Report Item
                </button>
              </div>
            ) : (
              <table className="block md:table w-full text-left border-collapse">
                <thead className="hidden md:table-header-group bg-surface-muted border-b border-outline-variant">
                  <tr>
                    <th className="px-4 py-3.5 font-label text-label-md text-on-surface-muted">Item &amp; ID</th>
                    <th className="px-4 py-3.5 font-label text-label-md text-on-surface-muted">Type</th>
                    <th className="px-4 py-3.5 font-label text-label-md text-on-surface-muted">Custody &amp; Location</th>
                    <th className="px-4 py-3.5 font-label text-label-md text-on-surface-muted">Date</th>
                    <th className="px-4 py-3.5 font-label text-label-md text-on-surface-muted">Status</th>
                    <th className="px-4 py-3.5 font-label text-label-md text-on-surface-muted text-right">Action</th>
                  </tr>
                </thead>
                <tbody id="reports-body" className="block md:table-row-group divide-y divide-outline-variant">
                  {visibleItems.map((item) => {
                    const over72h = isOver72HoursUnclaimed(item.createdAt, item.status, item.custody, item.category);
                    const isClosedOrReturned =
                      item.status === 'returned' || item.status === 'closed' || item.status === 'archived';
                    return (
                      <tr key={item.id} className="block md:table-row py-2 md:py-0 hover:bg-surface-muted/40">
                        <td className="block md:table-cell px-4 py-2 md:py-4">
                          <button
                            type="button"
                            onClick={() => navigate(`/items/${item.ticketId}`)}
                            className="font-title text-title-md text-on-surface hover:text-primary text-left block"
                          >
                            {item.title}
                          </button>
                          <span className="font-mono text-mono-sm text-on-surface-muted">
                            {item.ticketId} · {item.categoryLabel ?? item.category}
                          </span>
                          {over72h && (
                            <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-accent-container text-on-accent-container font-label text-label-sm">
                              <ClockAlert className="w-3 h-3 shrink-0" aria-hidden="true" />
                              72h Reminder: Unclaimed ID/Wallet — please surrender to Lost &amp; Found Desk
                            </span>
                          )}
                        </td>
                        <td data-label="Type" className="flex md:table-cell items-start justify-between gap-4 before:content-[attr(data-label)] before:shrink-0 before:font-label before:text-label-sm before:text-on-surface-muted md:before:content-none px-4 py-2 md:py-4">
                          {item.type === 'lost' ? (
                            <span className="px-2.5 py-1 rounded-full bg-lost-container text-on-lost-container font-label text-label-sm">
                              Lost
                            </span>
                          ) : (
                            <span className="px-2.5 py-1 rounded-full bg-found-container text-on-found-container font-label text-label-sm">
                              Found
                            </span>
                          )}
                        </td>
                        <td data-label="Custody & Location" className="text-right md:text-left flex md:table-cell items-start justify-between gap-4 before:content-[attr(data-label)] before:shrink-0 before:font-label before:text-label-sm before:text-on-surface-muted md:before:content-none px-4 py-2 md:py-4">
                          {item.type === 'found' ? (
                            <div className="flex flex-col items-end md:items-start text-right md:text-left">
                              <span className="font-label text-label-sm text-primary block">
                                {item.custody === 'surrendered'
                                  ? 'Surrendered to Lost & Found Desk'
                                  : over72h
                                  ? 'With Finder (72h+)'
                                  : 'With Finder'}
                              </span>
                              <span className="font-body text-body-sm text-on-surface-muted">
                                {getDistinctLandmark(item.building, item.landmark)
                                  ? `${getDistinctLandmark(item.building, item.landmark)} (${item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel})`
                                  : item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}
                              </span>
                            </div>
                          ) : (
                            <span className="font-body text-body-md text-on-surface-muted">
                              {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}
                              {getDisplayFloor(item.building, item.floor) ? `, ${getDisplayFloor(item.building, item.floor)}` : ''}{getDistinctLandmark(item.building, item.landmark) ? ` · ${getDistinctLandmark(item.building, item.landmark)}` : ''}
                            </span>
                          )}
                        </td>
                        <td data-label="Date" className="flex md:table-cell items-start justify-between gap-4 before:content-[attr(data-label)] before:shrink-0 before:font-label before:text-label-sm before:text-on-surface-muted md:before:content-none px-4 py-2 md:py-4 font-body text-body-md text-on-surface-muted tabular-nums whitespace-nowrap">
                          {formatShortDate(item.eventAt)}
                        </td>
                        <td data-label="Status" className="flex md:table-cell items-start justify-between gap-4 before:content-[attr(data-label)] before:shrink-0 before:font-label before:text-label-sm before:text-on-surface-muted md:before:content-none px-4 py-2 md:py-4 whitespace-nowrap">{renderStatusPill(item)}</td>
                        <td data-label="Action" className="flex md:table-cell items-start justify-between gap-4 before:content-[attr(data-label)] before:shrink-0 before:font-label before:text-label-sm before:text-on-surface-muted md:before:content-none px-4 py-2 md:py-4 text-right">
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            {!isClosedOrReturned && item.status !== 'claim_approved' && (
                              <button
                                type="button"
                                onClick={() => navigate(`/report?edit=${item.id}`)}
                                className="px-2.5 py-1 rounded border border-outline-variant bg-surface text-on-surface hover:bg-surface-muted font-label text-label-sm whitespace-nowrap"
                              >
                                Edit Post
                              </button>
                            )}

                            {!isClosedOrReturned && item.status !== 'claim_approved' && (
                              <button
                                type="button"
                                disabled={savingAction === item.id}
                                onClick={() => void handleWithdraw(item)}
                                aria-label={`Withdraw post ${item.ticketId}`}
                                className="px-2.5 py-1 rounded border border-lost/40 bg-surface text-lost hover:bg-lost-container font-label text-label-sm disabled:opacity-60 whitespace-nowrap"
                              >
                                Withdraw
                              </button>
                            )}

                            {item.type === 'lost' && !isClosedOrReturned && item.status !== 'claim_approved' && (
                              <button
                                type="button"
                                disabled={savingAction === item.id}
                                onClick={() => void handleCloseLostPost(item.id)}
                                className="px-2.5 py-1 rounded bg-found text-on-found font-label text-label-sm hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
                              >
                                Close / Found It Myself
                              </button>
                            )}

                            {item.type === 'found' &&
                              item.custody === 'with_finder' &&
                              !isClosedOrReturned &&
                              item.status !== 'claim_approved' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setError(null);
                                  setDeskLocation(DESK_LOCATIONS[0]);
                                  setCustodyTarget(item);
                                  setDropOffTime(formatDateTime(new Date().toISOString()));
                                }}
                                className={`whitespace-nowrap ${
                                  over72h
                                    ? 'px-2.5 py-1 rounded bg-accent text-on-accent font-label text-label-sm'
                                    : 'px-2.5 py-1 rounded border border-outline-variant bg-surface text-primary hover:bg-surface-muted font-label text-label-sm'
                                }`}
                              >
                                Surrender to Desk
                              </button>
                            )}

                            {item.type === 'found' && item.status === 'verification_pending' && (
                              <button
                                type="button"
                                onClick={() => navigate('/messages')}
                                className="font-label text-label-md text-primary hover:underline whitespace-nowrap"
                              >
                                Review Claim in Chat
                              </button>
                            )}
                            {item.type === 'found' && item.status === 'unclaimed' && item.custody === 'surrendered' && (
                              <button
                                type="button"
                                disabled={savingAction === item.id}
                                onClick={() => void handleConfirmReturned(item.id)}
                                className="font-label text-label-md text-primary hover:underline disabled:opacity-60 whitespace-nowrap"
                              >
                                Confirm Returned
                              </button>
                            )}
                            {item.type === 'found' && item.status === 'claim_approved' && (
                              <button
                                type="button"
                                onClick={() => navigate('/messages')}
                                className="font-label text-label-md text-primary hover:underline whitespace-nowrap"
                              >
                                Enter PIN in Chat
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => navigate(`/items/${item.ticketId}`)}
                              className="font-label text-label-md text-primary hover:underline whitespace-nowrap"
                            >
                              View
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </main>
      </div>

      {/* Update Custody to Lost & Found Desk Modal */}
      {custodyTarget && (
        <div
          className="fixed inset-0 z-50 bg-scrim/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="custody-modal-title"
        >
          <div className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="custody-modal-title" className="font-headline text-headline-sm text-on-surface">
                Surrendered to Lost &amp; Found Desk
              </h2>
              <button
                type="button"
                onClick={() => setCustodyTarget(null)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-full hover:bg-surface-muted flex items-center justify-center text-on-surface-muted"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <p className="font-body text-body-md text-on-surface-muted">
              Update custody for{' '}
              <strong>
                {custodyTarget.title} ({custodyTarget.ticketId})
              </strong>{' '}
              with desk location, drop-off timestamp, and handover notes.
            </p>
            <RequiredLegend />
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">
                Campus Drop-off Point
                <RequiredMark />
              </span>
              <select
                required
                value={deskLocation}
                onChange={(e) => setDeskLocation(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface"
              >
                {DESK_LOCATIONS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">
                Drop-off Timestamp <span className="font-body text-body-sm text-on-surface-muted">(optional)</span>
              </span>
              <input
                type="text"
                value={dropOffTime}
                onChange={(e) => setDropOffTime(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface"
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">
                Handover Notes <span className="font-body text-body-sm text-on-surface-muted">(optional)</span>
              </span>
              <textarea
                rows={2}
                value={handoverNotes}
                onChange={(e) => setHandoverNotes(e.target.value)}
                placeholder="e.g., Left at the Lost & Found Desk with the desk attendant."
                className="w-full p-3 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCustodyTarget(null)}
                className="px-4 py-2 rounded border border-outline-variant font-label text-label-lg text-on-surface"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingAction === custodyTarget.id}
                onClick={() => void handleSaveSurrender()}
                className="px-4 py-2 rounded bg-primary text-on-primary font-label text-label-lg disabled:opacity-60"
              >
                Save Custody Update
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
