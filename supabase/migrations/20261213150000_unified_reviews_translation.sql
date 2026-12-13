-- Migration: 20261213150000_unified_reviews_translation.sql
-- Purpose: Unify public.comments & public.dish_reviews into public.unified_reviews (Zero Data Loss),
--          support permanent bilingual VI <-> EN translation caching, multi-dish tagging, and strict RLS.

-- 1. Helper for deterministic Vietnamese vs English detection during initial migration backfill
CREATE OR REPLACE FUNCTION public._mamcom_detect_review_lang(p_text text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_txt text := coalesce(p_text, '');
BEGIN
  -- Any Vietnamese Unicode diacritic -> definitely Vietnamese
  IF v_txt ~ '[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ]' THEN
    RETURN 'vi';
  END IF;
  -- Unaccented Vietnamese & Gen Z review slang words (excluding English words like 'the')
  IF lower(v_txt) ~ '\m(tui|nma|rcm|ngon|khong|hok|shop|mon|canh|thit|rau|bap|cam on|phet|luon|chuan|chua|nhat|com)\M' THEN
    RETURN 'vi';
  END IF;
  IF lower(v_txt) ~ '\m(good|pretty|great|nice|fresh|tasty|delicious|amazing|love|fast|delivery|food|pork|chicken|soup|meal|easy|recommend)\M' THEN
    RETURN 'en';
  END IF;
  RETURN 'vi';
END;
$function$;

REVOKE ALL ON FUNCTION public._mamcom_detect_review_lang(text) FROM PUBLIC;

-- 2. Unified Reviews table (Single Source of Truth, Zero PII)
CREATE TABLE IF NOT EXISTS public.unified_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_key TEXT UNIQUE,
  author_name TEXT NOT NULL DEFAULT '',
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  content TEXT NOT NULL CHECK (char_length(trim(content)) >= 1 AND char_length(content) <= 1000),
  lang_orig TEXT NOT NULL DEFAULT 'vi' CHECK (lang_orig IN ('vi', 'en')),
  content_vi TEXT,
  content_en TEXT,
  dish_keys JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(dish_keys) = 'array'),
  photos JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(photos) = 'array'),
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  owner_reply TEXT,
  owner_reply_vi TEXT,
  owner_reply_en TEXT,
  owner_reply_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  has_exact_time BOOLEAN NOT NULL DEFAULT TRUE
);

-- 3. Performance Indexes (Latest sorting & fast @> dish_key array containment)
CREATE INDEX IF NOT EXISTS idx_unified_reviews_created_at
  ON public.unified_reviews (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_unified_reviews_dish_keys_gin
  ON public.unified_reviews USING GIN (dish_keys);

-- 4. RLS & Privileges: Public SELECT only; all writes/deletes strictly through Service Role Key
ALTER TABLE public.unified_reviews ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.unified_reviews FROM PUBLIC;
REVOKE ALL ON TABLE public.unified_reviews FROM anon, authenticated;
GRANT SELECT ON TABLE public.unified_reviews TO anon, authenticated;
GRANT ALL ON TABLE public.unified_reviews TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_policy
     WHERE polrelid = 'public.unified_reviews'::regclass
       AND polname = 'unified_reviews public select'
  ) THEN
    CREATE POLICY "unified_reviews public select"
      ON public.unified_reviews
      FOR SELECT
      TO anon, authenticated
      USING (true);
  END IF;
END $$;

-- 5. Ensure Storage bucket 'review-photos' is public READ ONLY for anon/authenticated (no anon write/delete)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'review-photos',
  'review-photos',
  true,
  524288,
  ARRAY['image/webp', 'image/jpeg', 'image/png']
)
ON CONFLICT (id) DO UPDATE
  SET public = true,
      file_size_limit = 524288,
      allowed_mime_types = ARRAY['image/webp', 'image/jpeg', 'image/png'];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_policy
     WHERE polrelid = 'storage.objects'::regclass
       AND polname = 'review-photos public read'
  ) THEN
    CREATE POLICY "review-photos public read"
      ON storage.objects
      FOR SELECT
      TO anon, authenticated
      USING (bucket_id = 'review-photos');
  END IF;
END $$;

-- 6. Idempotent Backfill from public.comments (preserve all photos, replies, timestamps, empty author_name)
INSERT INTO public.unified_reviews (
  legacy_key,
  author_name,
  rating,
  content,
  lang_orig,
  content_vi,
  content_en,
  dish_keys,
  photos,
  is_verified,
  owner_reply,
  owner_reply_vi,
  owner_reply_en,
  owner_reply_at,
  created_at,
  has_exact_time
)
SELECT
  'comment:' || c.id::text AS legacy_key,
  trim(coalesce(c.name, '')) AS author_name,
  greatest(1, least(5, coalesce(c.rating, 5)))::smallint AS rating,
  trim(c.text) AS content,
  public._mamcom_detect_review_lang(c.text) AS lang_orig,
  CASE WHEN public._mamcom_detect_review_lang(c.text) = 'vi' THEN trim(c.text) ELSE NULL END AS content_vi,
  CASE WHEN public._mamcom_detect_review_lang(c.text) = 'en' THEN trim(c.text) ELSE NULL END AS content_en,
  '[]'::jsonb AS dish_keys,
  CASE
    WHEN c.photos IS NOT NULL AND jsonb_typeof(c.photos) = 'array' AND jsonb_array_length(c.photos) > 0 THEN c.photos
    WHEN c.img IS NOT NULL AND length(trim(c.img)) > 0 THEN jsonb_build_array(trim(c.img))
    ELSE '[]'::jsonb
  END AS photos,
  coalesce(c.is_verified, false) AS is_verified,
  NULLIF(trim(coalesce(c.owner_reply, '')), '') AS owner_reply,
  CASE
    WHEN NULLIF(trim(coalesce(c.owner_reply, '')), '') IS NOT NULL
         AND public._mamcom_detect_review_lang(c.owner_reply) = 'vi'
    THEN trim(c.owner_reply)
    ELSE NULL
  END AS owner_reply_vi,
  CASE
    WHEN NULLIF(trim(coalesce(c.owner_reply, '')), '') IS NOT NULL
         AND public._mamcom_detect_review_lang(c.owner_reply) = 'en'
    THEN trim(c.owner_reply)
    ELSE NULL
  END AS owner_reply_en,
  c.owner_reply_at,
  coalesce(CASE WHEN c.ts > 1000000000 THEN to_timestamp(c.ts) END, c.created_at, NOW()) AS created_at,
  true AS has_exact_time
FROM public.comments c
WHERE coalesce(c.is_deleted, false) = false
  AND char_length(trim(coalesce(c.text, ''))) >= 1
ON CONFLICT (legacy_key) DO NOTHING;

-- 7. Idempotent Backfill from public.dish_reviews (preserve dish_key -> dish_keys array)
INSERT INTO public.unified_reviews (
  legacy_key,
  author_name,
  rating,
  content,
  lang_orig,
  content_vi,
  content_en,
  dish_keys,
  photos,
  is_verified,
  owner_reply,
  owner_reply_vi,
  owner_reply_en,
  owner_reply_at,
  created_at,
  has_exact_time
)
SELECT
  'dish_review:' || d.id::text AS legacy_key,
  trim(coalesce(d.name, '')) AS author_name,
  greatest(1, least(5, coalesce(d.rating, 5)))::smallint AS rating,
  trim(d.text) AS content,
  public._mamcom_detect_review_lang(d.text) AS lang_orig,
  CASE WHEN public._mamcom_detect_review_lang(d.text) = 'vi' THEN trim(d.text) ELSE NULL END AS content_vi,
  CASE WHEN public._mamcom_detect_review_lang(d.text) = 'en' THEN trim(d.text) ELSE NULL END AS content_en,
  CASE
    WHEN length(trim(coalesce(d.dish_key, ''))) > 0 THEN jsonb_build_array(trim(d.dish_key))
    ELSE '[]'::jsonb
  END AS dish_keys,
  CASE
    WHEN d.photos IS NOT NULL AND jsonb_typeof(d.photos) = 'array' THEN d.photos
    ELSE '[]'::jsonb
  END AS photos,
  coalesce(d.is_verified, false) AS is_verified,
  NULLIF(trim(coalesce(d.owner_reply, '')), '') AS owner_reply,
  CASE
    WHEN NULLIF(trim(coalesce(d.owner_reply, '')), '') IS NOT NULL
         AND public._mamcom_detect_review_lang(d.owner_reply) = 'vi'
    THEN trim(d.owner_reply)
    ELSE NULL
  END AS owner_reply_vi,
  CASE
    WHEN NULLIF(trim(coalesce(d.owner_reply, '')), '') IS NOT NULL
         AND public._mamcom_detect_review_lang(d.owner_reply) = 'en'
    THEN trim(d.owner_reply)
    ELSE NULL
  END AS owner_reply_en,
  d.owner_reply_at,
  coalesce(CASE WHEN d.ts > 1000000000 THEN to_timestamp(d.ts) END, d.created_at, NOW()) AS created_at,
  true AS has_exact_time
FROM public.dish_reviews d
WHERE coalesce(d.is_deleted, false) = false
  AND char_length(trim(coalesce(d.text, ''))) >= 1
ON CONFLICT (legacy_key) DO NOTHING;

-- Backup tables public.comments and public.dish_reviews intentionally retained untouched.
