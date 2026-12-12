-- ============================================================================
-- PLMahanap Migration 002: Production Hardening, Least-Privilege Grants & Locks
-- ============================================================================
-- Apply AFTER 001_initial_schema.sql.
-- Safe for existing installations (idempotent DDL; preserves all existing rows).
-- ============================================================================

-- ── 1. VERSIONED MIGRATION TRACKING ──────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

-- ── 2. DISTRIBUTED MAINTENANCE LOCKS (PGBOUNCER TRANSACTION-POOLER SAFE) ──────

CREATE TABLE IF NOT EXISTS public.maintenance_locks (
  lock_name TEXT PRIMARY KEY,
  owner_token TEXT NOT NULL,
  locked_until TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.maintenance_locks ENABLE ROW LEVEL SECURITY;

-- ── 3. STORAGE MEDIA LOOKUP, INTEGRITY CONSTRAINTS & FLAG DEDUPLICATION ───────

CREATE INDEX IF NOT EXISTS idx_items_photo_storage_path
  ON public.items(photo_storage_path)
  WHERE photo_storage_path IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_items_preview_storage_path
  ON public.items(preview_storage_path)
  WHERE preview_storage_path IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_claims_proof_storage_path
  ON public.claims(proof_storage_path)
  WHERE proof_storage_path IS NOT NULL;

DO $$
DECLARE
  invalid_flag_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO invalid_flag_count
  FROM public.moderation_flags
  WHERE NOT (
    (target_type = 'listing' AND item_id IS NOT NULL AND conversation_id IS NULL)
    OR
    (target_type = 'chat' AND conversation_id IS NOT NULL AND item_id IS NULL)
  );

  IF invalid_flag_count > 0 THEN
    RAISE EXCEPTION
      'Cannot apply chk_moderation_flags_target_match: % row(s) in public.moderation_flags violate target_type/item_id/conversation_id integrity. Inspect and repair those rows before re-running 002_production_hardening.',
      invalid_flag_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_moderation_flags_target_match'
      AND conrelid = 'public.moderation_flags'::regclass
  ) THEN
    ALTER TABLE public.moderation_flags
      ADD CONSTRAINT chk_moderation_flags_target_match CHECK (
        (target_type = 'listing' AND item_id IS NOT NULL AND conversation_id IS NULL)
        OR
        (target_type = 'chat' AND conversation_id IS NOT NULL AND item_id IS NULL)
      );
  END IF;
END $$;

-- Safely resolve historical duplicate open moderation flags without deleting rows:
-- retain the earliest open report per (target, reported_by_user_id) and mark newer
-- duplicates as 'dismissed' so required unique indexes always succeed atomically.
WITH ranked_listing_flags AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY item_id, reported_by_user_id
      ORDER BY created_at ASC, id ASC
    ) AS rn
  FROM public.moderation_flags
  WHERE target_type = 'listing' AND status = 'open' AND item_id IS NOT NULL
)
UPDATE public.moderation_flags f
SET
  status = 'dismissed',
  notes = f.notes || ' [Auto-dismissed duplicate open listing flag during 002_production_hardening]',
  updated_at = NOW()
FROM ranked_listing_flags r
WHERE f.id = r.id AND r.rn > 1;

WITH ranked_chat_flags AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY conversation_id, reported_by_user_id
      ORDER BY created_at ASC, id ASC
    ) AS rn
  FROM public.moderation_flags
  WHERE target_type = 'chat' AND status = 'open' AND conversation_id IS NOT NULL
)
UPDATE public.moderation_flags f
SET
  status = 'dismissed',
  notes = f.notes || ' [Auto-dismissed duplicate open chat flag during 002_production_hardening]',
  updated_at = NOW()
FROM ranked_chat_flags r
WHERE f.id = r.id AND r.rn > 1;

-- Enforce unique open moderation flags unconditionally (never swallow errors or skip).
CREATE UNIQUE INDEX IF NOT EXISTS idx_moderation_flags_open_listing
  ON public.moderation_flags(item_id, reported_by_user_id)
  WHERE target_type = 'listing' AND status = 'open' AND item_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_moderation_flags_open_chat
  ON public.moderation_flags(conversation_id, reported_by_user_id)
  WHERE target_type = 'chat' AND status = 'open' AND conversation_id IS NOT NULL;

-- ── 4. RLS DEFENSE-IN-DEPTH HELPERS & STRICT POLICIES ────────────────────────

-- Remove legacy caller-controlled comparison helpers & unused direct-write policies
DROP POLICY IF EXISTS profiles_self_or_mod_select ON public.profiles;
DROP POLICY IF EXISTS profiles_self_update ON public.profiles;
DROP POLICY IF EXISTS items_verified_student_insert ON public.items;
DROP POLICY IF EXISTS items_owner_or_mod_update ON public.items;
DROP POLICY IF EXISTS claims_verified_student_insert ON public.claims;
DROP POLICY IF EXISTS messages_participants_insert ON public.messages;
DROP POLICY IF EXISTS notifications_self_update ON public.notifications;
DROP POLICY IF EXISTS moderation_flags_verified_insert ON public.moderation_flags;
DROP POLICY IF EXISTS moderation_flags_mod_update ON public.moderation_flags;

DROP FUNCTION IF EXISTS public.profile_immutable_fields_unchanged(UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.owner_item_workflow_unchanged(UUID, TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, UUID, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.notification_content_unchanged(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ);

CREATE OR REPLACE FUNCTION public.current_profile_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id FROM public.profiles WHERE auth_user_id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_verified_student()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE auth_user_id = auth.uid() AND is_verified = TRUE AND is_suspended = FALSE
  );
$$;

CREATE OR REPLACE FUNCTION public.is_moderator()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE auth_user_id = auth.uid() AND role = 'moderator' AND is_verified = TRUE AND is_suspended = FALSE
  );
$$;

DROP POLICY IF EXISTS items_public_non_archived_read ON public.items;
CREATE POLICY items_public_non_archived_read ON public.items
  FOR SELECT TO authenticated
  USING (status <> 'archived' OR user_id = public.current_profile_id() OR public.is_moderator());

-- ── 5. SAFE VIEWS & LEAST-PRIVILEGE POSTGRESQL GRANTS ────────────────────────

CREATE OR REPLACE VIEW public.profiles_public
WITH (security_barrier = true) AS
SELECT
  p.id,
  p.full_name,
  p.nickname,
  p.email,
  p.college,
  p.avatar_url,
  p.role,
  p.is_verified,
  p.is_suspended,
  p.preferred_contact,
  p.notif_claim_updates,
  p.notif_smart_alerts,
  p.created_at,
  p.updated_at
FROM public.profiles p
WHERE p.auth_user_id = auth.uid() OR public.is_moderator();

CREATE OR REPLACE VIEW public.items_public
WITH (security_barrier = true) AS
SELECT
  i.id,
  i.ticket_id,
  i.user_id,
  i.type,
  i.status,
  i.title,
  i.category,
  i.building,
  i.floor,
  i.landmark,
  i.pin_x,
  i.pin_y,
  i.event_at,
  i.description,
  i.custody,
  i.desk_location,
  i.id_name_mask,
  (i.security_question IS NOT NULL) AS has_security_question,
  CASE
    WHEN i.photo_url IS NULL THEN NULL
    WHEN i.is_privacy_blurred THEN '/api/media/item/' || i.id::text || '?variant=preview'
    WHEN i.photo_url LIKE '/assets/%' THEN i.photo_url
    ELSE '/api/media/item/' || i.id::text || '?variant=preview'
  END AS public_photo_url,
  i.is_privacy_blurred,
  i.auto_archives_at,
  i.picked_up_at,
  i.created_at,
  i.updated_at
FROM public.items i
WHERE i.status <> 'archived';

-- Express executes domain logic via service_role / postgres.
-- Revoke all direct table/sequence/function privileges from anon & authenticated,
-- then grant strictly the read-only catalog & safe views needed.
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

-- ── 6. PRIVATE PREVIEW & ORIGINAL STORAGE BUCKETS ─────────────────────────────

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
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND (
        policyname IN ('item_previews_public_read', 'item_originals_public_read')
        OR COALESCE(qual, '') ~* 'item-(previews|originals)'
        OR COALESCE(with_check, '') ~* 'item-(previews|originals)'
        OR (
          COALESCE(qual, '') !~* '\mbucket_id\M'
          AND COALESCE(with_check, '') !~* '\mbucket_id\M'
        )
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', pol.policyname);
  END LOOP;
END $$;

-- ── 7. RECORD MIGRATION COMPLETION ONLY AFTER FULL SUCCESS ───────────────────

INSERT INTO public.schema_migrations (version, name)
VALUES (
  '002_production_hardening',
  'Migration tracking, maintenance locks, media indexes, flag constraints, private preview bucket, strict RLS & least-privilege grants'
)
ON CONFLICT (version) DO NOTHING;
