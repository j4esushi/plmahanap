import React, { useEffect, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import { DEFAULT_AVATAR_URL } from '../shared/domain.ts';
import BrandLogo from './BrandLogo.tsx';
import ThemeToggle from './ThemeToggle.tsx';

export function PublicNavbar() {
  const { user, logout } = useAuth();
  const { pathname, navigate } = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);

  const linkClass = (active: boolean) =>
    active
      ? 'px-3.5 py-2 rounded font-label text-label-lg text-primary bg-primary-container'
      : 'px-3.5 py-2 rounded font-label text-label-lg text-on-surface-muted hover:text-primary hover:bg-surface-muted transition-colors duration-state-change';

  return (
    <header className="sticky top-0 z-30 bg-surface border-b border-outline-variant">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
          className="flex items-center min-w-0"
        >
          <BrandLogo className="h-8 w-auto max-w-full" />
        </a>

        <nav aria-label="Primary" className="hidden lg:flex items-center gap-1">
          <a
            href="/"
            aria-current={pathname === '/' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
            className={linkClass(pathname === '/')}
          >
            Home
          </a>
          <a
            href="/browse"
            aria-current={pathname === '/browse' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('/browse');
            }}
            className={linkClass(pathname === '/browse')}
          >
            Browse Items
          </a>
          <a
            href="/report"
            aria-current={pathname === '/report' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('/report');
            }}
            className={linkClass(pathname === '/report')}
          >
            Report Item
          </a>
        </nav>

        <div className="flex items-center gap-3">
          <ThemeToggle />
          {user ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => navigate('/browse')}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-primary text-on-primary hover:bg-primary-hover transition-colors duration-state-change font-label text-label-lg"
              >
                Portal ({user.nickname})
              </button>
              <button
                type="button"
                onClick={async () => {
                  await logout();
                  navigate('/');
                }}
                className="hidden sm:inline-flex items-center justify-center px-3 py-2 rounded border border-outline-variant text-on-surface-muted hover:text-lost font-label text-label-md"
              >
                Log Out
              </button>
            </div>
          ) : (
            <a
              href="/login"
              onClick={(e) => {
                e.preventDefault();
                navigate('/login');
              }}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-primary text-on-primary hover:bg-primary-hover transition-colors duration-state-change"
            >
              <span className="font-label text-label-lg">Sign In</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label="Toggle navigation menu"
            className="lg:hidden inline-flex items-center justify-center w-10 h-10 rounded bg-surface-muted text-on-surface"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="lg:hidden border-t border-outline-variant bg-surface px-4 py-3 space-y-1">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              setMobileOpen(false);
              navigate('/');
            }}
            className={`block px-3 py-2 rounded font-label text-label-lg ${pathname === '/' ? 'text-primary bg-primary-container' : 'text-on-surface-muted'}`}
          >
            Home
          </a>
          <a
            href="/browse"
            onClick={(e) => {
              e.preventDefault();
              setMobileOpen(false);
              navigate('/browse');
            }}
            className={`block px-3 py-2 rounded font-label text-label-lg ${pathname === '/browse' ? 'text-primary bg-primary-container' : 'text-on-surface-muted'}`}
          >
            Browse Items
          </a>
          <a
            href="/report"
            onClick={(e) => {
              e.preventDefault();
              setMobileOpen(false);
              navigate('/report');
            }}
            className={`block px-3 py-2 rounded font-label text-label-lg ${pathname === '/report' ? 'text-primary bg-primary-container' : 'text-on-surface-muted'}`}
          >
            Report Item
          </a>
        </div>
      )}
    </header>
  );
}

export function PortalNavbar() {
  const { user, unreadMessagesCount, unreadNotificationsCount, logout } = useAuth();
  const { pathname, navigate } = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('click', handleDocClick);
    return () => document.removeEventListener('click', handleDocClick);
  }, []);

  const navLinkClass = (active: boolean) =>
    active
      ? 'inline-flex items-center gap-1.5 px-3 py-2 rounded font-label text-label-md text-primary bg-primary-container whitespace-nowrap'
      : 'inline-flex items-center gap-1.5 px-3 py-2 rounded font-label text-label-md text-on-surface-muted hover:text-primary hover:bg-surface-muted transition-colors whitespace-nowrap';

  return (
    <header className="sticky top-0 z-30 bg-surface border-b border-outline-variant">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
          className="flex items-center min-w-0"
        >
          <BrandLogo className="h-8 w-auto max-w-full" />
        </a>

        <nav aria-label="Primary" className="hidden lg:flex items-center gap-1">
          <a
            href="/browse"
            aria-current={pathname === '/browse' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('/browse');
            }}
            className={navLinkClass(pathname === '/browse')}
          >
            Browse Items
          </a>
          <a
            href="/my-reports"
            aria-current={pathname === '/my-reports' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('/my-reports');
            }}
            className={navLinkClass(pathname === '/my-reports')}
          >
            My Reports
          </a>
          <a
            href="/claims"
            aria-current={pathname === '/claims' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('/claims');
            }}
            className={navLinkClass(pathname === '/claims')}
          >
            My Claims
          </a>
          <a
            href="/messages"
            aria-current={pathname === '/messages' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('/messages');
            }}
            className={navLinkClass(pathname === '/messages')}
          >
            <span>Messages</span>
            {unreadMessagesCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-primary text-on-primary font-mono text-mono-sm leading-none">
                {unreadMessagesCount}
              </span>
            )}
          </a>
          <a
            href="/notifications"
            aria-current={pathname === '/notifications' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('/notifications');
            }}
            className={navLinkClass(pathname === '/notifications')}
          >
            <span>Notifications</span>
            {unreadNotificationsCount > 0 && (
              <span
                id="sidebar-unread"
                className="px-1.5 py-0.5 rounded-full bg-accent text-on-accent font-mono text-mono-sm leading-none"
              >
                {unreadNotificationsCount}
              </span>
            )}
          </a>
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          <ThemeToggle className="hidden sm:inline-flex" />
          <a
            href="/report"
            onClick={(e) => {
              e.preventDefault();
              navigate('/report');
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded bg-accent text-on-accent hover:opacity-90 font-label text-label-md whitespace-nowrap"
          >
            + Report Item
          </a>

          {user ? (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="Open account menu"
                className={`flex items-center gap-2 p-1 rounded-full transition-colors ${
                  pathname === '/profile'
                    ? 'border-2 border-primary'
                    : 'border border-outline-variant hover:border-primary'
                }`}
              >
                <img
                  src={user.avatarUrl || DEFAULT_AVATAR_URL}
                  alt={user.nickname}
                  className="w-8 h-8 rounded-full object-cover"
                />
              </button>

              {menuOpen && (
                <div className="absolute right-0 mt-2 w-52 bg-surface rounded-lg border border-outline-variant py-1.5 z-50">
                  <div className="px-3.5 py-2 border-b border-outline-variant">
                    <p className="font-label text-label-md text-on-surface">{user.nickname}</p>
                    <p className="font-body text-body-sm text-found">
                      {user.role === 'moderator' ? 'Platform Moderator' : `Verified • ${user.college}`}
                    </p>
                  </div>
                  <a
                    href="/profile"
                    onClick={(e) => {
                      e.preventDefault();
                      setMenuOpen(false);
                      navigate('/profile');
                    }}
                    className={`block px-3.5 py-2 font-label text-label-md ${
                      pathname === '/profile'
                        ? 'text-primary bg-primary-container'
                        : 'text-on-surface hover:bg-surface-muted'
                    }`}
                  >
                    Profile
                  </a>
                  {user.role === 'moderator' && (
                    <a
                      href="/admin"
                      onClick={(e) => {
                        e.preventDefault();
                        setMenuOpen(false);
                        navigate('/admin');
                      }}
                      className={`block px-3.5 py-2 font-label text-label-md ${
                        pathname === '/admin'
                          ? 'text-primary bg-primary-container'
                          : 'text-on-surface hover:bg-surface-muted'
                      }`}
                    >
                      Moderator Console
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      setMenuOpen(false);
                      await logout();
                      navigate('/login');
                    }}
                    className="w-full text-left block px-3.5 py-2 font-label text-label-md text-lost hover:bg-surface-muted border-t border-outline-variant"
                  >
                    Log Out
                  </button>
                </div>
              )}
            </div>
          ) : (
            <a
              href="/login"
              onClick={(e) => {
                e.preventDefault();
                navigate('/login');
              }}
              className="inline-flex items-center justify-center px-3.5 py-2 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-md whitespace-nowrap"
            >
              Sign In
            </a>
          )}

          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label="Toggle mobile menu"
            className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded bg-surface-muted text-on-surface"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="lg:hidden border-t border-outline-variant bg-surface px-4 py-2 space-y-1">
          <div className="sm:hidden flex items-center justify-between px-3 py-2">
            <span className="font-label text-label-md text-on-surface-muted">Appearance</span>
            <ThemeToggle showLabel />
          </div>
          <a
            href="/browse"
            onClick={(e) => {
              e.preventDefault();
              setMobileOpen(false);
              navigate('/browse');
            }}
            className="block px-3 py-2 rounded font-label text-label-md text-on-surface hover:bg-surface-muted"
          >
            Browse Items
          </a>
          <a
            href="/my-reports"
            onClick={(e) => {
              e.preventDefault();
              setMobileOpen(false);
              navigate('/my-reports');
            }}
            className="block px-3 py-2 rounded font-label text-label-md text-on-surface hover:bg-surface-muted"
          >
            My Reports
          </a>
          <a
            href="/claims"
            onClick={(e) => {
              e.preventDefault();
              setMobileOpen(false);
              navigate('/claims');
            }}
            className="block px-3 py-2 rounded font-label text-label-md text-on-surface hover:bg-surface-muted"
          >
            My Claims
          </a>
          <a
            href="/messages"
            onClick={(e) => {
              e.preventDefault();
              setMobileOpen(false);
              navigate('/messages');
            }}
            className="block px-3 py-2 rounded font-label text-label-md text-on-surface hover:bg-surface-muted"
          >
            Messages{unreadMessagesCount > 0 ? ` (${unreadMessagesCount})` : ''}
          </a>
          <a
            href="/notifications"
            onClick={(e) => {
              e.preventDefault();
              setMobileOpen(false);
              navigate('/notifications');
            }}
            className="block px-3 py-2 rounded font-label text-label-md text-on-surface hover:bg-surface-muted"
          >
            Notifications{unreadNotificationsCount > 0 ? ` (${unreadNotificationsCount})` : ''}
          </a>
        </div>
      )}
    </header>
  );
}
