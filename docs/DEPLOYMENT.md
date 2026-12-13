# PLMahanap — Production Deployment Guide (Supabase + Vercel)

This guide takes a fresh clone to a working production deployment. Steps marked 🔐 need your own dashboard access or credentials.

---

## 0. 🔐 Security first: rotate the leaked database password

Before this audit, a `.env` containing a real `SUPABASE_DATABASE_URL` (with the database password) was committed to the repository. The file is no longer tracked, but **it is still in git history**.

1. Supabase Dashboard → **Project Settings → Database → Reset database password**. Save the new password in a password manager.
2. Update the connection strings wherever they are used: your local `.env` and the Vercel environment variables.
3. Optional: purge the old file from history with `git filter-repo --path .env --invert-paths`, then force-push. This rewrites history for every collaborator, so coordinate first. Rotating the password is what actually neutralizes the leak.

---

## 1. Supabase project setup

### 1.1 Collect credentials (Dashboard → Project Settings)
| Value | Where | Env var |
| --- | --- | --- |
| Project URL | API → Project URL | `SUPABASE_URL` |
| anon / publishable key | API → Project API keys | `SUPABASE_ANON_KEY` |
| service_role / secret key | API → Project API keys | `SUPABASE_SERVICE_ROLE_KEY` (privileged, server-only) |
| Transaction pooler URI (port **6543**) | Connect → Connection string → Transaction pooler | `SUPABASE_DATABASE_URL` (on Vercel) |
| Session pooler URI (port **5432**) | Connect → Session pooler | used locally for migrations |
| Root CA certificate | Database → SSL Configuration → **Download certificate** | `SUPABASE_DB_CA_CERT` |

> **The CA certificate is required.** The app always verifies Postgres TLS in production. Supabase's certificate chain is signed by Supabase's own root CA, which Node.js does not trust by default. Without `SUPABASE_DB_CA_CERT`, the API fails at startup with a clear `Configuration error: PostgreSQL TLS certificate could not be verified…` message.

### 1.2 Auth settings
PLMahanap manages sign-up, sessions and OTP email itself (Express + SMTP). Supabase Auth users are only mirrored server-side with the service-role key.
- Dashboard → Authentication → Sign In / Providers → **disable "Allow new users to sign up"** so nobody can create accounts directly through Supabase's public Auth API. Admin-created users, which the app uses, still work.

### 1.3 Apply database migrations

Migrations live in `supabase/migrations/` and run in filename order:

| File | Purpose |
| --- | --- |
| `001_initial_schema.sql` | Tables, constraints, indexes, RLS policies, security-definer helpers, safe views, grants, private storage buckets |
| `002_production_hardening.sql` | Maintenance lease table, partial unique indexes, view and grant hardening, forces the buckets private |
| `003_security_audit_remediation.sql` | Media upload ownership and deletion queue, FORCE RLS on all tables, revokes broad privileges, removes unsafe storage policies |
| `004_feedback.sql` | Private `feedback` table for the homepage feedback form (FORCE RLS, no anon/authenticated access) |

All three are idempotent: they never drop user data and are safe to re-run. Each one records itself in `public.schema_migrations`. The production API refuses to start unless all three are present.

**Option A (recommended): the project's migration runner**

```bash
# From your machine, with the SESSION pooler (5432) or the direct connection string:
export SUPABASE_DATABASE_URL='postgresql://postgres.<ref>:<NEW_PASSWORD>@aws-0-<region>.pooler.supabase.com:5432/postgres'
export SUPABASE_DB_CA_CERT="$(cat ~/Downloads/prod-ca-2021.crt)"
npm run db:migrate
```

It takes a Postgres advisory lock, skips versions already recorded, and applies each pending file inside a transaction.

**Option B: Supabase CLI**

```bash
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db push        # shows pending migrations and asks for confirmation
```

The CLI tracks history in `supabase_migrations.schema_migrations`, separately from the app's `public.schema_migrations`. If you used Option A before, the CLI will try to re-apply 001–003. That is harmless because they are idempotent, but you can mark them as applied instead with `npx supabase migration repair --status applied 001 002 003` (the CLI uses each file's numeric prefix as its version).

> Never run `supabase db reset` against production: it drops all data.

**Local vs. remote**
- *Local development* needs no migrations: the SQLite fallback creates its own schema.
- *Local Postgres validation* (optional): `psql "$LOCAL_URL" -f supabase/tests/local-supabase-stub.sql`, then run `npm run db:migrate` against `$LOCAL_URL`. The stub must **never** be run against Supabase.
- *Remote production*: Option A or B above, against the production project only.

### 1.4 Verify the database (SQL Editor)

```sql
-- All three migrations recorded
SELECT version, applied_at FROM public.schema_migrations ORDER BY version;

-- RLS enabled and forced on every app table (expect no rows)
SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity);

-- Storage buckets exist and are private (expect public = false for both)
SELECT id, public, file_size_limit FROM storage.buckets WHERE id IN ('item-originals', 'item-previews');

-- anon/authenticated have no write privileges on app tables (expect no rows)
SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated') AND privilege_type <> 'SELECT';
```

---

## 2. SMTP (OTP email delivery) 🔐

Production requires real SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM`. Use a transactional provider (e.g. Resend, Postmark, Brevo, SES, Gmail Workspace SMTP relay) and **verify the sender domain** (SPF/DKIM). Otherwise codes may be rejected or land in spam at Gmail, Yahoo, Outlook/Hotmail or PLM inboxes. Outlook/Hotmail addresses are supported as *recipients*; the app does not send through Outlook. Port 465 uses implicit TLS and port 587 uses STARTTLS.

The live site sends through the project Gmail account **plmahanap@gmail.com** (`SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=plmahanap@gmail.com`, `SMTP_FROM=PLMahanap <plmahanap@gmail.com>`, `SMTP_PASS` = a Google App Password for that account, stored as a Sensitive variable). Every email (verification and password-reset codes, notifications, feedback and error alerts) uses these same settings. With Gmail, `SMTP_FROM` must match `SMTP_USER`, or the server refuses to start. To change the sender: create an App Password on the new account, update `SMTP_PASS` first, then `SMTP_USER` and `SMTP_FROM`, and redeploy.

If Gmail rejects the login (revoked App Password, 2-Step Verification turned off), the user sees "We could not send the email right now. Please try again in a few minutes.", the unused code is invalidated, and the Vercel function log shows a line starting with `[smtp-auth-failed]`. Codes and passwords are never written to responses or logs in production. Fix it by creating a new App Password and updating `SMTP_PASS`.

---

## 3. Vercel deployment 🔐

### 3.1 Repository
- Push this repository to GitHub, merging this branch into the branch Vercel will deploy (usually `main`).
- `.env` must never be committed. It is already in `.gitignore`.

### 3.2 Import the project
1. Vercel → **Add New → Project** → import the GitHub repository.
2. **Framework Preset:** *Other*. If Vercel suggests *Vite*, either works: `vercel.json` sets the build itself.
3. **Build Command:** `npm run build` (set in `vercel.json`). **Output Directory:** `dist`. **Install Command:** default (Vercel detects `bun.lock` and uses bun).
4. **Node.js version:** 22.x, taken from `package.json` `engines`.
5. Root directory: repository root.

`vercel.json` already configures:
- the `api/index.ts` function (30 s max duration; bundles `public/assets/images` for blurred previews)
- rewrites: `/api/*` → the Express function, and all other non-file paths → `index.html` (SPA)
- security headers: CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy and Permissions-Policy, plus immutable caching for hashed JS/CSS
- a **daily cron** at 02:00 UTC hitting `/api/cron/maintenance`, which purges photos 7 days after return and archives listings after 45 days. Vercel automatically sends `Authorization: Bearer $CRON_SECRET`.

### 3.3 Environment variables (Project → Settings → Environment Variables)

All variables are **server-side secrets**. The frontend reads nothing from the environment, so no variable needs a `VITE_` prefix and none is exposed to the browser.

| Variable | Required | Public? | Purpose |
| --- | --- | --- | --- |
| `APP_URL` | ✅ | no | Canonical `https://` origin (e.g. `https://plmahanap.vercel.app` or your custom domain). Used for origin/CSRF checks, secure cookies, canonical URLs, and the build-time sitemap and og:image |
| `SESSION_SECRET` | ✅ | no | ≥ 32 random chars (`openssl rand -hex 32`). Signs sessions and OTPs, encrypts handover PINs |
| `CRON_SECRET` | ✅ | no | ≥ 24 random chars, different from `SESSION_SECRET` (`openssl rand -hex 24`) |
| `SUPABASE_URL` | ✅ | no | Supabase project URL |
| `SUPABASE_ANON_KEY` | ✅ | no | Supabase anon key (used server-side only) |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | **never** | Supabase service-role key. Privileged; server-only |
| `SUPABASE_DATABASE_URL` | ✅ | **never** | Transaction-pooler URI (port 6543), with the **new** password |
| `SUPABASE_DB_CA_CERT` | ✅ | no | Contents of the downloaded Supabase CA `.crt`. Paste the PEM; multi-line values are fine |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | ✅ | `SMTP_PASS` never | OTP email delivery |
| `PG_POOL_MAX` | optional | no | Connections per function instance (default 2) |
| `ALERT_EMAIL` | optional | no | Receives homepage feedback, server-error and failed-backup emails. Defaults to `SMTP_USER` when it is an email address |
| `PRIVACY_CONTACT_EMAIL` | optional | no | Contact shown on `/privacy`. When empty the page says "reply to any PLMahanap email" |

**Environments:** add the variables to **Production**. Preview deployments also run with production safety checks, so they need the same set. Point Preview at a **separate Supabase project** if you don't want preview builds touching production data. `ALLOW_SIMULATED_OTP` and `SEED_DEMO_PASSWORD` are ignored in production.

After changing `APP_URL`, for example when adding a custom domain, **redeploy**: `sitemap.xml` and the absolute `og:image` URL are generated at build time.

### 3.4 Deploy
Click **Deploy**, or push to the production branch. The build runs `vite build`, and Vercel bundles `api/index.ts` and its server imports automatically.

---

## 4. Post-deployment verification

```bash
BASE=https://<your-domain>
curl -s $BASE/api/health                      # {"ok":true}
curl -s $BASE/api/items | head -c 200         # {"items":[...],"categoryCounts":{...}}
curl -s -o /dev/null -w '%{http_code}\n' $BASE/api/cron/maintenance              # 401 without the secret
curl -s -H "Authorization: Bearer $CRON_SECRET" $BASE/api/cron/maintenance        # {"ok":true,...}
curl -sI $BASE/ | grep -i -E 'content-security-policy|strict-transport'
curl -s $BASE/robots.txt; curl -s $BASE/sitemap.xml
```

If `/api/*` returns `{"error":"Configuration error: ..."}`, the message names exactly which variable is missing or invalid. Fix it in Vercel and redeploy. If it says `Production schema verification failed`, run the migrations (section 1.3).

Then, in the browser:
1. Register with a real email address (any provider) and confirm the OTP email arrives. The password must have 8+ characters with an uppercase letter, a number and a special character.
2. Report a found item with a photo taken on a phone. It is compressed automatically, so large photos are fine.
3. Sign in with a second account, claim the item, chat, approve the claim, and complete the handover with the PIN.
4. Check the Vercel dashboard → Cron Jobs to confirm the maintenance job is listed.

### Promote the first moderator 🔐
Moderators are regular accounts with an elevated role. The **first** one must be set in the database. After the person has registered and verified their email, run this in the Supabase SQL Editor:

```sql
UPDATE public.profiles SET role = 'moderator', updated_at = NOW()
WHERE lower(email) = lower('member@example.com');
```

After that, moderators add or remove other moderators in **Moderator Console → User accounts → Make moderator / Remove moderator**. Nobody can change their own role, and the last moderator cannot delete their account.

---

## 5. Operations notes
- **Backups:** the daily cron also writes a weekly snapshot of every app table (gzipped JSON) to the private Supabase Storage bucket **`db-backups`**, keeping 30 days. Sessions, OTP codes and rate-limit rows are left out. A failed backup emails `ALERT_EMAIL`.
  - Force one now: `curl -H "Authorization: Bearer $CRON_SECRET" "https://<your-domain>/api/cron/maintenance?backup=force"`.
  - These live in the same Supabase project, so they protect against mistakes, not against losing the project. Download one now and then (Supabase → Storage → `db-backups` → Download) and keep it somewhere private.
  - Restore (never deletes or overwrites; existing rows are skipped):
    ```bash
    export SUPABASE_DATABASE_URL="<session pooler URI, port 5432>"
    export SUPABASE_DB_CA_CERT="$(cat ~/Downloads/prod-ca-2021.crt)"
    npm run db:restore -- ./backup-2026-12-20T02-00-00-000Z.json.gz           # dry run: shows counts
    npm run db:restore -- ./backup-2026-12-20T02-00-00-000Z.json.gz --apply   # writes missing rows
    ```
  - Photos in `item-originals` / `item-previews` are not in the snapshot.
- **Uptime:** `.github/workflows/uptime.yml` checks `/api/health?deep=1` (API + database) every 2 hours. On failure it opens a GitHub issue labelled `uptime` assigned to the repo owner (GitHub emails you), and closes it on recovery. It uses about 360 Actions minutes a month on a private repo.
- **Feedback:** the homepage "Help Us Improve!" form saves every submission to the `feedback` table and emails `ALERT_EMAIL` (Reply-To is the sender when they leave an email; at most 100 emails a day). Moderators see, mark reviewed/resolved, reply to and delete entries in **Moderator Console → Feedback**. Limits: 5 submissions per IP per hour, 10 per signed-in user per day, plus a hidden spam trap. Entries older than one year are deleted by the daily cron.
- **Error alerts:** unexpected API errors (HTTP 500) email `ALERT_EMAIL`, at most once per 30 minutes for the same endpoint and error.
- **Email alerts to users:** claims, claim decisions, chat messages (at most one email per 30 minutes per person), possible matches, withdrawn/archived listings and role changes are emailed when the user's profile has *Email & In-App Alerts* selected and the matching toggle on. Each user gets at most 40 alert emails a day. Gmail allows about 500 sent emails a day per account; use a transactional provider (Brevo, Resend, SES) if you outgrow that.
- **Rotating `SESSION_SECRET`** signs everyone out and makes pending handover PINs undecryptable. Rotate only when needed.
- **Logs:** Vercel → Project → Logs. API errors are logged by message only, without request bodies.
- **Rate limits** (login, registration, OTP, uploads, reports) are stored in Postgres, so they hold across serverless instances.
