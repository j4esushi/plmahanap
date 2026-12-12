import 'dotenv/config';
import express from 'express';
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
  app.use(express.json({ limit: '8mb' }));

  app.use('/api', createApiRouter());

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof EmailDeliveryError) {
      if (!res.headersSent) {
        res.status(err.statusCode).json({ error: err.message });
      }
      return;
    }
    console.error('Unhandled API error:', err instanceof Error ? err.message : 'Unknown error');
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error.' });
    }
  });

  return app;
}

export async function getApiExpressApp(): Promise<express.Express> {
  await ensureBackendInitialized();
  if (cachedApp) return cachedApp;

  const app = await createConfiguredExpressApp();
  cachedApp = app;
  return app;
}
