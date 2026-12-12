# PLMahanap Security & Production Readiness Walkthrough

**Stack**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Express, Node.js 22, Supabase PostgreSQL, Supabase Storage, Nodemailer SMTP, Vercel  
**Database Migrations (Exact Order)**:
1. `supabase/migrations/001_initial_schema.sql` — Base tables (`categories`, `campus_locations`, `profiles`, `otp_codes`, `sessions`, `rate_limits`, `system_meta`, `schema_migrations`, `items`, `claims`, `handover_records`, `conversations`, `messages`, `notifications`, `moderation_flags`, `custody_logs`, `audit_logs`), `chk_moderation_flags_target_match`, RLS policies & `SECURITY DEFINER` helpers, safe views (`profiles_public`, `items_public`), least-privilege PostgreSQL grants, and private Storage buckets (`item-originals`, `item-previews`).
2. `supabase/migrations/002_production_hardening.sql` — Idempotent `schema_migrations` tracking, `public.maintenance_locks` TTL lease table for PgBouncer-safe cron locking, storage path partial indexes, `chk_moderation_flags_target_match`, partial unique open moderation flag indexes (`idx_moderation_flags_open_listing`, `idx_moderation_flags_open_chat`), `profiles_public` & `items_public` views, full revocation of direct table/sequence/function privileges from `PUBLIC`/`anon`/`authenticated`, and forced `public = FALSE` on `item-previews` and `item-originals`.
3. `supabase/migrations/003_security_audit_remediation.sql` — Adds `public.media_uploads` and `public.media_deletion_jobs` tables & indexes, enforces `FORCE ROW LEVEL SECURITY` on all 20 public tables, revokes `CREATE` on schema `public` plus all sequence and function grants from `PUBLIC`/`anon`/`authenticated` (restoring only minimal read views and 3 RLS helpers for `authenticated`), and drops any remaining broad or unscoped `storage.objects` policies affecting `item-previews` / `item-originals`.

Run migrations explicitly via `npm run db:migrate` (`scripts/apply-migrations.ts`) or Supabase SQL Editor before deploying production. Automatic schema creation and demo account seeding are disabled whenever `NODE_ENV=production` or `VERCEL=1`.

---

# Security Summary

- **Privacy-Masked Photos & Private Media**:
  - Original photos (`variant=original` and `/api/media/file/:fileKey`) are only accessible to signed-in, active, verified accounts—and for privacy-masked items (`is_privacy_blurred` or `IDs & Cards`), original photos are restricted strictly to the item poster and moderators.
  - Guests and third-party viewers only receive blurred previews (`variant=preview`), while archived items and media return `404` to non-authors and non-moderators.
  - All media responses include `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
- **Upload Ownership Tracking & Delayed Storage Cleanup**:
  - Uploaded images are recorded in `media_uploads` with the uploader's ID (`pending` until attached, `attached` once linked to an item, claim, or profile avatar, and `purged` after replacement or 24-hour expiry). Users cannot attach another user's pending upload or reuse an already-attached file key.
  - When a photo is replaced or purged, the database reference is cleared atomically alongside a persistent `media_deletion_jobs` queue entry with exponential-backoff retries.
- **Database, TLS & Placeholder Safety**:
  - Production database connections strip overriding SSL query params from the connection URL before pool creation, attach idle client error listeners, close failed initial pools, and reject insecure SSL modes (`ssl=false`, `no-verify`, or `uselibpqcompat=true` with `sslmode=require`/`verify-ca`).
  - SQL placeholder rewriting preserves nested block comments, escape-prefixed strings, dollar-quoted blocks, and JSONB operators (`?`, `?|`, `?&`).
  - Live schema startup verification checks `FORCE ROW LEVEL SECURITY`, sequence/schema grants, pinned search paths on security-definer functions, foreign keys, `003_security_audit_remediation` migration tracking, and strict bucket allowlists on `storage.objects`.
- **Rate Limits, Moderation Isolation & Account Protections**:
  - `trust proxy` is disabled outside Vercel or explicit `TRUST_PROXY=1`, so spoofed `X-Forwarded-For` headers cannot evade per-IP limits on OTP verification, login, registration, and password recovery.
  - Suspended accounts cannot re-register, have active sessions cleared, and are blocked on login.
  - Non-participant moderators can read a conversation only when it has been flagged (`is_flagged = true`), and moderator reads do not alter participant unread counts.

---

## PoC Verification

- **Privacy Masking & Role Access Matrix**: Verified end-to-end across anonymous, unverified, verified non-owner student, claimant, suspended, poster, and moderator sessions against `GET /api/items`, `GET /api/items/:id`, `GET /api/my-claims`, `GET /api/threads`, `GET /api/media/item/:id`, `GET /api/media/file/:fileKey`, and `GET /api/media/preview/:fileKey`.
- **Upload Ownership Binding & Claim Attachments**: Verified `403` rejection when a third party attempts to attach another user's pending upload as an item photo or avatar, `409` rejection on duplicate attachment, and atomic marking on `POST /api/items`, `POST /api/items/:id/claim`, and `POST /api/items/:id/found-match`.
- **Moderation Flag & Thread Read Isolation**: Verified `POST /api/threads/:id/flag` satisfies `chk_moderation_flags_target_match` (`item_id = NULL` on chat flags), moderators receive `403` on unflagged chats, and inspecting flagged chats returns `200` without clearing participant unread flags.
- **Deletion Queue, Orphan Purge & Lock Safety**: Verified failed storage deletions record errors and retry successfully on subsequent passes, expired maintenance leases return `false`, and pending uploads older than 24 hours purge cleanly.
- **Proxy Spoofing & SQL/TLS Hardening**: Verified direct-server requests cannot bypass rate limits with rotating `X-Forwarded-For` headers, single edge-proxy mode tracks the rightmost hop, JSONB/comment SQL queries rewrite accurately, and `pg.Client` preserves strict `ssl.rejectUnauthorized: true`.

---

## Verification Scope

- **Locally Verified (SQLite + Express + Vite)**:
  - `src/shared/domain.test.ts`, `server/production.test.ts`, `server/security.test.ts` (30 tests passing).
  - `npm run lint` (`tsc --noEmit`), `npm run build` (`vite build`), and live local browser check on `http://localhost:3000`.
- **Not Executed Locally (Requires Live External Credentials)**:
  - Applying `001_initial_schema.sql`, `002_production_hardening.sql`, and `003_security_audit_remediation.sql` against a live Supabase PostgreSQL instance (`npm run db:migrate`), verifying live Storage bucket policies, live SMTP delivery, and live Vercel deployment.
