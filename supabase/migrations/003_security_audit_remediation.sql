-- ============================================================================
-- PLMahanap Migration 003: Security Audit Remediation & Durable Media Integrity
-- ============================================================================
-- Apply AFTER 001_initial_schema.sql and 002_production_hardening.sql.
-- Idempotent and safe for existing installations (preserves all existing data).
-- ============================================================================

-- ── 1. MEDIA UPLOAD OWNERSHIP TRACKING & DURABLE DELETION QUEUE ──────────────

CREATE TABLE IF NOT EXISTS public.media_uploads (
  id UUID PRIMARY KEY,
  file_key TEXT NOT NULL UNIQUE,
  original_storage_path TEXT NOT NULL UNIQUE,
  preview_storage_path TEXT NOT NULL UNIQUE,
  uploader_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'attached', 'purged')),
  attached_entity_type TEXT CHECK (attached_entity_type IN ('item', 'claim', 'profile') OR attached_entity_type IS NULL),
  attached_entity_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attached_at TIMESTAMPTZ,
  purged_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_media_uploads_uploader_status
  ON public.media_uploads(uploader_user_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_media_uploads_pending_cleanup
  ON public.media_uploads(status, created_at)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.media_deletion_jobs (
  id UUID PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('item', 'claim', 'media_upload')),
  entity_id UUID,
  photo_url TEXT,
  original_storage_path TEXT,
  preview_storage_path TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'completed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_media_deletion_jobs_due
  ON public.media_deletion_jobs(status, next_retry_at)
  WHERE status IN ('pending', 'failed');

-- ── 2. ENFORCE RLS + FORCE ROW LEVEL SECURITY ON EVERY PUBLIC TABLE ──────────

DO $$
DECLARE
  tbl_name TEXT;
  target_tables TEXT[] := ARRAY[
    'categories',
    'campus_locations',
    'profiles',
    'otp_codes',
    'sessions',
    'rate_limits',
    'system_meta',
    'schema_migrations',
    'maintenance_locks',
    'items',
    'claims',
    'handover_records',
    'conversations',
    'messages',
    'notifications',
    'moderation_flags',
    'custody_logs',
    'audit_logs',
    'media_uploads',
    'media_deletion_jobs'
  ];
BEGIN
  FOREACH tbl_name IN ARRAY target_tables
  LOOP
    IF to_regclass('public.' || tbl_name) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl_name);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl_name);
    END IF;
  END LOOP;
END $$;

-- ── 3. LEAST-PRIVILEGE SCHEMA, TABLE, SEQUENCE & FUNCTION GRANTS ──────────────

REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.profiles_public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.items_public FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.current_profile_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_verified_student() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_moderator() TO authenticated;

GRANT SELECT ON public.categories TO anon, authenticated;
GRANT SELECT ON public.campus_locations TO anon, authenticated;
GRANT SELECT ON public.items_public TO anon, authenticated;
GRANT SELECT ON public.profiles_public TO authenticated;

-- ── 4. BROAD STORAGE POLICY CLEANUP WITHOUT AFFECTING UNRELATED BUCKETS ──────

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('item-previews', 'item-previews', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('item-originals', 'item-originals', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS item_previews_public_read ON storage.objects;
DROP POLICY IF EXISTS item_originals_public_read ON storage.objects;

DO $$
DECLARE
  pol RECORD;
  combined_expr TEXT;
  has_explicit_bucket_allowlist BOOLEAN;
BEGIN
  FOR pol IN
    SELECT policyname, COALESCE(qual, '') AS qual_expr, COALESCE(with_check, '') AS check_expr
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
  LOOP
    combined_expr := pol.qual_expr || ' ' || pol.check_expr;
    has_explicit_bucket_allowlist :=
      (
        combined_expr ~* 'bucket_id\s*=\s*''[A-Za-z0-9_.-]+'''
        OR combined_expr ~* 'bucket_id\s+IN\s*\(\s*''[A-Za-z0-9_.-]+'''
        OR combined_expr ~* 'bucket_id\s*=\s*ANY\s*\('
      )
      AND combined_expr !~* '\mbucket_id\s+IS\s+NOT\s+NULL\M'
      AND combined_expr !~* '\mbucket_id\s*(<>|!=)\s*'
      AND combined_expr !~* '\mbucket_id\s+I?LIKE\M'
      AND combined_expr !~* '\mbucket_id\s+NOT\s+IN\M'
      AND combined_expr !~* '\mOR\M';

    IF pol.policyname IN ('item_previews_public_read', 'item_originals_public_read')
       OR combined_expr ~* 'item-(previews|originals)'
       OR NOT has_explicit_bucket_allowlist
    THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', pol.policyname);
    END IF;
  END LOOP;
END $$;

-- ── 5. RECORD MIGRATION COMPLETION ONLY AFTER FULL SUCCESS ───────────────────

INSERT INTO public.schema_migrations (version, name)
VALUES (
  '003_security_audit_remediation',
  'Media upload ownership table, durable deletion jobs queue, FORCE RLS, schema/grant hardening, and strict storage policy cleanup'
)
ON CONFLICT (version) DO NOTHING;
