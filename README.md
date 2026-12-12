# PLMahanap

**A Campus That Cares, A Community That Shares.** PLMahanap is an independent, student-built Lost & Found web app for the Pamantasan ng Lungsod ng Maynila (PLM) community. Students with verified `@plm.edu.ph` emails report lost and found items. Owners prove ownership through security questions, and both sides chat to arrange a handover confirmed with a one-time PIN. Moderators review flagged listings and chats.

## Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS v4 (SPA with a small history router) |
| API | Express 4, deployed as a single Vercel Function (`api/index.ts` → `server/app.ts`) |
| Database | Supabase PostgreSQL via `pg`, with RLS and least-privilege grants (`supabase/migrations`) |
| Media | Supabase Storage (private buckets) with EXIF stripping and blurred previews via `sharp` |
| Auth | App-managed HttpOnly session cookies with 6-digit email OTP over SMTP (Nodemailer) |
| Local dev | Zero-config fallback to local SQLite (`node:sqlite`) and local file storage in `./data` |

## Quick start (local)

Requirements: **Node.js 22** (22.13 or newer) and **bun** (the lockfile is `bun.lock`; `npm install` also works).

```bash
bun install
cp .env.example .env     # optional: leave everything empty for local SQLite mode
npm run dev              # http://localhost:3000
```

With no Supabase or SMTP variables set, the dev server:
- creates `./data/plmahanap.db` (SQLite) and stores uploads under `./data/uploads`
- seeds demo accounts into an empty database. The password comes from `SEED_DEMO_PASSWORD`, or defaults to `PlmStudent2026!`.
  Student: `mcsantos2023@plm.edu.ph`. Moderator: `mreyes.mod@plm.edu.ph`
- shows simulated OTP codes in the UI instead of sending email

To develop against a real Supabase project, set all four `SUPABASE_*` variables and `SUPABASE_DB_CA_CERT`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Express API and Vite dev server with HMR |
| `npm run build` | Production frontend build into `dist/`. Also writes `sitemap.xml` when `APP_URL` is set |
| `npm start` | Serves `dist/` and the API in production mode (self-hosting; Vercel doesn't use this) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | `oxlint` (correctness rules plus React hooks) |
| `npm test` | Node test runner: domain, production-config, security, and sequence suites |
| `npm run check` | typecheck, lint, test and build |
| `npm run db:migrate` | Applies `supabase/migrations/*.sql` to `SUPABASE_DATABASE_URL`. Idempotent and tracked in `public.schema_migrations` |

## Project layout

```
api/index.ts                 Vercel Function entry (normalizes /api/* rewrites → Express)
server/                      Express app, routes, auth, DB layer, storage, env validation, tests
src/                         React app (pages, components, contexts, shared domain logic)
supabase/migrations/         Sequential, idempotent SQL migrations (schema, RLS, grants, buckets)
supabase/tests/              Local-only stub to validate migrations on plain PostgreSQL
scripts/                     Migration runner and one-off legacy data migration scripts
public/                      Static assets, icons, robots.txt, web manifest
vercel.json                  Build output, rewrites, security headers (CSP/HSTS), cron, function config
```

## Deployment

See **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** for the full Supabase and Vercel guide: environment variables, migrations, post-deploy checks, and promoting the first moderator.
