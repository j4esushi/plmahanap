import { LegalLinks } from '../components/LegalLinks.tsx';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  BadgeCheck,
  Building2,
  Calendar,
  Camera,
  Flag,
  Info,
  Lock,
  MapPin,
  MessageSquare,
  PackageCheck,
  PackagePlus,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { apiFetch, formatDateTime } from '../api/client.ts';
import { PortalNavbar } from '../components/PortalNavbar.tsx';
import { ReportFoundMatchModal } from '../components/ReportFoundMatchModal.tsx';
import { VerifyOwnershipModal } from '../components/VerifyOwnershipModal.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { getBuildingByCodeOrName, getDistinctLandmark, hasExactPin, getDisplayFloor } from '../shared/domain.ts';
import { isItemActiveStatus, type PublicItemDTO } from '../shared/filters.ts';

interface ItemDetailsPageProps {
  ticketOrId: string;
}

export function ItemDetailsPage({ ticketOrId }: ItemDetailsPageProps) {
  const { user, refreshMe } = useAuth();
  const { navigate } = useRouter();

  const [item, setItem] = useState<PublicItemDTO | null>(null);
  const [similarItems, setSimilarItems] = useState<PublicItemDTO[]>([]);
  const [viewerClaim, setViewerClaim] = useState<{
    id: string;
    claimCode: string;
    kind: string;
    status: string;
    handoverPin: string | null;
  } | null>(null);
  const [viewerThreadId, setViewerThreadId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [verifyOpen, setVerifyOpen] = useState(false);
  const [foundMatchOpen, setFoundMatchOpen] = useState(false);
  const [deskInfoOpen, setDeskInfoOpen] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [pickupBusy, setPickupBusy] = useState(false);

  const loadItem = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        item: PublicItemDTO;
        similarItems: PublicItemDTO[];
        viewerClaim: typeof viewerClaim;
        viewerThreadId: string | null;
      }>(`/api/items/${encodeURIComponent(ticketOrId)}`);
      setItem(res.item);
      setSimilarItems((res.similarItems || []).filter((s) => isItemActiveStatus(s.status)));
      setViewerClaim(res.viewerClaim);
      setViewerThreadId(res.viewerThreadId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load item details.');
    } finally {
      setLoading(false);
    }
  }, [ticketOrId]);

  useEffect(() => {
    void loadItem();
  }, [loadItem]);

  // Keep "Possible matches & nearby items" current: an item resolved elsewhere (returned or
  // closed) drops out within a minute, or as soon as this tab is focused again, with no reload.
  useEffect(() => {
    let cancelled = false;
    const refreshNearby = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await apiFetch<{ similarItems: PublicItemDTO[] }>(`/api/items/${encodeURIComponent(ticketOrId)}`);
        if (!cancelled) setSimilarItems((res.similarItems || []).filter((s) => isItemActiveStatus(s.status)));
      } catch {
        // A failed background refresh keeps the current list; the next one tries again.
      }
    };
    const timer = window.setInterval(() => void refreshNearby(), 60_000);
    const onVisible = () => void refreshNearby();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [ticketOrId]);

  const itemTitle = item ? `${item.title} (${item.ticketId})` : null;
  useEffect(() => {
    if (itemTitle) document.title = `${itemTitle} · PLMahanap`;
  }, [itemTitle]);

  const handleDeskPickup = async () => {
    if (!item) return;
    if (!user) {
      navigate('/login');
      return;
    }
    setPickupBusy(true);
    setActionMessage(null);
    try {
      const res = await apiFetch<{ item: PublicItemDTO }>(`/api/items/${item.id}/desk-pickup`, {
        method: 'POST',
      });
      setItem(res.item);
      await refreshMe();
      setActionMessage('Marked as picked up from the Lost & Found Desk.');
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Unable to confirm pickup.');
    } finally {
      setPickupBusy(false);
    }
  };

  const handleFlagListing = async () => {
    if (!item) return;
    if (!user) {
      navigate('/login');
      return;
    }
    try {
      const res = await apiFetch<{ reportCode: string }>(`/api/items/${item.id}/flag`, {
        method: 'POST',
        body: JSON.stringify({
          reason: 'Flagged Listing',
          notes: `Flagged ${item.ticketId} from item details page for moderator review.`,
        }),
      });
      setActionMessage(`Listing flagged for moderators (${res.reportCode}).`);
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Could not flag listing.');
    }
  };

  const handleModeratorArchive = async () => {
    if (!item) return;
    const reason = window.prompt(
      `Archive ${item.ticketId}? It will be hidden from Browse and open claims will be closed.\n\nOptional reason for the poster:`,
      ''
    );
    if (reason === null) return;
    try {
      await apiFetch(`/api/admin/items/${item.id}/archive`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      setActionMessage(`${item.ticketId} archived. Only the poster and moderators can see it now.`);
      await loadItem();
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Could not archive listing.');
    }
  };

  const handleModeratorRestore = async () => {
    if (!item) return;
    try {
      await apiFetch(`/api/admin/items/${item.id}/restore`, { method: 'POST' });
      setActionMessage(`${item.ticketId} restored and visible on Browse again.`);
      await loadItem();
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Could not restore listing.');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col bg-background text-on-background">
        <PortalNavbar />
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="h-96 rounded-xl bg-surface border border-outline-variant animate-pulse" />
        </main>
      </div>
    );
  }

  if (error || !item) {
    return (
      <div className="min-h-screen flex flex-col bg-background text-on-background">
        <PortalNavbar />
        <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-16 text-center space-y-4">
          <h1 className="font-headline text-headline-md text-on-surface">Item Report Not Found</h1>
          <p className="font-body text-body-md text-on-surface-muted">{error || 'This ticket does not exist.'}</p>
          <button
            type="button"
            onClick={() => navigate('/browse')}
            className="px-5 py-2.5 rounded bg-primary text-on-primary font-label text-label-lg"
          >
            Back to Browse Feed
          </button>
        </main>
      </div>
    );
  }

  const isLocked =
    item.status === 'claim_approved' ||
    item.status === 'returned' ||
    item.status === 'closed' ||
    item.status === 'archived';
  const isOwnPost = Boolean(user && user.id === item.userId);

  const getStatusPill = () => {
    if (item.status === 'archived') {
      return { cls: 'bg-surface-muted text-on-surface-muted', dot: 'bg-on-surface-muted', text: 'Archived' };
    }
    if (item.status === 'returned' || item.status === 'closed') {
      return { cls: 'bg-returned-container text-on-returned-container', dot: 'bg-returned', text: 'Returned' };
    }
    if (item.status === 'claim_approved') {
      return {
        cls: 'bg-accent-container text-on-accent-container',
        dot: 'bg-accent',
        text: 'Approved · Awaiting Item Turnover',
      };
    }
    if (item.status === 'verification_pending') {
      return {
        cls: 'bg-review-container text-on-review-container',
        dot: 'bg-review',
        text: 'Verification Pending',
      };
    }
    if (item.type === 'lost') {
      return { cls: 'bg-lost-container text-on-lost-container', dot: 'bg-lost', text: 'Missing · Lost' };
    }
    return { cls: 'bg-found-container text-on-found-container', dot: 'bg-found', text: 'Unclaimed · Found' };
  };

  const pill = getStatusPill();

  return (
    <div className="min-h-screen flex flex-col bg-background text-on-background">
      <PortalNavbar />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <a
            href="/browse"
            onClick={(e) => {
              e.preventDefault();
              navigate('/browse');
            }}
            className="inline-flex items-center gap-2 font-label text-label-lg text-primary hover:underline"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Browse Feed</span>
          </a>

          <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
            <span className="font-mono text-mono-sm text-on-surface-muted">Ticket: {item.ticketId}</span>
            {user && !isOwnPost && (
              <button
                type="button"
                onClick={handleFlagListing}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-outline-variant bg-surface text-on-surface-muted hover:text-lost font-label text-label-sm"
              >
                <Flag className="w-3.5 h-3.5" /> Flag Listing
              </button>
            )}
            {user?.role === 'moderator' && item.status !== 'archived' && item.status !== 'returned' && (
              <button
                type="button"
                onClick={() => void handleModeratorArchive()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-lost/40 bg-surface text-lost hover:bg-lost-container font-label text-label-sm"
              >
                Archive listing
              </button>
            )}
            {user?.role === 'moderator' && item.status === 'archived' && (
              <button
                type="button"
                onClick={() => void handleModeratorRestore()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-outline-variant bg-surface text-found hover:bg-found-container font-label text-label-sm"
              >
                Restore listing
              </button>
            )}
          </div>
        </div>

        {actionMessage && (
          <div className="rounded-xl border border-primary/20 bg-primary-container px-4 py-3 font-body text-body-md text-primary">
            {actionMessage}
          </div>
        )}

        {isLocked && (
          <div className="rounded-xl border border-outline-variant bg-surface p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="w-9 h-9 rounded-full bg-accent-container text-on-accent-container flex items-center justify-center shrink-0">
                <Lock className="w-4 h-4" />
              </span>
              <div>
                <p className="font-title text-title-md text-on-surface">
                  {item.status === 'archived'
                    ? 'Archived Listing'
                    : item.status === 'returned' || item.status === 'closed'
                      ? 'Returned to Owner'
                      : 'Approved · Awaiting Item Turnover'}
                </p>
                <p className="font-body text-body-sm text-on-surface-muted">
                  {item.status === 'archived'
                    ? 'This listing has been archived. Claims and verification chat actions are closed.'
                    : item.status === 'returned' || item.status === 'closed'
                      ? item.purgePhotoAt && !Number.isNaN(Date.parse(item.purgePhotoAt))
                        ? `This ticket is closed. Uploaded photos are scheduled for permanent purge on ${new Date(item.purgePhotoAt).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' })}.`
                        : 'This ticket is closed. Uploaded photos are permanently purged 7 days after the item is returned.'
                      : 'New claims are locked while the verified owner and finder complete the campus handover.'}
                </p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full bg-accent-container text-on-accent-container font-label text-label-sm shrink-0">
              {item.status === 'archived'
                ? 'Archived'
                : item.status === 'returned' || item.status === 'closed'
                  ? 'Returned'
                  : 'Read-Only'}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left: Photo & Campus Map */}
          <div className="lg:col-span-6 space-y-6">
            <div className="bg-surface rounded-xl border border-outline-variant p-4">
              <div className="relative aspect-[4/3] rounded-lg overflow-hidden bg-surface-muted">
                {item.photoUrl ? (
                  <img
                    src={item.photoUrl}
                    alt={item.title}
                    className={`w-full h-full object-cover ${item.photoBlurredForViewer ? 'blur-md scale-105' : ''}`}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-on-surface-muted font-body text-body-md">
                    {item.status === 'returned' ? 'Photo purged (7 days post-return)' : 'No photo uploaded by reporter'}
                  </div>
                )}
                <span className="absolute bottom-3 left-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface text-primary border border-outline-variant font-label text-label-sm">
                  <BadgeCheck className="w-3.5 h-3.5 text-found" />
                  {item.photoBlurredForViewer
                    ? user?.isVerified
                      ? 'Privacy Masked · Protected for owner & moderators'
                      : 'Privacy Masked · Sign in with a verified account to unblur'
                    : user
                      ? 'Full Photo · Signed in with a verified account'
                      : 'Public Campus Report'}
                </span>
              </div>
              <div className="mt-4 flex items-center justify-between text-body-sm text-on-surface-muted">
                <span className="flex items-center gap-1.5">
                  <Camera className="w-4 h-4" /> Uploaded by {item.reporterNickname}
                </span>
                <span>Verified Campus Report</span>
              </div>
            </div>

            <div className="bg-surface rounded-xl border border-outline-variant p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-primary" />
                  <h2 className="font-title text-title-md text-on-surface">Pinned PLM Location</h2>
                </div>
                <span className="font-mono text-mono-sm text-primary">
                  {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}
                  {getDisplayFloor(item.building, item.floor) ? ` • ${getDisplayFloor(item.building, item.floor)}` : ''}{getDistinctLandmark(item.building, item.landmark) ? ` • ${getDistinctLandmark(item.building, item.landmark)}` : ''}
                </span>
              </div>
              <div className="relative rounded-lg border border-outline-variant bg-surface-muted overflow-hidden">
                <img
                  src="/assets/aistudio/plm_campus_map_68568718.jpeg"
                  alt={`PLM Intramuros Campus Map showing pin at ${item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}`}
                  className="w-full h-auto block"
                />
                {hasExactPin(item) ? (
                <div
                  style={{ left: `${item.pinX}%`, top: `${item.pinY}%` }}
                  className="absolute -translate-x-1/2 -translate-y-full pointer-events-none flex flex-col items-center"
                >
                  <span className="mb-1 px-2 py-0.5 rounded bg-primary text-on-primary font-label text-label-sm whitespace-nowrap">
                    {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}
                    {getDisplayFloor(item.building, item.floor) ? ` · ${getDisplayFloor(item.building, item.floor)}` : ''}
                  </span>
                  <span className="w-7 h-7 rounded-full bg-accent border-2 border-primary text-on-accent flex items-center justify-center">
                    <MapPin className="w-3.5 h-3.5" />
                  </span>
                </div>
                ) : (
                  <p className="absolute inset-x-3 bottom-3 rounded bg-surface/95 border border-outline-variant px-3 py-2 font-body text-body-sm text-on-surface">
                    No exact map pin. Location described as: <strong>{item.landmark}</strong>
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Right: Information & Context-Aware Actions */}
          <div className="lg:col-span-6 space-y-6">
            <div className="bg-surface rounded-xl border border-outline-variant p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-label text-label-sm ${pill.cls}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${pill.dot}`} />
                    {pill.text}
                  </span>
                  {item.type === 'found' && item.custody && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary text-on-primary font-label text-label-sm">
                      {item.custody === 'surrendered' ? 'Surrendered at Lost & Found Desk' : 'With Finder (Student)'}
                    </span>
                  )}
                </div>
                <span className="px-3 py-1 rounded-full bg-surface-muted text-on-surface-muted font-label text-label-sm">
                  {item.categoryLabel ?? item.category}
                </span>
              </div>

              <div>
                <h1 className="font-headline text-headline-lg-mobile sm:text-headline-lg text-on-surface">
                  {item.title}
                </h1>
                {item.idNameMask && (
                  <p className="mt-1 font-mono text-mono-sm text-primary">
                    Masked ID Name: <strong>{item.idNameMask}</strong>
                  </p>
                )}
                <p className="font-body text-body-lg text-on-surface-muted mt-2 text-pretty">{item.description}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-outline-variant">
                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-md bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
                    <MapPin className="w-4 h-4" />
                  </span>
                  <div>
                    <span className="font-label text-label-sm text-on-surface-muted block">Campus Location</span>
                    <span className="font-title text-title-md text-on-surface">
                      {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}
                      {getDisplayFloor(item.building, item.floor) ? ` • ${getDisplayFloor(item.building, item.floor)}` : ''}{getDistinctLandmark(item.building, item.landmark) ? ` • ${getDistinctLandmark(item.building, item.landmark)}` : ''}
                    </span>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-md bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
                    <Calendar className="w-4 h-4" />
                  </span>
                  <div>
                    <span className="font-label text-label-sm text-on-surface-muted block">Date Reported</span>
                    <span className="font-title text-title-md text-on-surface">{formatDateTime(item.eventAt)}</span>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-md bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
                    <Building2 className="w-4 h-4" />
                  </span>
                  <div>
                    <span className="font-label text-label-sm text-on-surface-muted block">Custody &amp; Drop-off</span>
                    <span className="font-title text-title-md text-on-surface">
                      {item.type === 'lost'
                        ? 'Reported missing by owner'
                        : item.custody === 'surrendered'
                          ? item.deskLocation || 'Lost & Found Desk'
                          : 'With Finder · Verification required'}
                    </span>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-md bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
                    <UserCheck className="w-4 h-4" />
                  </span>
                  <div>
                    <span className="font-label text-label-sm text-on-surface-muted block">Reported By</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-title text-title-md text-on-surface">{item.reporterNickname}</span>
                      {item.reporterVerified && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-found-container text-on-found-container font-label text-label-sm">
                          Verified • {item.reporterCollege}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Context-Aware Action Panel */}
              {isLocked ? (
                <div className="pt-4 border-t border-outline-variant space-y-3">
                  <button
                    type="button"
                    disabled
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-surface-muted text-on-surface-muted border border-outline-variant font-label text-label-lg cursor-not-allowed"
                  >
                    <Lock className="w-4 h-4" />
                    <span>
                      {item.status === 'archived'
                        ? 'Archived Listing • Claim & Chat Actions Disabled'
                        : item.status === 'returned' || item.status === 'closed'
                          ? 'Item Returned • Claim & Chat Actions Disabled'
                          : 'Approved · Awaiting Item Turnover'}
                    </span>
                  </button>
                  {(item.pickedUpByLabel || item.purgePhotoAt) && (
                    <div className="rounded-lg border border-outline-variant bg-surface-muted p-3 space-y-1">
                      <span className="font-label text-label-sm text-primary uppercase tracking-wider">
                        Custody &amp; Handover Log
                      </span>
                      {item.pickedUpByLabel && (
                        <p className="font-body text-body-sm text-on-surface">
                          Handed over to <span className="font-mono font-medium text-primary">{item.pickedUpByLabel}</span>
                          {item.pickedUpAt ? ` · ${formatDateTime(item.pickedUpAt)}` : ''}
                        </p>
                      )}
                      {item.purgePhotoAt && (
                        <p className="font-body text-body-sm text-on-surface-muted">
                          Uploaded photos scheduled for permanent deletion on {formatDateTime(item.purgePhotoAt)} (7 days post-return).
                        </p>
                      )}
                    </div>
                  )}
                  {viewerThreadId && item.status === 'claim_approved' && (
                    <button
                      type="button"
                      onClick={() => navigate(`/messages?thread=${viewerThreadId}`)}
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded border border-outline-variant bg-surface text-primary hover:bg-surface-muted font-label text-label-lg"
                    >
                      <MessageSquare className="w-4 h-4" /> Open Verification Chat
                    </button>
                  )}
                  {viewerThreadId && (item.status === 'returned' || item.status === 'closed') && (
                    <button
                      type="button"
                      disabled
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded border border-outline-variant bg-surface-muted text-on-surface-muted font-label text-label-lg cursor-not-allowed"
                    >
                      <MessageSquare className="w-4 h-4" /> Verification Chat Closed (Returned)
                    </button>
                  )}
                </div>
              ) : item.type === 'found' && item.custody === 'surrendered' ? (
                <div className="pt-4 border-t border-outline-variant space-y-3">
                  <div className="rounded-lg bg-primary-container/50 border border-primary/20 p-3.5 flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                    <div className="space-y-1 font-body text-body-sm text-on-surface">
                      <p>
                        <strong>Drop-off Confirmation:</strong> Turned over to{' '}
                        <span className="font-medium">{item.deskLocation || 'Lost & Found Desk'}</span>. No finder chat
                        required—retrieve with your PLM ID and close the ticket below.
                      </p>
                      {item.handoverNotes && (
                        <p className="text-on-surface-muted">
                          <strong>Finder&apos;s handover notes:</strong> &ldquo;{item.handoverNotes}&rdquo;
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <button
                      type="button"
                      disabled={pickupBusy}
                      onClick={handleDeskPickup}
                      className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-found text-on-found hover:opacity-90 transition-opacity font-label text-label-lg disabled:opacity-60"
                    >
                      <PackageCheck className="w-4 h-4" />
                      <span>
                        {pickupBusy ? 'Confirming...' : 'Mark as Picked Up from Lost & Found Desk'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeskInfoOpen(true)}
                      className="px-4 py-3 rounded border border-outline-variant bg-surface text-primary hover:bg-surface-muted font-label text-label-md"
                    >
                      Desk Hours
                    </button>
                  </div>
                </div>
              ) : item.type === 'found' && item.custody === 'with_finder' ? (
                <div className="pt-4 border-t border-outline-variant space-y-2.5">
                  {viewerClaim ? (
                    <div className="space-y-2.5">
                      <div className="rounded-lg border border-primary/20 bg-primary-container/40 p-3.5 font-body text-body-sm text-primary">
                        Your verification claim ({viewerClaim.claimCode}) status:{' '}
                        <strong className="uppercase">{viewerClaim.status}</strong>.
                      </div>
                      {viewerThreadId && (
                        <button
                          type="button"
                          onClick={() => navigate(`/messages?thread=${viewerThreadId}`)}
                          className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg"
                        >
                          <MessageSquare className="w-4 h-4" />
                          <span>Open Verification Chat</span>
                        </button>
                      )}
                    </div>
                  ) : isOwnPost ? (
                    <button
                      type="button"
                      onClick={() => navigate('/my-reports')}
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded border border-outline-variant bg-surface text-primary hover:bg-surface-muted font-label text-label-lg"
                    >
                      Manage Your Report in My Reports
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          if (!user) {
                            navigate('/login');
                            return;
                          }
                          setVerifyOpen(true);
                        }}
                        className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-primary text-on-primary hover:bg-primary-hover transition-colors duration-state-change font-label text-label-lg"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>Verify Ownership to Unlock Chat</span>
                      </button>
                      <p className="font-body text-body-sm text-on-surface-muted text-center">
                        1 verification attempt allowed per item. Direct messaging unlocks only after you answer the
                        finder&apos;s hidden question.
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <div className="pt-4 border-t border-outline-variant space-y-2.5">
                  {isOwnPost ? (
                    <button
                      type="button"
                      onClick={() => navigate('/my-reports')}
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded border border-outline-variant bg-surface text-primary hover:bg-surface-muted font-label text-label-lg"
                    >
                      Manage Lost Post in My Reports
                    </button>
                  ) : viewerClaim && (viewerClaim.status === 'pending' || viewerClaim.status === 'approved') ? (
                    <div className="space-y-2.5">
                      <div className="rounded-lg border border-primary/20 bg-primary-container/40 p-3.5 font-body text-body-sm text-primary">
                        Your found-match report ({viewerClaim.claimCode}) status:{' '}
                        <strong className="uppercase">{viewerClaim.status}</strong>.
                      </div>
                      {viewerThreadId && (
                        <button
                          type="button"
                          onClick={() => navigate(`/messages?thread=${viewerThreadId}`)}
                          className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg"
                        >
                          <MessageSquare className="w-4 h-4" />
                          <span>Open Verification Chat</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          if (!user) {
                            navigate('/login');
                            return;
                          }
                          setFoundMatchOpen(true);
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-accent text-on-accent hover:opacity-90 transition-opacity duration-state-change font-label text-label-lg"
                      >
                        <PackagePlus className="w-4 h-4" />
                        <span>I Found This Item</span>
                      </button>
                      {viewerThreadId && (
                        <button
                          type="button"
                          onClick={() => navigate(`/messages?thread=${viewerThreadId}`)}
                          className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded border border-outline-variant bg-surface text-primary hover:bg-surface-muted transition-colors font-label text-label-lg"
                        >
                          <MessageSquare className="w-4 h-4" />
                          <span>Message Owner</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="bg-accent-container rounded-lg p-4 border border-accent/40 flex items-start gap-3">
              <Info className="w-5 h-5 text-on-accent-container shrink-0 mt-0.5" />
              <p className="font-body text-body-sm text-on-accent-container">
                <strong>Handover guidance:</strong> For items surrendered to the Lost &amp; Found Desk, bring your PLM ID
                to claim. For items with a finder, verify ownership first before arranging a campus meetup.
              </p>
            </div>
          </div>
        </div>

        {/* Similar & Nearby Items */}
        {similarItems.length > 0 && (
          <section className="pt-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-headline text-headline-sm text-on-surface">Possible matches &amp; nearby items</h2>
                <p className="font-body text-body-sm text-on-surface-muted">
                  {item.type === 'lost' ? 'Found' : 'Lost'} reports that look similar first, then other recent items around{' '}
                  {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}.
                </p>
              </div>
              <a
                href="/browse"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/browse');
                }}
                className="font-label text-label-md text-primary hover:underline"
              >
                View all items →
              </a>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {similarItems.map((sim) => (
                <a
                  key={sim.id}
                  href={`/items/${sim.ticketId}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/items/${sim.ticketId}`);
                  }}
                  className="bg-surface rounded-lg border border-outline-variant overflow-hidden hover:border-primary transition-colors flex flex-col"
                >
                  <div className="aspect-[4/3] bg-surface-muted overflow-hidden">
                    {sim.photoUrl && (
                      <img
                        src={sim.photoUrl}
                        alt={sim.title}
                        className={`w-full h-full object-cover ${sim.photoBlurredForViewer ? 'blur-sm scale-105' : ''}`}
                      />
                    )}
                  </div>
                  <div className="p-4 space-y-1">
                    <span className="font-label text-label-sm text-on-surface-muted uppercase tracking-wider">
                      {sim.categoryLabel ?? sim.category}
                    </span>
                    <h3 className="font-title text-title-md text-on-surface truncate">{sim.title}</h3>
                    <p className="font-body text-body-sm text-on-surface-muted truncate">
                      {sim.buildingLabel || getBuildingByCodeOrName(sim.building).selectLabel}{getDistinctLandmark(sim.building, sim.landmark) ? ` • ${getDistinctLandmark(sim.building, sim.landmark)}` : ''}
                    </p>
                  </div>
                </a>
              ))}
            </div>
          </section>
        )}
      </main>

      <footer className="bg-brand text-on-brand mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex flex-col items-center sm:items-start gap-1">
            <p className="font-body text-body-sm opacity-85">
              PLMahanap is an independent student-built platform and is not officially affiliated with Pamantasan ng Lungsod ng Maynila (PLM).
            </p>
            <LegalLinks className="text-accent" />
          </div>
          <a
            href="/browse"
            onClick={(e) => {
              e.preventDefault();
              navigate('/browse');
            }}
            className="font-label text-label-md text-accent hover:underline shrink-0"
          >
            Browse All Found Items →
          </a>
        </div>
      </footer>

      <VerifyOwnershipModal
        open={verifyOpen}
        item={item}
        onClose={() => setVerifyOpen(false)}
        onSubmitted={(threadId) => {
          setVerifyOpen(false);
          navigate(`/messages?thread=${threadId}`);
        }}
      />

      <ReportFoundMatchModal
        open={foundMatchOpen}
        item={item}
        onClose={() => setFoundMatchOpen(false)}
        onSubmitted={(threadId) => {
          setFoundMatchOpen(false);
          navigate(`/messages?thread=${threadId}`);
        }}
      />

      {deskInfoOpen && (
        <div
          className="fixed inset-0 z-50 bg-scrim/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="contact-modal-title"
        >
          <div className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="contact-modal-title" className="font-headline text-headline-sm text-on-surface">
                Campus Lost &amp; Found Desk Info
              </h2>
              <button
                type="button"
                onClick={() => setDeskInfoOpen(false)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-full hover:bg-surface-muted flex items-center justify-center text-on-surface-muted"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-surface-muted rounded-lg p-4 space-y-1.5 text-body-md">
              <p className="font-title text-title-md text-on-surface">
                {item.deskLocation || 'Lost & Found Desk'}
              </p>
              <p className="text-on-surface-muted">
                Present your valid PLM Student ID and approved ticket details at pickup.
              </p>
              <p className="font-mono text-mono-sm text-primary">Mon–Fri · 8:00 AM – 5:00 PM</p>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setDeskInfoOpen(false)}
                className="px-4 py-2 rounded bg-primary text-on-primary font-label text-label-lg"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
