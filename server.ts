import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getApiExpressApp } from './server/app.ts';

async function startServer() {
  const apiApp = await getApiExpressApp();
  const app = express();
  const PORT = Number(process.env.PORT || 3000);

  app.disable('x-powered-by');
  app.set('trust proxy', apiApp.get('trust proxy'));
  app.use(apiApp);

  if (process.env.NODE_ENV !== 'production') {
    // Vite is a dev-only dependency: import it lazily so production starts don't require it.
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    // Mirror the security headers Vercel applies (vercel.json) so self-hosted production behaves the same.
    const vercelConfig = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')) as {
      headers?: { source: string; headers: { key: string; value: string }[] }[];
    };
    const globalHeaders = vercelConfig.headers?.find((h) => h.source === '/(.*)')?.headers ?? [];
    app.use((_req, res, next) => {
      for (const { key, value } of globalHeaders) res.setHeader(key, value);
      next();
    });
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
        return;
      }
      res.status(404).send('Build output not found. Run npm run build first.');
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PLMahanap full-stack server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start PLMahanap server:', err);
  process.exit(1);
});
