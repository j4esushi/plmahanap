-- ============================================================================
-- PLMahanap Migration 008: Photo evidence for bug reports; "resolved" for bugs only
-- ============================================================================
-- Apply AFTER 007. Additive and idempotent: adds two nullable columns and two checks.
-- No existing rows are changed. The checks are added NOT VALID, so rows written before
-- this migration are never rejected; they apply to every insert and update from now on.
-- ============================================================================

-- Private storage paths of the screenshot attached to a bug report (originals / previews buckets).
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS photo_storage_path TEXT;
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS preview_storage_path TEXT;

-- A bug report must carry a photo.
ALTER TABLE public.feedback DROP CONSTRAINT IF EXISTS chk_feedback_bug_photo;
ALTER TABLE public.feedback
  ADD CONSTRAINT chk_feedback_bug_photo CHECK (kind <> 'bug' OR photo_storage_path IS NOT NULL) NOT VALID;

-- Only bug reports can be marked resolved; other feedback is new or reviewed.
ALTER TABLE public.feedback DROP CONSTRAINT IF EXISTS chk_feedback_resolved_bug_only;
ALTER TABLE public.feedback
  ADD CONSTRAINT chk_feedback_resolved_bug_only CHECK (status <> 'resolved' OR kind = 'bug') NOT VALID;

INSERT INTO public.schema_migrations (version, name)
VALUES ('008_feedback_bug_photo', 'Required photo on bug reports; resolved status for bug reports only')
ON CONFLICT (version) DO NOTHING;
