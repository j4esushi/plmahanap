-- ============================================================================
-- PLMahanap Migration 004: Feedback & bug reports
-- ============================================================================
-- Apply AFTER 003. Idempotent. Stores homepage feedback for moderators.
-- Only the server (service connection) reads or writes this table: RLS is forced
-- and every privilege is revoked from PUBLIC, anon and authenticated.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.feedback (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT,
  email TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('bug', 'suggestion', 'feature', 'general')),
  subject TEXT NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 120),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 10 AND 4000),
  page_url TEXT,
  user_agent TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_feedback_status_created ON public.feedback(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_user ON public.feedback(user_id);

ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.feedback FROM PUBLIC, anon, authenticated;

INSERT INTO public.schema_migrations (version, name)
VALUES ('004_feedback', 'Feedback and bug reports submitted from the homepage')
ON CONFLICT (version) DO NOTHING;
