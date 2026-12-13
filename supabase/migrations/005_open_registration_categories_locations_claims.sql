-- 005: open registration to any email provider, "Other" item category, corrected campus
-- map pins, and claim decision timestamps. Additive and idempotent: no rows are deleted.

-- ── 1. Any email provider; one account per address (case-insensitive) ─────────────────
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_email_check;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_email_format_check') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_email_format_check
      CHECK (email = lower(btrim(email)) AND char_length(email) <= 254 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS profiles_email_lower_key ON public.profiles (lower(email));

-- ── 2. "Other" category with a person-entered name ────────────────────────────────────
INSERT INTO public.categories (id, name, sort_order)
VALUES ('other', 'Other', 7)
ON CONFLICT DO NOTHING;

ALTER TABLE public.items ADD COLUMN IF NOT EXISTS category_other TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'items_category_other_check') THEN
    ALTER TABLE public.items
      ADD CONSTRAINT items_category_other_check
      CHECK (
        (category = 'Other' AND category_other IS NOT NULL AND char_length(btrim(category_other)) BETWEEN 2 AND 60)
        OR (category <> 'Other' AND category_other IS NULL)
      );
  END IF;
END $$;

-- ── 3. Campus map pins traced from the labelled campus map; UAC is single-level ───────
UPDATE public.campus_locations AS c
SET pin_x = v.pin_x, pin_y = v.pin_y, is_multi_story = v.is_multi_story, coords_verified = true
FROM (VALUES
  ('PLM_FACADE', 24::double precision, 87::double precision, true),
  ('UAC', 33, 77, false),
  ('GEE', 22.5, 55, true),
  ('TB', 46, 64, false),
  ('CHAPEL', 23, 21, false),
  ('GAZEBO', 56, 32, false),
  ('GCA', 45, 95, true),
  ('PLM_FIELD', 56, 51, false)
) AS v(code, pin_x, pin_y, is_multi_story)
WHERE c.code = v.code;

-- ── 4. Who decided a claim, and when ─────────────────────────────────────────────────
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS finder_verified_at TIMESTAMPTZ;
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS finder_verified_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS approved_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS rejected_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ;

-- Backfill timestamps for claims already decided, from their last update.
UPDATE public.claims SET returned_at = updated_at WHERE status = 'returned' AND returned_at IS NULL;
UPDATE public.claims SET approved_at = updated_at WHERE status IN ('approved', 'returned') AND approved_at IS NULL;
UPDATE public.claims SET rejected_at = updated_at WHERE status IN ('declined', 'not_my_item') AND rejected_at IS NULL;

INSERT INTO public.schema_migrations (version, name)
VALUES ('005_open_registration_categories_locations_claims', 'Any email provider, Other category, map pins, claim decision timestamps')
ON CONFLICT (version) DO NOTHING;
