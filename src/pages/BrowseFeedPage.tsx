import { LegalLinks } from '../components/LegalLinks.tsx';
import React, { useEffect, useState } from 'react';
import { ArrowRight, Calendar, EyeOff, MapPin, PlusCircle, Search, SearchX } from 'lucide-react';
import { apiFetch, formatShortDate } from '../api/client.ts';
import { PortalNavbar } from '../components/PortalNavbar.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { ITEM_CATEGORIES, PLM_BUILDINGS, getBuildingByCodeOrName, getDistinctLandmark, getDisplayFloor } from '../shared/domain.ts';
import type { PublicItemDTO } from '../shared/filters.ts';
import { formatAutoArchiveCountdown } from '../shared/masking.ts';

const PAGE_SIZE = 24;

interface ItemsPage {
  items: PublicItemDTO[];
  matchCount: number;
  hasMore: boolean;
}

export function BrowseFeedPage() {
  const { navigate, getParam } = useRouter();
  const { user } = useAuth();

  const [items, setItems] = useState<PublicItemDTO[]>([]);
  const [matchCount, setMatchCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [activeType, setActiveType] = useState<'all' | 'found' | 'lost'>(() => {
    const t = getParam('type');
    return t === 'found' || t === 'lost' ? t : 'all';
  });
  const [activeStatus, setActiveStatus] = useState<'active' | 'returned'>('active');
  const [activeCat, setActiveCat] = useState<string>(() => getParam('cat') || 'all');
  const [building, setBuilding] = useState<string>(() => getParam('building') || 'all');
  const [custody, setCustody] = useState<'all' | 'With Finder' | 'Surrendered'>('all');
  const [searchQuery, setSearchQuery] = useState<string>(() => getParam('q') || '');

  // Debounce typing so each keystroke doesn't hit the server.
  const [debouncedQuery, setDebouncedQuery] = useState(searchQuery);
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchQuery.trim()), 300);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  const buildQuery = (offset: number, limit = PAGE_SIZE) => {
    const params = new URLSearchParams({
      type: activeType,
      status: activeStatus,
      category: activeCat,
      building,
      custody,
      limit: String(limit),
      offset: String(offset),
    });
    if (debouncedQuery) params.set('q', debouncedQuery);
    return `/api/items?${params.toString()}`;
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    apiFetch<ItemsPage>(buildQuery(0))
      .then((res) => {
        if (!active) return;
        setItems(res.items);
        setMatchCount(res.matchCount);
        setHasMore(res.hasMore);
      })
      .catch((err) => {
        if (active) setLoadError(err instanceof Error ? err.message : 'Unable to load campus items right now.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // buildQuery only reads the filter values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadNonce, activeType, activeStatus, activeCat, building, custody, debouncedQuery]);

  // Items resolved while this page is open (returned or closed) leave the Active list on the
  // next background refresh: every minute while visible, and whenever the tab regains focus.
  const loadedCount = items.length;
  useEffect(() => {
    if (activeStatus !== 'active' || loading) return;
    let cancelled = false;
    const refresh = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const limit = Math.min(60, Math.max(PAGE_SIZE, loadedCount));
        const res = await apiFetch<ItemsPage>(buildQuery(0, limit));
        if (cancelled) return;
        setItems((prev) => {
          const fresh = new Set(res.items.map((i) => i.id));
          // Rows beyond the refreshed window are kept unless they just reappeared inside it.
          return [...res.items, ...prev.slice(limit).filter((i) => !fresh.has(i.id))];
        });
        setMatchCount(res.matchCount);
        if (loadedCount <= limit) setHasMore(res.hasMore);
      } catch {
        // Keep the current list; the next refresh tries again.
      }
    };
    const timer = window.setInterval(() => void refresh(), 60_000);
    const onVisible = () => void refresh();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    // buildQuery only reads the filter values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStatus, loading, loadedCount, activeType, activeCat, building, custody, debouncedQuery]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const res = await apiFetch<ItemsPage>(buildQuery(items.length));
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.id));
        return [...prev, ...res.items.filter((i) => !seen.has(i.id))];
      });
      setMatchCount(res.matchCount);
      setHasMore(res.hasMore);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load more items.');
    } finally {
      setLoadingMore(false);
    }
  };

  const filtered = items;

  const hasFilters =
    searchQuery.trim() !== '' ||
    building !== 'all' ||
    custody !== 'all' ||
    activeType !== 'all' ||
    activeCat !== 'all';

  const resetFilters = () => {
    setSearchQuery('');
    setBuilding('all');
    setCustody('all');
    setActiveType('all');
    setActiveStatus('active');
    setActiveCat('all');
  };

  const getStatusBadge = (item: PublicItemDTO) => {
    if (item.status === 'returned' || item.status === 'closed') {
      return { text: 'Returned', cls: 'bg-returned-container text-on-returned-container' };
    }
    if (item.status === 'claim_approved') {
      return { text: 'Approved · Awaiting Turnover', cls: 'bg-accent-container text-on-accent-container' };
    }
    if (item.status === 'verification_pending') {
      return { text: 'Verification Pending', cls: 'bg-review-container text-on-review-container' };
    }
    if (item.type === 'found') {
      return { text: 'Found', cls: 'bg-found-container text-on-found-container' };
    }
    return { text: 'Lost', cls: 'bg-lost-container text-on-lost-container' };
  };

  return (
    <div className="min-h-screen flex flex-col bg-background text-on-background">
      <PortalNavbar />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="font-headline text-headline-lg-mobile sm:text-headline-lg text-on-surface">
              Campus Browse Feed
            </h1>
            <p className="font-body text-body-md text-on-surface-muted">
              Search active lost and found reports across PLM Intramuros buildings.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div role="group" aria-label="Filter by post type" className="inline-flex p-1 rounded-lg bg-surface border border-outline-variant">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'found', label: 'Found Items' },
                  { id: 'lost', label: 'Lost Items' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveType(t.id)}
                  className={
                    activeType === t.id
                      ? 'px-3.5 py-1.5 rounded bg-primary text-on-primary font-label text-label-md'
                      : 'px-3.5 py-1.5 rounded text-on-surface-muted hover:text-primary font-label text-label-md'
                  }
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div role="group" aria-label="Filter by status" className="inline-flex p-1 rounded-lg bg-surface border border-outline-variant">
              {(
                [
                  { id: 'active', label: 'Active' },
                  { id: 'returned', label: 'Returned' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setActiveStatus(s.id)}
                  className={
                    activeStatus === s.id
                      ? 'px-3.5 py-1.5 rounded bg-accent text-on-accent font-label text-label-md'
                      : 'px-3.5 py-1.5 rounded text-on-surface-muted hover:text-primary font-label text-label-md'
                  }
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Search, Building & Custody Filter Bar */}
        <div className="bg-surface rounded-lg border border-outline-variant p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            <div className="md:col-span-5 relative flex items-center">
              <Search className="w-4 h-4 text-on-surface-muted absolute left-3.5 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search item, landmark, or ticket ID (PLM-FND / PLM-LST)..."
                className="w-full pl-10 pr-3 py-2 rounded bg-surface-muted border-0 text-body-md text-on-surface placeholder:text-on-surface-muted focus:ring-2 focus:ring-primary"
              />
            </div>

            <div className="md:col-span-3">
              <select
                value={building}
                onChange={(e) => setBuilding(e.target.value)}
                aria-label="Filter by PLM building"
                className="w-full px-3 py-2 rounded bg-surface-muted border-0 text-body-md text-on-surface focus:ring-2 focus:ring-primary"
              >
                <option value="all">All PLM Buildings</option>
                {PLM_BUILDINGS.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.selectLabel}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <select
                value={custody}
                onChange={(e) => setCustody(e.target.value as 'all' | 'With Finder' | 'Surrendered')}
                aria-label="Filter by custody status"
                className="w-full px-3 py-2 rounded bg-surface-muted border-0 text-body-md text-on-surface focus:ring-2 focus:ring-primary"
              >
                <option value="all">All Custody Status</option>
                <option value="With Finder">With Finder</option>
                <option value="Surrendered">Surrendered to Lost &amp; Found Desk</option>
              </select>
            </div>

            <div className="md:col-span-1 flex justify-end">
              <button
                type="button"
                onClick={resetFilters}
                className="px-3 py-2 rounded text-primary hover:bg-surface-muted font-label text-label-md"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-outline-variant">
            <span className="font-label text-label-sm text-on-surface-muted mr-1">Category:</span>
            <button
              type="button"
              onClick={() => setActiveCat('all')}
              className={
                activeCat === 'all'
                  ? 'px-3 py-1 rounded-full bg-primary text-on-primary font-label text-label-sm'
                  : 'px-3 py-1 rounded-full bg-surface-muted text-on-surface-muted hover:text-primary font-label text-label-sm'
              }
            >
              All
            </button>
            {ITEM_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCat(cat)}
                className={
                  activeCat === cat
                    ? 'px-3 py-1 rounded-full bg-primary text-on-primary font-label text-label-sm'
                    : 'px-3 py-1 rounded-full bg-surface-muted text-on-surface-muted hover:text-primary font-label text-label-sm'
                }
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <p className="font-body text-body-md text-on-surface-muted">
          {loading
            ? 'Loading listings…'
            : `Showing ${filtered.length} of ${matchCount} ${activeStatus} listing${matchCount === 1 ? '' : 's'}`}
        </p>

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <div key={n} className="h-80 bg-surface rounded-lg border border-outline-variant animate-pulse" />
            ))}
          </div>
        ) : loadError ? (
          <div className="bg-surface rounded-xl border border-lost/30 p-8 text-center max-w-lg mx-auto space-y-3">
            <h3 className="font-headline text-headline-sm text-on-surface">Unable to load listings</h3>
            <p className="font-body text-body-md text-on-lost-container">{loadError}</p>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="px-5 py-2.5 rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-hover"
            >
              Try Again
            </button>
          </div>
        ) : filtered.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 items-stretch">
            {filtered.map((item) => {
              const badge = getStatusBadge(item);
              const isOwnPost = Boolean(user && item.userId === user.id);
              // The person who reported a lost item can never report finding it themselves.
              const ctaText = isOwnPost
                ? 'View My Report'
                : item.type === 'lost'
                  ? 'I Found This'
                  : item.custody === 'surrendered'
                    ? 'Pickup / Details'
                    : 'Claim / Details';

              return (
                <article
                  key={item.id}
                  className="bg-surface rounded-lg border border-outline-variant overflow-hidden hover:border-primary transition-colors duration-state-change flex flex-col h-full"
                >
                  <div className="relative aspect-[4/3] bg-surface-muted overflow-hidden">
                    {item.photoUrl ? (
                      <img
                        src={item.photoUrl}
                        alt={item.title}
                        className={`w-full h-full object-cover ${item.photoBlurredForViewer ? 'blur-sm scale-105' : ''}`}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-on-surface-muted font-label text-label-sm">
                        {item.status === 'returned' ? 'Photo Purged / Unavailable' : 'No Photo Attached'}
                      </div>
                    )}
                    <span className={`absolute top-3 left-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-label text-label-sm ${badge.cls}`}>
                      {badge.text}
                    </span>
                    {item.type === 'found' && item.custody === 'surrendered' && (
                      <span className="absolute bottom-2.5 left-2.5 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-primary text-on-primary font-label text-label-sm">
                        Surrendered to Lost &amp; Found Desk
                      </span>
                    )}
                    {item.type === 'found' && item.custody === 'with_finder' && (
                      <span className="absolute bottom-2.5 left-2.5 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-accent-container text-on-accent-container font-label text-label-sm">
                        With Finder
                      </span>
                    )}
                    {item.photoBlurredForViewer && (
                      <span className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-primary/90 text-on-primary font-label text-label-sm">
                        <EyeOff className="w-3 h-3" /> Privacy Masked
                      </span>
                    )}
                  </div>

                  <div className="p-4 flex flex-col gap-1.5 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-label text-label-sm text-on-surface-muted uppercase tracking-wider">
                        {item.categoryLabel ?? item.category}
                      </span>
                      <span className="font-mono text-mono-sm text-on-surface-muted">
                        {formatAutoArchiveCountdown(item.autoArchivesAt)}
                      </span>
                    </div>
                    <h3 className="font-title text-title-md text-on-surface truncate">{item.title}</h3>
                    {item.idNameMask && (
                      <p className="font-mono text-mono-sm text-primary">ID Mask: {item.idNameMask}</p>
                    )}
                    <p className="font-body text-body-sm text-on-surface-muted flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}
                        {getDisplayFloor(item.building, item.floor) ? ` • ${getDisplayFloor(item.building, item.floor)}` : ''}{getDistinctLandmark(item.building, item.landmark) ? ` • ${getDistinctLandmark(item.building, item.landmark)}` : ''}
                      </span>
                    </p>
                    <p className="font-body text-body-sm text-on-surface-muted flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 shrink-0" />
                      <span>{formatShortDate(item.eventAt)}</span>
                    </p>
                  </div>

                  <footer className="px-4 pb-4 pt-3 border-t border-outline-variant flex items-center justify-between">
                    <span className="font-mono text-mono-sm text-on-surface-muted">{item.ticketId}</span>
                    <a
                      href={`/items/${item.ticketId}`}
                      onClick={(e) => {
                        e.preventDefault();
                        navigate(`/items/${item.ticketId}`);
                      }}
                      className="inline-flex items-center gap-1 font-label text-label-md text-primary hover:underline"
                    >
                      {ctaText} <ArrowRight className="w-3.5 h-3.5" />
                    </a>
                  </footer>
                </article>
              );
            })}
            {hasMore && (
              <div className="col-span-full flex justify-center pt-2">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                  className="px-6 py-2.5 rounded border border-outline-variant bg-surface text-on-surface font-label text-label-lg hover:bg-surface-muted disabled:opacity-60"
                >
                  {loadingMore ? 'Loading…' : `Load more (${matchCount - filtered.length} more)`}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-surface rounded-xl border border-outline-variant p-8 text-center max-w-lg mx-auto space-y-3">
            <span className="w-12 h-12 rounded-full bg-primary-container text-on-primary-container inline-flex items-center justify-center">
              <SearchX className="w-6 h-6" />
            </span>
            {hasFilters ? (
              <>
                <h3 className="font-headline text-headline-sm text-on-surface">No matching items found yet</h3>
                <p className="font-body text-body-md text-on-surface-muted">
                  Nothing matched{' '}
                  <strong className="text-on-surface">
                    {searchQuery.trim() ? `"${searchQuery.trim()}"` : 'your current filters'}
                  </strong>
                  . Post it as a Lost Item so finders on campus can notify you right away.
                </p>
              </>
            ) : (
              <>
                <h3 className="font-headline text-headline-sm text-on-surface">
                  {activeStatus === 'returned' ? 'No returned items yet' : 'No active reports right now'}
                </h3>
                <p className="font-body text-body-md text-on-surface-muted">
                  {activeStatus === 'returned'
                    ? 'Items appear here once they are safely returned to their owners.'
                    : 'When someone on campus reports a lost or found item, it will appear here.'}
                </p>
              </>
            )}
            <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
              <a
                href={`/report?type=lost&q=${encodeURIComponent(searchQuery.trim())}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`/report?type=lost&q=${encodeURIComponent(searchQuery.trim())}`);
                }}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded bg-accent text-on-accent font-label text-label-lg hover:opacity-90"
              >
                <PlusCircle className="w-4 h-4" />
                <span>{hasFilters ? '+ Post This as a Lost Item' : 'Report Lost Item'}</span>
              </a>
              {!hasFilters && (
                <a
                  href="/report?type=found"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('/report?type=found');
                  }}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-hover"
                >
                  Report Found Item
                </a>
              )}
              {hasFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-4 py-2.5 rounded border border-outline-variant bg-surface text-on-surface font-label text-label-md hover:bg-surface-muted"
                >
                  Reset Filters
                </button>
              )}
            </div>
          </div>
        )}
      </main>

      <footer className="bg-brand text-on-brand mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex flex-col items-center sm:items-start gap-1">
            <p className="font-body text-body-sm opacity-85">
              PLMahanap · Independent Student-Built Platform · Not officially affiliated with PLM.
            </p>
            <LegalLinks className="text-accent" />
          </div>
          <a
            href="/report"
            onClick={(e) => {
              e.preventDefault();
              navigate('/report');
            }}
            className="font-label text-label-md text-accent hover:underline"
          >
            + Report Lost or Found Item →
          </a>
        </div>
      </footer>
    </div>
  );
}
