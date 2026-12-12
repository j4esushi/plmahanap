import 'dotenv/config';
import express from 'express';
import { queueErrorAlert } from './mailer.ts';
import { initSchema, verifyProductionDatabaseSchema } from './db.ts';
import { getEnv } from './env.ts';
import { EmailDeliveryError } from './auth.ts';
import { seedDatabaseIfEmpty } from './seed.ts';
import { createApiRouter } from './routes.ts';

let initPromise: Promise<void> | null = null;
let cachedApp: express.Express | null = null;

export function resetExpressAppCache(): void {
  cachedApp = null;
}

export async function ensureBackendInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const env = getEnv();
      if (env.isProduction) {
        await verifyProductionDatabaseSchema();
      } else {
        await initSchema();
        await seedDatabaseIfEmpty();
      }
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  await initPromise;
}

export async function createConfiguredExpressApp(options?: {
  trustProxy?: boolean | number;
}): Promise<express.Express> {
  await ensureBackendInitialized();

  const env = getEnv();
  const app = express();
  app.disable('x-powered-by');
  const defaultTrustProxy = env.isVercel || process.env.TRUST_PROXY === '1' ? 1 : false;
  app.set('trust proxy', options?.trustProxy !== undefined ? options.trustProxy : defaultTrustProxy);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure || env.isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (env.isProduction) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    next();
  });
  // Vercel caps function request bodies at 4.5 MB; images are compressed client-side to fit.
  app.use(express.json({ limit: '4400kb' }));

  app.use('/api', createApiRouter());

  app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof EmailDeliveryError) {
      if (!res.headersSent) {
        res.status(err.statusCode).json({ error: err.message });
      }
      return;
    }
    const bodyErrType =
      err && typeof err === 'object' && 'type' in err ? String((err as { type?: unknown }).type) : '';
    if (bodyErrType === 'entity.too.large') {
      if (!res.headersSent) res.status(413).json({ error: 'Request body is too large.' });
      return;
    }
    if (bodyErrType === 'entity.parse.failed') {
      if (!res.headersSent) res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    console.error('Unhandled API error:', err instanceof Error ? err.message : 'Unknown error');
    reportUnhandledError(err, req);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error.' });
    }
  });

  return app;
}

/** Emails the operator about a 500 (throttled per endpoint + message). Never includes request bodies. */
function reportUnhandledError(err: unknown, req: express.Request): void {
  try {
    const message = err instanceof Error ? err.message : String(err ?? 'Unknown error');
    // Collapse IDs so the same failure on different records shares one alert.
    const routePath = req.path
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
      .replace(/\/(LST|FND|CLM|RPT|CHF)[-\w]+/gi, '/:code')
      .slice(0, 120);
    const firstLine = message.split('\n')[0]!.slice(0, 160);
    const stack = err instanceof Error && err.stack ? err.stack.split('\n').slice(0, 6).join('\n') : '';
    queueErrorAlert({
      signature: `${req.method} ${routePath} ${firstLine.slice(0, 60)}`,
      summary: `${req.method} /api${routePath}`,
      details: `Time: ${new Date().toISOString()}\nRequest: ${req.method} /api${routePath}\nError: ${firstLine}\n\n${stack}`,
    });
  } catch {
    // Alerting must never make error handling worse.
  }
}

export async function getApiExpressApp(): Promise<express.Express> {
  await ensureBackendInitialized();
  if (cachedApp) return cachedApp;

  const app = await createConfiguredExpressApp();
  cachedApp = app;
  return app;
}
