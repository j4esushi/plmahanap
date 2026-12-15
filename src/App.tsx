import React, { Suspense, lazy, useEffect } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { RouterProvider, useRouter } from './context/RouterContext.tsx';
import { ThemeProvider } from './context/ThemeContext.tsx';
import { resolvePageMeta, usePageMeta } from './hooks/usePageMeta.ts';
import { BrowseFeedPage } from './pages/BrowseFeedPage.tsx';
import { LandingPage } from './pages/LandingPage.tsx';

// Public entry pages load eagerly; everything else is code-split to keep the first load small.
const AdminDashboardPage = lazy(() => import('./pages/AdminDashboardPage.tsx').then((m) => ({ default: m.AdminDashboardPage })));
const ItemDetailsPage = lazy(() => import('./pages/ItemDetailsPage.tsx').then((m) => ({ default: m.ItemDetailsPage })));
const LoginPage = lazy(() => import('./pages/LoginPage.tsx').then((m) => ({ default: m.LoginPage })));
const MessagesPage = lazy(() => import('./pages/MessagesPage.tsx').then((m) => ({ default: m.MessagesPage })));
const MyClaimsPage = lazy(() => import('./pages/MyClaimsPage.tsx').then((m) => ({ default: m.MyClaimsPage })));
const MyReportsPage = lazy(() => import('./pages/MyReportsPage.tsx').then((m) => ({ default: m.MyReportsPage })));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage.tsx').then((m) => ({ default: m.NotificationsPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage.tsx').then((m) => ({ default: m.ProfilePage })));
const RegisterPage = lazy(() => import('./pages/RegisterPage.tsx').then((m) => ({ default: m.RegisterPage })));
const ReportItemPage = lazy(() => import('./pages/ReportItemPage.tsx').then((m) => ({ default: m.ReportItemPage })));
const PrivacyPolicyPage = lazy(() => import('./pages/LegalPages.tsx').then((m) => ({ default: m.PrivacyPolicyPage })));
const TermsPage = lazy(() => import('./pages/LegalPages.tsx').then((m) => ({ default: m.TermsPage })));
const VerifyEmailResetPage = lazy(() => import('./pages/VerifyEmailResetPage.tsx').then((m) => ({ default: m.VerifyEmailResetPage })));

function PageLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="min-h-screen flex items-center justify-center bg-background text-on-surface-muted font-body text-body-md"
    >
      Loading PLMahanap...
    </div>
  );
}

import { PublicNavbar } from './components/PortalNavbar.tsx';

function SuspendedNotice() {
  const { logout } = useAuth();
  const { navigate } = useRouter();

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6">
      <div className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-6 text-center space-y-4">
        <h1 className="font-headline text-headline-sm text-on-surface">Account Suspended</h1>
        <p className="font-body text-body-md text-on-surface-muted">
          Your PLMahanap account has been suspended by a campus moderator. You can still browse public listings or sign out below.
        </p>
        <div className="flex flex-col sm:flex-row gap-2">
          <button
            type="button"
            onClick={() => navigate('/browse')}
            className="flex-1 py-2.5 rounded-lg bg-primary text-on-primary font-label text-label-lg"
          >
            Browse Public Feed
          </button>
          <button
            type="button"
            onClick={() => {
              void logout().then(() => navigate('/login', { replace: true }));
            }}
            className="flex-1 py-2.5 rounded-lg border border-outline-variant bg-surface text-on-surface font-label text-label-lg hover:bg-surface-muted"
          >
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}

function NotFoundPage() {
  const { navigate } = useRouter();
  return (
    <div className="min-h-screen flex flex-col bg-background text-on-background">
      <PublicNavbar />
      <main className="flex-1 flex items-center justify-center p-6">
        <div className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-8 text-center space-y-4">
          <span className="inline-flex px-3 py-1 rounded-full bg-primary-container text-on-primary-container font-mono text-label-sm">
            404 • Page Not Found
          </span>
          <h1 className="font-headline text-headline-md text-on-surface">We couldn&apos;t find that page</h1>
          <p className="font-body text-body-md text-on-surface-muted">
            The link you followed may have expired or been moved. Return to the campus browse feed or homepage to search active reports.
          </p>
          <div className="flex flex-col sm:flex-row gap-2 pt-2">
            <button
              type="button"
              onClick={() => navigate('/browse')}
              className="flex-1 py-2.5 rounded-lg bg-primary text-on-primary font-label text-label-lg hover:bg-primary-hover"
            >
              Browse Feed
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="flex-1 py-2.5 rounded-lg border border-outline-variant bg-surface text-on-surface font-label text-label-lg hover:bg-surface-muted"
            >
              Go Home
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, setPendingOtpContext } = useAuth();
  const { navigate } = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate('/login', { replace: true });
    } else if (!user.isVerified) {
      setPendingOtpContext(user.email, null);
      navigate('/verify-email', { replace: true });
    }
  }, [loading, user, navigate, setPendingOtpContext]);

  if (loading || !user || !user.isVerified) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background text-on-surface-muted font-body text-body-md">
        Checking PLMahanap session...
      </div>
    );
  }

  if (user.isSuspended) {
    return <SuspendedNotice />;
  }

  return <>{children}</>;
}

function ModeratorRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, setPendingOtpContext } = useAuth();
  const { navigate } = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate('/login', { replace: true });
    } else if (!user.isVerified) {
      setPendingOtpContext(user.email, null);
      navigate('/verify-email', { replace: true });
    }
  }, [loading, user, navigate, setPendingOtpContext]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background text-on-surface-muted font-body text-body-md">
        Loading Moderator Console...
      </div>
    );
  }

  if (!user || !user.isVerified) return null;

  if (user.isSuspended) {
    return <SuspendedNotice />;
  }

  if (user.role !== 'moderator') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-6">
        <div className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-6 text-center space-y-4">
          <h1 className="font-headline text-headline-sm text-on-surface">Moderator Access Only</h1>
          <p className="font-body text-body-md text-on-surface-muted">
            Only platform moderators can inspect student emails, flagged transcripts, and account suspension controls.
          </p>
          <button
            type="button"
            onClick={() => navigate('/browse')}
            className="w-full py-2.5 rounded-lg bg-primary text-on-primary font-label text-label-lg"
          >
            Back to Browse Feed
          </button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

function AppRoutes() {
  const { pathname } = useRouter();
  usePageMeta(pathname, resolvePageMeta(pathname));

  if (pathname === '/' || pathname === '') {
    return <LandingPage />;
  }
  if (pathname === '/login') {
    return <LoginPage />;
  }
  if (pathname === '/register') {
    return <RegisterPage />;
  }
  if (pathname === '/verify-email') {
    return <VerifyEmailResetPage />;
  }
  if (pathname === '/browse') {
    return <BrowseFeedPage />;
  }
  if (pathname === '/privacy') {
    return <PrivacyPolicyPage />;
  }
  if (pathname === '/terms') {
    return <TermsPage />;
  }
  if (pathname.startsWith('/items/')) {
    const ticketOrId = decodeURIComponent(pathname.slice('/items/'.length).replace(/\/+$/, ''));
    return <ItemDetailsPage ticketOrId={ticketOrId} />;
  }
  if (pathname === '/report') {
    return (
      <ProtectedRoute>
        <ReportItemPage />
      </ProtectedRoute>
    );
  }
  if (pathname === '/my-reports') {
    return (
      <ProtectedRoute>
        <MyReportsPage />
      </ProtectedRoute>
    );
  }
  if (pathname === '/claims' || pathname === '/my-claims') {
    return (
      <ProtectedRoute>
        <MyClaimsPage />
      </ProtectedRoute>
    );
  }
  if (pathname === '/messages') {
    return (
      <ProtectedRoute>
        <MessagesPage />
      </ProtectedRoute>
    );
  }
  if (pathname === '/notifications') {
    return (
      <ProtectedRoute>
        <NotificationsPage />
      </ProtectedRoute>
    );
  }
  if (pathname === '/profile') {
    return (
      <ProtectedRoute>
        <ProfilePage />
      </ProtectedRoute>
    );
  }
  if (pathname === '/admin') {
    return (
      <ModeratorRoute>
        <AdminDashboardPage />
      </ModeratorRoute>
    );
  }

  return <NotFoundPage />;
}

export default function App() {
  return (
    <ThemeProvider>
      <RouterProvider>
        <AuthProvider>
          <ErrorBoundary>
            <Suspense fallback={<PageLoading />}>
              <AppRoutes />
            </Suspense>
          </ErrorBoundary>
        </AuthProvider>
      </RouterProvider>
    </ThemeProvider>
  );
}
