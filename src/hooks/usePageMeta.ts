import { useEffect } from 'react';

export const SITE_NAME = 'PLMahanap';
export const DEFAULT_DESCRIPTION =
  'Independent student-built Lost & Found web application for the Pamantasan ng Lungsod ng Maynila (PLM) community.';

interface PageMeta {
  title: string;
  description?: string;
  /** Private/authenticated pages should not be indexed. */
  noIndex?: boolean;
}

function upsertMeta(selector: string, attrs: Record<string, string>): void {
  let el = document.head.querySelector<HTMLMetaElement | HTMLLinkElement>(selector);
  if (!el) {
    el = document.createElement(selector.startsWith('link') ? 'link' : 'meta');
    document.head.appendChild(el);
  }
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
}

/** Keeps document title, description, canonical URL, OG tags and robots directives in sync with the route. */
export function usePageMeta(pathname: string, meta: PageMeta): void {
  const { title, description = DEFAULT_DESCRIPTION, noIndex = false } = meta;
  useEffect(() => {
    const fullTitle = title === SITE_NAME ? `${SITE_NAME} — A Campus That Cares, A Community That Shares.` : `${title} · ${SITE_NAME}`;
    document.title = fullTitle;
    const canonical = `${window.location.origin}${pathname === '' ? '/' : pathname}`;
    upsertMeta('meta[name="description"]', { name: 'description', content: description });
    upsertMeta('meta[property="og:title"]', { property: 'og:title', content: fullTitle });
    upsertMeta('meta[property="og:description"]', { property: 'og:description', content: description });
    upsertMeta('meta[property="og:url"]', { property: 'og:url', content: canonical });
    upsertMeta('link[rel="canonical"]', { rel: 'canonical', href: canonical });
    upsertMeta('meta[name="robots"]', { name: 'robots', content: noIndex ? 'noindex, nofollow' : 'index, follow' });
  }, [pathname, title, description, noIndex]);
}

/** Route → metadata table used by the app shell. */
export function resolvePageMeta(pathname: string): PageMeta {
  if (pathname === '/' || pathname === '') return { title: SITE_NAME };
  if (pathname === '/browse')
    return {
      title: 'Browse Lost & Found Items',
      description: 'Search lost and found items reported across the PLM campus — by category, building, and status.',
    };
  if (pathname === '/login') return { title: 'Sign In', description: 'Sign in to PLMahanap with your @plm.edu.ph account.' };
  if (pathname === '/register')
    return { title: 'Create an Account', description: 'Join PLMahanap with your verified @plm.edu.ph student email.' };
  if (pathname === '/verify-email') return { title: 'Verify Your Email', noIndex: true };
  if (pathname === '/privacy')
    return { title: 'Privacy Policy', description: 'How PLMahanap collects, uses, keeps and protects your personal information.' };
  if (pathname === '/terms')
    return { title: 'Terms of Use', description: 'The rules for using PLMahanap, the PLM community lost and found website.' };
  if (pathname.startsWith('/items/')) return { title: 'Item Details', description: 'Lost & found item report on the PLM campus.' };
  const privateTitles: Record<string, string> = {
    '/report': 'Report an Item',
    '/my-reports': 'My Reports',
    '/claims': 'My Claims',
    '/my-claims': 'My Claims',
    '/messages': 'Messages',
    '/notifications': 'Notifications',
    '/profile': 'Profile',
    '/admin': 'Moderator Console',
  };
  if (privateTitles[pathname]) return { title: privateTitles[pathname], noIndex: true };
  return { title: 'Page Not Found', noIndex: true };
}
