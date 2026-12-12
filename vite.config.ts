import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const PUBLIC_SITEMAP_PATHS = ['/', '/browse', '/login', '/register', '/privacy', '/terms'];

/** Resolves the canonical site origin at build time (APP_URL, else Vercel's production domain). */
function resolveSiteOrigin(): string | null {
  const candidates = [
    process.env.APP_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined,
  ];
  for (const candidate of candidates) {
    if (!candidate?.trim()) continue;
    try {
      return new URL(candidate.trim()).origin;
    } catch {
      // ignore malformed values
    }
  }
  return null;
}

/** Emits sitemap.xml and appends a Sitemap directive to robots.txt when the site origin is known. */
function sitemapPlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'plmahanap-sitemap',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    transformIndexHtml(html) {
      const origin = resolveSiteOrigin();
      // Social crawlers require absolute image URLs.
      return origin ? html.replaceAll('content="/og-image.jpg"', `content="${origin}/og-image.jpg"`) : html;
    },
    closeBundle() {
      const origin = resolveSiteOrigin();
      if (!origin || !fs.existsSync(outDir)) {
        console.warn('[sitemap] APP_URL not set at build time; skipping sitemap.xml generation.');
        return;
      }
      const urls = PUBLIC_SITEMAP_PATHS.map((p) => `  <url><loc>${origin}${p}</loc></url>`).join('\n');
      fs.writeFileSync(
        path.join(outDir, 'sitemap.xml'),
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
      );
      const robotsPath = path.join(outDir, 'robots.txt');
      if (fs.existsSync(robotsPath)) {
        fs.appendFileSync(robotsPath, `\nSitemap: ${origin}/sitemap.xml\n`);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), sitemapPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
    },
  },
  server: {
    // Set DISABLE_HMR=true to turn off hot reload / file watching (e.g. in constrained sandboxes).
    hmr: process.env.DISABLE_HMR !== 'true',
    watch: process.env.DISABLE_HMR === 'true' ? null : {},
  },
});
