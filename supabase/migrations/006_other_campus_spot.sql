-- 006: "Other spot on campus" for places that are not a listed building (paths, parking, gates).
-- The reporter types a landmark instead of pinning a building. Additive and idempotent.
INSERT INTO public.campus_locations (id, code, label, is_multi_story, pin_x, pin_y, coords_verified, sort_order)
VALUES ('OTHER_SPOT', 'OTHER_SPOT', 'OTHER SPOT ON CAMPUS', false, 50, 50, false, 99)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.schema_migrations (version, name)
VALUES ('006_other_campus_spot', 'Other spot on campus location')
ON CONFLICT (version) DO NOTHING;
