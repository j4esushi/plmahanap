-- 007: Let a signed-in user change their login email after verifying the new address.
-- Additive and idempotent: widens the OTP purpose list and ties email-change codes to one account.
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.otp_codes DROP CONSTRAINT IF EXISTS otp_codes_purpose_check;
ALTER TABLE public.otp_codes
  ADD CONSTRAINT otp_codes_purpose_check CHECK (purpose IN ('verify_email', 'password_reset', 'change_email'));

-- An email-change code always belongs to exactly one account.
ALTER TABLE public.otp_codes DROP CONSTRAINT IF EXISTS otp_codes_change_email_user_check;
ALTER TABLE public.otp_codes
  ADD CONSTRAINT otp_codes_change_email_user_check CHECK (purpose <> 'change_email' OR user_id IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_otp_user_purpose ON public.otp_codes(user_id, purpose, created_at DESC) WHERE user_id IS NOT NULL;

INSERT INTO public.schema_migrations (version, name)
VALUES ('007_email_change', 'Verified email change for existing accounts')
ON CONFLICT (version) DO NOTHING;
