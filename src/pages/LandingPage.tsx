import { LegalLinks } from '../components/LegalLinks.tsx';
import { FeedbackSection } from '../components/FeedbackSection.tsx';
import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Calendar,
  CupSoda,
  FilePlus2,
  Glasses,
  Handshake,
  IdCard,
  Laptop,
  Lock,
  MapPin,
  PackagePlus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { apiFetch, formatShortDate } from '../api/client.ts';
import { PublicNavbar } from '../components/PortalNavbar.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { PLM_BUILDINGS, getBuildingByCodeOrName, getDistinctLandmark, getDisplayFloor } from '../shared/domain.ts';
import type { PublicItemDTO } from '../shared/filters.ts';
import BrandLogo from '../components/BrandLogo.tsx';

const CATEGORY_CARDS = [
  { name: 'IDs & Cards', slug: 'IDs & Cards', icon: IdCard },
  { name: 'Electronics', slug: 'Electronics', icon: Laptop },
  { name: 'Tumblers', slug: 'Tumblers', icon: CupSoda },
  { name: 'Wallets & Bags', slug: 'Wallets & Bags', icon: Wallet },
  { name: 'Books & Notes', slug: 'Books & Notes', icon: BookOpen },
  { name: 'Accessories', slug: 'Accessories', icon: Glasses },
] as const;

export function LandingPage() {
  const { user } = useAuth();
  const { navigate } = useRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchType, setSearchType] = useState<'all' | 'found' | 'lost'>('all');
  const [recentType, setRecentType] = useState<'all' | 'found' | 'lost'>('all');
  const [recentBuilding, setRecentBuilding] = useState('all');
  const [items, setItems] = useState<PublicItemDTO[]>([]);
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    apiFetch<{ items: PublicItemDTO[]; categoryCounts: Record<string, number> }>('/api/items?status=active')
      .then((res) => {
        if (!active) return;
        setItems(res.items);
        setCategoryCounts(res.categoryCounts || {});
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load recent campus listings.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reloadNonce]);

  const filteredRecent = items
    .filter((item) => {
      const typeOk = recentType === 'all' || item.type === recentType;
      const bldOk = recentBuilding === 'all' || item.building === recentBuilding;
      return typeOk && bldOk;
    })
    .slice(0, 4);

  const handleHeroSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams();
    if (searchQuery.trim()) params.set('q', searchQuery.trim());
    if (searchType !== 'all') params.set('type', searchType);
    const qs = params.toString();
    navigate(qs ? `/browse?${qs}` : '/browse');
  };

  return (
    <div className="min-h-screen flex flex-col bg-background text-on-background">
      <PublicNavbar />

      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative bg-brand text-on-brand border-b border-outline-variant overflow-hidden">
          <img
            src="/assets/images/plm-facade.png"
            alt="Pamantasan ng Lungsod ng Maynila main campus facade"
            className="absolute inset-0 w-full h-full object-cover object-center"
          />
          <div className="absolute inset-0 bg-brand/85" />
          <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-7 flex flex-col gap-6">
              <div className="inline-flex items-center gap-2 self-start px-3 py-1 rounded-full bg-on-brand/15 border border-on-brand/20 text-on-brand">
                <span className="w-2 h-2 rounded-full bg-accent" />
                <span className="font-label text-label-md">
                  Independent Student-Built Platform · PLM Community
                </span>
              </div>
              <h1 className="font-display text-display-lg-mobile lg:text-display-lg text-on-brand text-balance">
                A Campus That Cares, A Community That Shares.
              </h1>
              <p className="font-body text-body-lg text-on-brand/90 text-pretty max-w-prose">
                Lost a Matte Black Aquaflask on GV 3rd Floor or found a PLM ID at the Lost &amp; Found Desk?
                PLMahanap is a student-built platform helping the PLM community reunite belongings directly.
              </p>

              {/* Prominent Instant Search Bar */}
              <form
                onSubmit={handleHeroSearch}
                className="bg-surface text-on-surface p-2 rounded-lg border border-outline-variant flex flex-col sm:flex-row gap-2 max-w-2xl"
              >
                <div className="relative flex-1 flex items-center">
                  <Search className="w-4 h-4 text-on-surface-muted absolute left-3.5 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search Aquaflask, PLM ID, calculator, or ticket ID..."
                    className="w-full pl-10 pr-3 py-2.5 rounded bg-background border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:ring-2 focus:ring-primary"
                  />
                </div>
                <select
                  aria-label="Filter by status"
                  value={searchType}
                  onChange={(e) => setSearchType(e.target.value as 'all' | 'found' | 'lost')}
                  className="px-3 py-2.5 rounded bg-background border border-outline-variant text-body-md text-on-surface focus:ring-2 focus:ring-primary"
                >
                  <option value="all">All Listings</option>
                  <option value="found">Found Items</option>
                  <option value="lost">Lost Items</option>
                </select>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded bg-primary text-on-primary hover:bg-primary-hover transition-colors duration-state-change"
                >
                  <span className="font-label text-label-lg">Search</span>
                </button>
              </form>

              {/* Primary Reporting CTAs */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href="/report?type=lost"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('/report?type=lost');
                  }}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-surface text-primary hover:bg-surface-muted transition-colors duration-state-change"
                >
                  <AlertCircle className="w-4 h-4" />
                  <span className="font-label text-label-lg">Report Lost Item</span>
                </a>
                <a
                  href="/report?type=found"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('/report?type=found');
                  }}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded bg-accent text-on-accent hover:opacity-90 transition-opacity duration-state-change"
                >
                  <PackagePlus className="w-4 h-4" />
                  <span className="font-label text-label-lg">Report Found Item</span>
                </a>
              </div>
            </div>

            <div className="lg:col-span-5" />
          </div>
        </section>

        {/* Browse by Category */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
            <div>
              <h2 className="font-headline text-headline-md text-on-surface">Browse by category</h2>
              <p className="font-body text-body-md text-on-surface-muted">
                Quickly filter campus reports by item type.
              </p>
            </div>
            <a
              href="/browse"
              onClick={(e) => {
                e.preventDefault();
                navigate('/browse');
              }}
              className="inline-flex items-center gap-1 font-label text-label-lg text-primary hover:underline"
            >
              <span>View all categories</span>
              <ArrowRight className="w-4 h-4" />
            </a>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {CATEGORY_CARDS.map((cat) => {
              const Icon = cat.icon;
              const count = categoryCounts[cat.name] ?? 0;
              return (
                <a
                  key={cat.name}
                  href={`/browse?cat=${encodeURIComponent(cat.name)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/browse?cat=${encodeURIComponent(cat.name)}`);
                  }}
                  className="bg-surface rounded-lg border border-outline-variant p-5 hover:border-primary transition-all duration-state-change flex flex-col items-center gap-3 text-center"
                >
                  <span className="w-12 h-12 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center">
                    <Icon className="w-5 h-5" />
                  </span>
                  <div>
                    <h3 className="font-title text-title-md text-on-surface">{cat.name}</h3>
                    <p className="font-body text-body-sm text-on-surface-muted tabular-nums">
                      {count} {count === 1 ? 'item' : 'items'}
                    </p>
                  </div>
                </a>
              );
            })}
          </div>
        </section>

        {/* Recently Reported Items */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
            <div>
              <h2 className="font-headline text-headline-md text-on-surface">Recently reported items</h2>
              <p className="font-body text-body-md text-on-surface-muted">
                Latest lost and found posts across PLM buildings. Sensitive details are masked for guests.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by PLM building"
                value={recentBuilding}
                onChange={(e) => setRecentBuilding(e.target.value)}
                className="px-3 py-1.5 rounded-full bg-surface border border-outline-variant text-label-md font-label text-on-surface focus:ring-2 focus:ring-primary"
              >
                <option value="all">All Buildings</option>
                {PLM_BUILDINGS.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.selectLabel}
                  </option>
                ))}
              </select>
              {(['all', 'found', 'lost'] as const).map((t) => {
                const active = recentType === t;
                const label = t === 'all' ? 'All' : t === 'found' ? 'Found' : 'Lost';
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setRecentType(t)}
                    className={
                      active
                        ? 'px-3.5 py-1.5 rounded-full bg-primary text-on-primary font-label text-label-md'
                        : 'px-3.5 py-1.5 rounded-full bg-surface border border-outline-variant text-on-surface-muted font-label text-label-md hover:bg-surface-muted'
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {[0, 1, 2, 3].map((n) => (
                <div key={n} className="h-72 bg-surface rounded-lg border border-outline-variant animate-pulse" />
              ))}
            </div>
          ) : loadError ? (
            <div className="bg-surface rounded-lg border border-lost/30 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <p className="font-body text-body-md text-on-lost-container">{loadError}</p>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="px-4 py-2 rounded-lg bg-primary text-on-primary font-label text-label-md self-start sm:self-center"
              >
                Retry
              </button>
            </div>
          ) : filteredRecent.length === 0 ? (
            <div className="bg-surface rounded-lg border border-outline-variant p-8 flex flex-col items-center text-center gap-3">
              <span className="w-12 h-12 rounded-full bg-primary-container text-on-primary-container inline-flex items-center justify-center">
                <PackagePlus className="w-6 h-6" aria-hidden="true" />
              </span>
              <h3 className="font-headline text-headline-sm text-on-surface">
                {items.length === 0 ? 'No reports yet' : 'No recent reports match these filters'}
              </h3>
              <p className="font-body text-body-md text-on-surface-muted max-w-md">
                {items.length === 0
                  ? 'Lost something or found an item on campus? Post it here and the PLM community can help reunite it with its owner.'
                  : 'Try another building or switch between Found and Lost.'}
              </p>
              {items.length === 0 && (
                <div className="flex flex-wrap justify-center gap-3 pt-1">
                  <a
                    href="/report?type=lost"
                    onClick={(e) => {
                      e.preventDefault();
                      navigate('/report?type=lost');
                    }}
                    className="px-4 py-2 rounded bg-primary text-on-primary font-label text-label-md hover:bg-primary-hover"
                  >
                    Report Lost Item
                  </a>
                  <a
                    href="/report?type=found"
                    onClick={(e) => {
                      e.preventDefault();
                      navigate('/report?type=found');
                    }}
                    className="px-4 py-2 rounded bg-accent text-on-accent font-label text-label-md hover:opacity-90"
                  >
                    Report Found Item
                  </a>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 items-stretch">
              {filteredRecent.map((item) => (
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
                        No Photo
                      </div>
                    )}
                    <span
                      className={`absolute top-3 left-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-label text-label-sm ${
                        item.type === 'found'
                          ? 'bg-found-container text-on-found-container'
                          : 'bg-lost-container text-on-lost-container'
                      }`}
                    >
                      {item.type === 'found' ? 'Found' : 'Lost'}
                    </span>
                    {item.photoBlurredForViewer && (
                      <span className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-primary/90 text-on-primary font-label text-label-sm">
                        Privacy Masked
                      </span>
                    )}
                  </div>

                  <div className="p-4 flex flex-col gap-2 flex-1">
                    <span className="font-label text-label-sm text-on-surface-muted uppercase tracking-wider">
                      {item.categoryLabel ?? item.category}
                    </span>
                    <h3 className="font-title text-title-md text-on-surface">{item.title}</h3>
                    <p className="font-body text-body-sm text-on-surface-muted flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}
                        {getDisplayFloor(item.building, item.floor) ? `, ${getDisplayFloor(item.building, item.floor)}` : ''}{getDistinctLandmark(item.building, item.landmark) ? ` · ${getDistinctLandmark(item.building, item.landmark)}` : ''}
                      </span>
                    </p>
                    {item.photoBlurredForViewer ? (
                      <p className="font-body text-body-sm text-on-surface-muted flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-pending" />
                        <span>
                          {user?.isVerified
                            ? 'Privacy Masked · Protected for owner & moderators'
                            : 'Sign in with a verified account to unblur'}
                        </span>
                      </p>
                    ) : item.hasSecurityQuestion ? (
                      <p className="font-body text-body-sm text-on-surface-muted flex items-center gap-1.5">
                        <Lock className="w-3.5 h-3.5 shrink-0 text-pending" />
                        <span>Ownership verification required</span>
                      </p>
                    ) : (
                      <p className="font-body text-body-sm text-on-surface-muted flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 shrink-0" />
                        <span>{formatShortDate(item.eventAt)}</span>
                      </p>
                    )}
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
                      View Details <ArrowRight className="w-3.5 h-3.5" />
                    </a>
                  </footer>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* How It Works Section */}
        <section className="bg-surface border-t border-outline-variant py-12 mt-8">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-2xl mx-auto mb-10">
              <h2 className="font-headline text-headline-md text-on-surface mb-2">How PLMahanap works</h2>
              <p className="font-body text-body-md text-on-surface-muted">
                A simple, peer-verified three-step process built by students for the PLM community.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="bg-background rounded-lg border border-outline-variant p-6 flex flex-col gap-3">
                <span className="w-11 h-11 rounded-md bg-primary text-on-primary flex items-center justify-center">
                  <FilePlus2 className="w-5 h-5" />
                </span>
                <h3 className="font-headline text-headline-sm text-on-surface">Report or browse</h3>
                <p className="font-body text-body-md text-on-surface-muted">
                  Post a lost or found item with a photo and PLM building location, or search active campus listings.
                </p>
              </div>
              <div className="bg-background rounded-lg border border-outline-variant p-6 flex flex-col gap-3">
                <span className="w-11 h-11 rounded-md bg-accent text-on-accent flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5" />
                </span>
                <h3 className="font-headline text-headline-sm text-on-surface">Verify ownership</h3>
                <p className="font-body text-body-md text-on-surface-muted">
                  Message the finder or owner directly and share identifying details to verify ownership.
                </p>
              </div>
              <div className="bg-background rounded-lg border border-outline-variant p-6 flex flex-col gap-3">
                <span className="w-11 h-11 rounded-md bg-found-container text-on-found-container flex items-center justify-center">
                  <Handshake className="w-5 h-5" />
                </span>
                <h3 className="font-headline text-headline-sm text-on-surface">Reclaim on campus</h3>
                <p className="font-body text-body-md text-on-surface-muted">
                  Once verified, coordinate a safe campus meetup or Lost &amp; Found Desk pickup and confirm the item as returned.
                </p>
              </div>
            </div>
          </div>
        </section>

        <FeedbackSection />
      </main>

      {/* Public Footer */}
      <footer className="bg-brand text-on-brand">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 grid grid-cols-1 md:grid-cols-4 gap-8">
          <div className="md:col-span-2 flex flex-col gap-3">
            <span className="inline-flex items-center px-3 py-1.5 rounded-lg bg-surface self-start">
              <BrandLogo className="h-6 w-auto" />
            </span>
            <p className="font-body text-body-md opacity-90 max-w-md">
              &ldquo;A Campus That Cares, A Community That Shares.&rdquo; PLMahanap is an independent student-built
              platform and is not officially affiliated with Pamantasan ng Lungsod ng Maynila (PLM).
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="font-label text-label-lg text-accent">Quick Links</h4>
            <a
              href="/browse"
              onClick={(e) => {
                e.preventDefault();
                navigate('/browse');
              }}
              className="font-body text-body-md opacity-85 hover:opacity-100"
            >
              Browse Items
            </a>
            <a
              href="/report"
              onClick={(e) => {
                e.preventDefault();
                navigate('/report');
              }}
              className="font-body text-body-md opacity-85 hover:opacity-100"
            >
              Report an Item
            </a>
            <a
              href="/login"
              onClick={(e) => {
                e.preventDefault();
                navigate('/login');
              }}
              className="font-body text-body-md opacity-85 hover:opacity-100"
            >
              Student Sign In
            </a>
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="font-label text-label-lg text-accent">Campus Drop-off Point</h4>
            <p className="font-body text-body-md opacity-85">Lost &amp; Found Desk</p>
            <p className="font-body text-body-md opacity-85">Mon–Fri · 8:00 AM – 5:00 PM</p>
          </div>
        </div>
        <div className="border-t border-on-brand/15 py-4 text-center px-4">
          <p className="font-body text-body-sm opacity-80">
            PLMahanap is an independent student-built platform and is not officially affiliated with Pamantasan ng Lungsod ng Maynila (PLM).
          </p>
          <LegalLinks className="mt-2 text-accent" />
        </div>
      </footer>
    </div>
  );
}
