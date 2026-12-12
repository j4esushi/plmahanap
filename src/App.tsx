import React, { useEffect } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { RouterProvider, useRouter } from './context/RouterContext.tsx';
import { AdminDashboardPage } from './pages/AdminDashboardPage.tsx';
import { BrowseFeedPage } from './pages/BrowseFeedPage.tsx';
import { ItemDetailsPage } from './pages/ItemDetailsPage.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { MessagesPage } from './pages/MessagesPage.tsx';
import { MyClaimsPage } from './pages/MyClaimsPage.tsx';
import { MyReportsPage } from './pages/MyReportsPage.tsx';
import { NotificationsPage } from './pages/NotificationsPage.tsx';
import { ProfilePage } from './pages/ProfilePage.tsx';
import { RegisterPage } from './pages/RegisterPage.tsx';
import { ReportItemPage } from './pages/ReportItemPage.tsx';
import { VerifyEmailResetPage } from './pages/VerifyEmailResetPage.tsx';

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
    <RouterProvider>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </RouterProvider>
  );
}
