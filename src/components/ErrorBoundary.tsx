import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
}

/** Catches render-time errors (including failed lazy chunk loads) and shows a recoverable fallback. */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    console.error('PLMahanap UI error:', error instanceof Error ? error.message : error);
  }

  render(): React.ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div role="alert" className="min-h-screen flex items-center justify-center bg-background p-6">
        <div className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-8 text-center space-y-4">
          <h1 className="font-headline text-headline-sm text-on-surface">Something went wrong</h1>
          <p className="font-body text-body-md text-on-surface-muted">
            PLMahanap hit an unexpected error. Reloading the page usually fixes it. If it keeps happening, please try again later.
          </p>
          <div className="flex flex-col sm:flex-row gap-2 pt-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex-1 py-2.5 rounded-lg bg-primary text-on-primary font-label text-label-lg hover:bg-primary-hover"
            >
              Reload Page
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.href = '/';
              }}
              className="flex-1 py-2.5 rounded-lg border border-outline-variant bg-surface text-on-surface font-label text-label-lg hover:bg-surface-muted"
            >
              Go Home
            </button>
          </div>
        </div>
      </div>
    );
  }
}
