import type { IncomingMessage, ServerResponse } from 'node:http';
import { getApiExpressApp } from '../server/app.ts';

export function normalizeVercelApiUrl(rawUrl: string | undefined): string {
  const parsed = new URL(rawUrl || '/api', 'http://localhost');
  const routeParam = parsed.searchParams.get('__route');
  if (routeParam !== null) {
    parsed.searchParams.delete('__route');
    const cleanRoute = routeParam.replace(/^\/+/, '');
    const remainingQs = parsed.searchParams.toString();
    return `/api${cleanRoute ? `/${cleanRoute}` : ''}${remainingQs ? `?${remainingQs}` : ''}`;
  }
  if (!parsed.pathname.startsWith('/api')) {
    const cleanPath = parsed.pathname.replace(/^\/+/, '');
    return `/api${cleanPath ? `/${cleanPath}` : ''}${parsed.search}`;
  }
  return `${parsed.pathname}${parsed.search}`;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    req.url = normalizeVercelApiUrl(req.url);
    const app = await getApiExpressApp();
    app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Server initialization error.';
    console.error('Vercel API handler initialization failed:', msg);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: msg.startsWith('Configuration error:') || msg.startsWith('Production database')
            ? msg
            : 'Server initialization error. Please verify production environment configuration.',
        })
      );
    }
  }
}
