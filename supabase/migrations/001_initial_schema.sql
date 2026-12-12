-- ============================================================================
-- PLMahanap Supabase PostgreSQL Schema, Storage Buckets & Row Level Security
-- ============================================================================
-- Primary production schema for Pamantasan ng Lungsod ng Maynila Lost & Found.
-- Safe to run multiple times (idempotent DDL + ON CONFLICT seed upserts).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── 1. REFERENCE TABLES ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.campus_locations (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL UNIQUE,
  is_multi_story BOOLEAN NOT NULL DEFAULT FALSE,
  pin_x DOUBLE PRECISION NOT NULL DEFAULT 50 CHECK (pin_x >= 0 AND pin_x <= 100),
  pin_y DOUBLE PRECISION NOT NULL DEFAULT 50 CHECK (pin_y >= 0 AND pin_y <= 100),
  coords_verified BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

INSERT INTO public.categories (id, name, sort_order) VALUES
  ('ids-cards', 'IDs & Cards', 1),
  ('electronics', 'Electronics', 2),
  ('tumblers', 'Tumblers', 3),
  ('wallets-bags', 'Wallets & Bags', 4),
  ('books-notes', 'Books & Notes', 5),
  ('accessories', 'Accessories', 6)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  sort_order = EXCLUDED.sort_order;

INSERT INTO public.campus_locations (id, code, label, is_multi_story, pin_x, pin_y, coords_verified, sort_order) VALUES
  ('PLM_FACADE', 'PLM_FACADE', 'PLM FACADE', TRUE, 50, 50, FALSE, 1),
  ('UAC', 'UAC', 'UNIV. ACTIVITY CENTER (UAC)', TRUE, 50, 50, FALSE, 2),
  ('RAJAH_SULAYMAN_GYM', 'RAJAH_SULAYMAN_GYM', 'RAJAH SULAYMAN GYM', TRUE, 79, 17, TRUE, 3),
  ('GEE', 'GEE', 'GUSALING EJERCITO (GEE)', TRUE, 50, 50, FALSE, 4),
  ('TB', 'TB', 'TANGHALANG BAYAN (TB)', FALSE, 50, 50, FALSE, 5),
  ('GL', 'GL', 'GUSALING LACSON (GL)', TRUE, 61, 17, TRUE, 6),
  ('CHAPEL', 'CHAPEL', 'UNIVERSITY CHAPEL', FALSE, 50, 50, FALSE, 7),
  ('GA', 'GA', 'GUSALING ATIENZA (GA)', TRUE, 17, 58, TRUE, 8),
  ('CANTEEN', 'CANTEEN', 'UNIVERSITY CANTEEN', FALSE, 57, 82, TRUE, 9),
  ('GV', 'GV', 'GUSALING VILLEGAS (GV)', TRUE, 50, 90, TRUE, 10),
  ('GK', 'GK', 'GUSALING KATIPUNAN (GK)', TRUE, 73, 78, TRUE, 11),
  ('JAA', 'JAA', 'JUSTO ALBERT AUDITORIUM (JAA)', FALSE, 51, 17, TRUE, 12),
  ('GAZEBO', 'GAZEBO', 'GAZEBO (1 - 20)', FALSE, 50, 50, FALSE, 13),
  ('GCA', 'GCA', 'GUSALING CORAZON AQUINO (GCA)', TRUE, 50, 50, FALSE, 14),
  ('GB', 'GB', 'GUSALING BAGATSING (GB)', TRUE, 82, 51, TRUE, 15),
  ('PLM_FIELD', 'PLM_FIELD', 'PLM FIELD', FALSE, 50, 50, FALSE, 16)
ON CONFLICT (id) DO UPDATE SET
  code = EXCLUDED.code,
  label = EXCLUDED.label,
  is_multi_story = EXCLUDED.is_multi_story,
  pin_x = EXCLUDED.pin_x,
  pin_y = EXCLUDED.pin_y,
  coords_verified = EXCLUDED.coords_verified,
  sort_order = EXCLUDED.sort_order;

-- ── 2. CORE USER & AUTH TABLES ──────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  nickname TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email ~* '@plm\.edu\.ph$'),
  college TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '/assets/images/avatar-maki.jpg',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'moderator')),
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  preferred_contact TEXT NOT NULL DEFAULT 'PLM Email & In-App Alerts',
  notif_claim_updates BOOLEAN NOT NULL DEFAULT TRUE,
  notif_smart_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.otp_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'password_reset')),
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sessions (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.system_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 3. ITEMS, CLAIMS & HANDOVER DOMAIN TABLES ───────────────────────────────

CREATE TABLE IF NOT EXISTS public.items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('lost', 'found')),
  status TEXT NOT NULL CHECK (
    status IN ('unclaimed', 'missing', 'verification_pending', 'claim_approved', 'returned', 'closed', 'archived')
  ),
  title TEXT NOT NULL,
  category TEXT NOT NULL REFERENCES public.categories(name) ON UPDATE CASCADE,
  building TEXT NOT NULL REFERENCES public.campus_locations(id) ON UPDATE CASCADE,
  floor TEXT,
  landmark TEXT NOT NULL,
  pin_x DOUBLE PRECISION NOT NULL DEFAULT 50 CHECK (pin_x >= 0 AND pin_x <= 100),
  pin_y DOUBLE PRECISION NOT NULL DEFAULT 50 CHECK (pin_y >= 0 AND pin_y <= 100),
  event_at TIMESTAMPTZ NOT NULL,
  description TEXT NOT NULL,
  distinguishing_details TEXT,
  custody TEXT CHECK (custody IN ('with_finder', 'surrendered') OR custody IS NULL),
  desk_location TEXT,
  handover_notes TEXT,
  id_printed_name TEXT,
  id_name_mask TEXT,
  security_question TEXT,
  photo_url TEXT,
  preview_photo_url TEXT,
  photo_storage_path TEXT,
  preview_storage_path TEXT,
  is_privacy_blurred BOOLEAN NOT NULL DEFAULT FALSE,
  auto_archives_at TIMESTAMPTZ NOT NULL,
  purge_photo_at TIMESTAMPTZ,
  picked_up_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  picked_up_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_code TEXT NOT NULL UNIQUE,
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  claimant_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('ownership_claim', 'found_match')),
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'approved', 'declined', 'revoked', 'returned', 'not_my_item')
  ),
  security_answer TEXT NOT NULL,
  checklist_marks_own BOOLEAN NOT NULL DEFAULT FALSE,
  checklist_verified_email BOOLEAN NOT NULL DEFAULT FALSE,
  checklist_truthful BOOLEAN NOT NULL DEFAULT FALSE,
  proof_photo_url TEXT,
  proof_storage_path TEXT,
  custody TEXT CHECK (custody IN ('with_finder', 'surrendered') OR custody IS NULL),
  desk_location TEXT,
  handover_pin_hash TEXT,
  handover_pin_encrypted TEXT,
  pin_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_claims_one_approved_per_item
  ON public.claims(item_id)
  WHERE status = 'approved';

CREATE UNIQUE INDEX IF NOT EXISTS idx_claims_one_ownership_attempt
  ON public.claims(item_id, claimant_user_id)
  WHERE kind = 'ownership_claim';

CREATE TABLE IF NOT EXISTS public.handover_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  claim_id UUID NOT NULL UNIQUE REFERENCES public.claims(id) ON DELETE CASCADE,
  owner_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  finder_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  pin_hash TEXT,
  pin_encrypted TEXT,
  attempts_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending_pin', 'completed', 'revoked', 'locked')),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 4. CONVERSATIONS, MESSAGES, NOTIFICATIONS & GOVERNANCE ──────────────────

CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  claim_id UUID REFERENCES public.claims(id) ON DELETE SET NULL,
  owner_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  finder_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  is_flagged BOOLEAN NOT NULL DEFAULT FALSE,
  flag_reason TEXT,
  flagged_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  flag_status TEXT NOT NULL DEFAULT 'none' CHECK (flag_status IN ('none', 'open', 'dismissed', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link_path TEXT NOT NULL DEFAULT '/browse',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.moderation_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_code TEXT NOT NULL UNIQUE,
  target_type TEXT NOT NULL CHECK (target_type IN ('listing', 'chat')),
  item_id UUID REFERENCES public.items(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE CASCADE,
  reported_by_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  notes TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'archived', 'dismissed')),
  resolved_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_moderation_flags_target_match CHECK (
    (target_type = 'listing' AND item_id IS NOT NULL AND conversation_id IS NULL)
    OR
    (target_type = 'chat' AND conversation_id IS NOT NULL AND item_id IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.custody_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  custody_state TEXT,
  desk_location TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 5. INDEXES ──────────────────────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_auth_user_id ON public.profiles(auth_user_id);
CREATE INDEX IF NOT EXISTS idx_otp_email_purpose ON public.otp_codes(email, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON public.sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_items_status_created ON public.items(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_building ON public.items(building);
CREATE INDEX IF NOT EXISTS idx_items_user ON public.items(user_id);
CREATE INDEX IF NOT EXISTS idx_items_purge_due ON public.items(status, purge_photo_at) WHERE purge_photo_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_claims_item ON public.claims(item_id);
CREATE INDEX IF NOT EXISTS idx_claims_claimant ON public.claims(claimant_user_id);
CREATE INDEX IF NOT EXISTS idx_conversations_participants ON public.conversations(owner_user_id, finder_user_id);
CREATE INDEX IF NOT EXISTS idx_conversations_claim ON public.conversations(claim_id);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON public.messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON public.notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_moderation_flags_status ON public.moderation_flags(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_custody_logs_item ON public.custody_logs(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs(actor_user_id, created_at DESC);

-- ── 6. ROW LEVEL SECURITY (RLS), SAFE VIEWS & EFFECTIVE GRANTS ───────────────

-- Remove any legacy caller-controlled comparison helpers (including the password_hash oracle)
DROP POLICY IF EXISTS profiles_self_update ON public.profiles;
DROP POLICY IF EXISTS items_owner_or_mod_update ON public.items;
DROP POLICY IF EXISTS notifications_self_update ON public.notifications;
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

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campus_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.handover_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custody_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Reference catalogs: public read-only
DROP POLICY IF EXISTS categories_public_read ON public.categories;
CREATE POLICY categories_public_read ON public.categories
  FOR SELECT TO anon, authenticated USING (TRUE);

DROP POLICY IF EXISTS campus_locations_public_read ON public.campus_locations;
CREATE POLICY campus_locations_public_read ON public.campus_locations
  FOR SELECT TO anon, authenticated USING (TRUE);

-- Profiles: base table holds password_hash and is inaccessible to anon/authenticated;
-- direct profile updates via PostgREST are unsupported (Express uses service_role).
-- Safe view public.profiles_public exposes only non-credential fields.
DROP POLICY IF EXISTS profiles_self_or_mod_select ON public.profiles;
DROP POLICY IF EXISTS profiles_self_update ON public.profiles;

-- Items: guests & students cannot write directly via PostgREST; Express executes all mutations via service_role.
DROP POLICY IF EXISTS items_public_non_archived_read ON public.items;
CREATE POLICY items_public_non_archived_read ON public.items
  FOR SELECT TO authenticated
  USING (status <> 'archived' OR user_id = public.current_profile_id() OR public.is_moderator());

DROP POLICY IF EXISTS items_verified_student_insert ON public.items;
DROP POLICY IF EXISTS items_owner_or_mod_update ON public.items;

-- Claims: visible strictly to claimant, post author, or moderators; all writes server-side via Express
DROP POLICY IF EXISTS claims_participants_read ON public.claims;
CREATE POLICY claims_participants_read ON public.claims
  FOR SELECT TO authenticated
  USING (
    claimant_user_id = public.current_profile_id()
    OR EXISTS (SELECT 1 FROM public.items i WHERE i.id = item_id AND i.user_id = public.current_profile_id())
    OR public.is_moderator()
  );

DROP POLICY IF EXISTS claims_verified_student_insert ON public.claims;

-- Handover records: strict participant visibility; pin hashes/ciphertexts hidden
DROP POLICY IF EXISTS handover_records_participants_read ON public.handover_records;
CREATE POLICY handover_records_participants_read ON public.handover_records
  FOR SELECT TO authenticated
  USING (
    owner_user_id = public.current_profile_id()
    OR finder_user_id = public.current_profile_id()
    OR public.is_moderator()
  );

-- Conversations & Messages: strictly participant-only (or moderator on flagged chats); all writes server-side via Express
DROP POLICY IF EXISTS conversations_participants_read ON public.conversations;
CREATE POLICY conversations_participants_read ON public.conversations
  FOR SELECT TO authenticated
  USING (
    owner_user_id = public.current_profile_id()
    OR finder_user_id = public.current_profile_id()
    OR (is_flagged = TRUE AND public.is_moderator())
  );

DROP POLICY IF EXISTS messages_participants_read ON public.messages;
CREATE POLICY messages_participants_read ON public.messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_id
        AND (
          c.owner_user_id = public.current_profile_id()
          OR c.finder_user_id = public.current_profile_id()
          OR (c.is_flagged = TRUE AND public.is_moderator())
        )
    )
  );

DROP POLICY IF EXISTS messages_participants_insert ON public.messages;

-- Notifications: strict owner-only read; all writes/updates server-side via Express
DROP POLICY IF EXISTS notifications_self_read ON public.notifications;
CREATE POLICY notifications_self_read ON public.notifications
  FOR SELECT TO authenticated
  USING (user_id = public.current_profile_id());

DROP POLICY IF EXISTS notifications_self_update ON public.notifications;

-- Moderation Flags, Custody Logs & Audit Logs
DROP POLICY IF EXISTS moderation_flags_mod_or_reporter_read ON public.moderation_flags;
CREATE POLICY moderation_flags_mod_or_reporter_read ON public.moderation_flags
  FOR SELECT TO authenticated
  USING (reported_by_user_id = public.current_profile_id() OR public.is_moderator());

DROP POLICY IF EXISTS moderation_flags_verified_insert ON public.moderation_flags;
DROP POLICY IF EXISTS moderation_flags_mod_update ON public.moderation_flags;

DROP POLICY IF EXISTS custody_logs_owner_or_mod_read ON public.custody_logs;
CREATE POLICY custody_logs_owner_or_mod_read ON public.custody_logs
  FOR SELECT TO authenticated
  USING (
    actor_user_id = public.current_profile_id()
    OR EXISTS (SELECT 1 FROM public.items i WHERE i.id = item_id AND i.user_id = public.current_profile_id())
    OR public.is_moderator()
  );

DROP POLICY IF EXISTS audit_logs_mod_read ON public.audit_logs;
CREATE POLICY audit_logs_mod_read ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.is_moderator());

-- Safe read views with security_barrier=true (owner-executed projection views so base
-- profiles/items SELECT privileges remain revoked from anon/authenticated; never expose
-- password_hash, private item fields, raw storage paths, or original-image URLs).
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

-- Least-privilege PostgreSQL grants: Express uses service_role/postgres;
-- anon & authenticated cannot write directly to any domain table or read credentials.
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

-- ── 7. SUPABASE STORAGE BUCKETS & POLICIES (BOTH PRIVATE) ─────────────────────

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('item-previews', 'item-previews', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('item-originals', 'item-originals', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Remove obsolete or overly broad policies that affect item-previews or item-originals,
-- without altering policies explicitly scoped to unrelated buckets.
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

-- ── 8. RECORD MIGRATION COMPLETION ONLY AFTER FULL SUCCESS ───────────────────

INSERT INTO public.schema_migrations (version, name)
VALUES ('001_initial_schema', 'Initial Supabase PostgreSQL schema, private storage buckets, RLS, and least-privilege grants')
ON CONFLICT (version) DO NOTHING;
