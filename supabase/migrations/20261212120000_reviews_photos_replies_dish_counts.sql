-- Migration: 20261212120000_reviews_photos_replies_dish_counts.sql
-- Mâm Cơm: Public review-photos storage bucket, multi-photo/verified/reply columns on reviews, and public zero-PII dish order counts RPC

-- 1. Public Storage Bucket 'review-photos' (Public READ only; uploads/deletes strictly via Service Role Key in Vercel API)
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

-- 2. Extend public.comments with photos (JSONB array), is_verified, owner_reply, owner_reply_at, created_at
ALTER TABLE public.comments
  ADD COLUMN IF NOT EXISTS photos JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS owner_reply TEXT,
  ADD COLUMN IF NOT EXISTS owner_reply_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Backfill legacy single img URL into photos array cleanly where photos is still empty
UPDATE public.comments
   SET photos = jsonb_build_array(img)
 WHERE img IS NOT NULL
   AND length(trim(img)) > 0
   AND (photos IS NULL OR photos = '[]'::jsonb);

-- 3. Extend public.dish_reviews with photos, is_verified, owner_reply, owner_reply_at, created_at
ALTER TABLE public.dish_reviews
  ADD COLUMN IF NOT EXISTS photos JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS owner_reply TEXT,
  ADD COLUMN IF NOT EXISTS owner_reply_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 4. Public zero-PII RPC: count confirmed/prepping/completed meal occurrences per dish key
CREATE OR REPLACE FUNCTION public.get_public_dish_order_counts()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ord RECORD;
  v_items jsonb;
  v_item jsonb;
  v_dtxt text;
  v_raw_entry jsonb;
  v_clean text;
  v_norm text;
  v_key text;
  v_mult int;
  v_counts jsonb := '{}'::jsonb;
  v_dish RECORD;
  v_name_map jsonb := '{}'::jsonb;
BEGIN
  -- Build lookup from normalized Vietnamese & English names + existing slugs in public.dishes -> canonical dish_key
  FOR v_dish IN
    SELECT dish_key, name, categories
      FROM public.dishes
  LOOP
    v_key := coalesce(nullif(trim(v_dish.dish_key), ''), public.mamcom_slug(v_dish.name));
    v_name_map := jsonb_set(v_name_map, ARRAY[public.mamcom_slug(v_dish.name)], to_jsonb(v_key), true);
    v_name_map := jsonb_set(v_name_map, ARRAY[v_key], to_jsonb(v_key), true);
    IF v_dish.categories IS NOT NULL AND left(trim(v_dish.categories), 1) = '{' THEN
      BEGIN
        v_raw_entry := trim(v_dish.categories)::jsonb;
        IF nullif(trim(coalesce(v_raw_entry->>'nameEn', '')), '') IS NOT NULL THEN
          v_name_map := jsonb_set(
            v_name_map,
            ARRAY[public.mamcom_slug(v_raw_entry->>'nameEn')],
            to_jsonb(v_key),
            true
          );
        END IF;
      EXCEPTION WHEN others THEN
        NULL;
      END;
    END IF;
  END LOOP;

  -- Legacy name & English built-in aliases -> canonical dish keys
  v_name_map := v_name_map || jsonb_build_object(
    'thit-rang-chay-canh-va-canh-rau-muong', 'thit-rang-chay-canh-canh-rau-muong-dam-sau',
    'thit-rang-chay-canh', 'thit-rang-chay-canh-canh-rau-muong-dam-sau',
    'caramelized-pork-belly-water-spinach-sour-soup', 'thit-rang-chay-canh-canh-rau-muong-dam-sau',
    'thit-bam-trung-rang-hanh-va-canh-rau-cai', 'thit-bam-trung-rang-hanh-canh-rau-cai',
    'scallion-pork-omelet-mustard-green-soup', 'thit-bam-trung-rang-hanh-canh-rau-cai',
    'thit-vien-sot-mam-toi-va-canh-bap-cai-luoc', 'thit-vien-sot-mam-toi-canh-bap-cai-luoc',
    'garlic-fish-sauce-meatballs-cabbage-soup', 'thit-vien-sot-mam-toi-canh-bap-cai-luoc',
    'ga-chien-mam-va-canh-chua-thit-bam', 'ga-chien-mam-canh-chua-thit-bam',
    'crispy-fish-sauce-chicken-tomato-pork-soup', 'ga-chien-mam-canh-chua-thit-bam',
    'ga-xao-nam-va-canh-cai-cuc-thit-bam', 'ga-xao-nam-canh-cai-cuc-thit-bam',
    'stir-fried-chicken-with-mushrooms-crown-daisy-soup', 'ga-xao-nam-canh-cai-cuc-thit-bam',
    'ga-om-nam-va-rau-muong-xao-toi', 'ga-om-nam-rau-muong-xao-toi',
    'braised-chicken-with-mushrooms-garlic-water-spinach', 'ga-om-nam-rau-muong-xao-toi'
  );

  FOR v_ord IN
    SELECT products, schedule
      FROM public.orders
     WHERE lower(coalesce(status, '')) IN ('confirmed', 'preparing', 'prepping', 'done', 'completed')
  LOOP
    v_items := CASE
      WHEN jsonb_typeof(v_ord.products) = 'array' AND jsonb_array_length(v_ord.products) > 0 THEN v_ord.products
      WHEN jsonb_typeof(v_ord.schedule) = 'array' THEN v_ord.schedule
      ELSE '[]'::jsonb
    END;

    FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
      IF jsonb_typeof(v_item) = 'object' AND jsonb_typeof(v_item->'dishes') = 'array' THEN
        FOR v_raw_entry IN SELECT value FROM jsonb_array_elements(v_item->'dishes') LOOP
          v_dtxt := trim(both '"' FROM v_raw_entry::text);
          IF v_raw_entry ? 'name' THEN
            v_dtxt := trim(coalesce(v_raw_entry->>'name', v_dtxt));
          END IF;
          CONTINUE WHEN length(v_dtxt) < 2;

          v_mult := 1;
          -- If suffix is (×2) WITHOUT 'suất'/'serving', count N; otherwise 1 meal slot
          IF v_dtxt ~ '\(\s*[x×]\s*\d+\s*\)\s*$' THEN
            v_mult := greatest(1, least(20, (regexp_replace(v_dtxt, '^.*\(\s*[x×]\s*(\d+)\s*\)\s*$', '\1'))::int));
          END IF;

          v_clean := trim(regexp_replace(v_dtxt, '\s*\([^)]*\)\s*$', '', 'g'));
          v_norm := public.mamcom_slug(v_clean);
          v_key := coalesce(v_name_map->>v_norm, v_norm);

          v_counts := jsonb_set(
            v_counts,
            ARRAY[v_key],
            to_jsonb(coalesce((v_counts->>v_key)::int, 0) + v_mult),
            true
          );
        END LOOP;
      ELSIF jsonb_typeof(v_item) = 'string' THEN
        v_dtxt := trim(both '"' FROM v_item::text);
        v_clean := trim(regexp_replace(v_dtxt, '\s*\([^)]*\)\s*$', '', 'g'));
        IF length(v_clean) >= 2 THEN
          v_norm := public.mamcom_slug(v_clean);
          v_key := coalesce(v_name_map->>v_norm, v_norm);
          v_counts := jsonb_set(
            v_counts,
            ARRAY[v_key],
            to_jsonb(coalesce((v_counts->>v_key)::int, 0) + 1),
            true
          );
        END IF;
      END IF;
    END LOOP;
  END LOOP;

  RETURN v_counts;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_public_dish_order_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_dish_order_counts() TO anon, authenticated, service_role;

-- 5. Update add_dish_review & admin delete/reply RPCs (fixing mutable search_path & returning new fields)
CREATE OR REPLACE FUNCTION public.admin_delete_comment(p_pin text, p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rows jsonb;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  UPDATE public.comments
     SET is_deleted = true,
         deleted_at = now(),
         photos = '[]'::jsonb,
         img = NULL
   WHERE id = p_id;
  INSERT INTO public.audit_logs (action, details)
  VALUES ('admin_delete_comment', jsonb_build_object('comment_id', p_id, 'time', now()));
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT id, rating, text, ts, name, img, photos, is_verified, owner_reply, owner_reply_at, created_at
        FROM public.comments
       WHERE is_deleted = false
       ORDER BY ts DESC, id DESC
    ) t;
  RETURN v_rows;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_delete_dish_review(p_pin text, p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rows jsonb;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  UPDATE public.dish_reviews
     SET is_deleted = true,
         deleted_at = now(),
         photos = '[]'::jsonb
   WHERE id = p_id;
  INSERT INTO public.audit_logs (action, details)
  VALUES ('admin_delete_dish_review', jsonb_build_object('review_id', p_id, 'time', now()));
  SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT id, dish_key, dish_name, rating, text, name, ts, photos, is_verified, owner_reply, owner_reply_at, created_at
        FROM public.dish_reviews
       WHERE is_deleted = false
       ORDER BY ts DESC, id DESC
       LIMIT 300
    ) r;
  RETURN v_rows;
END;
$function$;

-- 6. RPC fallback for admin review reply & verified-purchase toggle (when Service Role key is not configured locally)
CREATE OR REPLACE FUNCTION public.admin_moderate_review(
  p_pin text,
  p_kind text,
  p_id bigint,
  p_owner_reply text DEFAULT NULL,
  p_is_verified boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_clean_reply text;
  v_reply_ts timestamptz;
  v_row jsonb;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;

  IF p_owner_reply IS NOT NULL THEN
    v_clean_reply := NULLIF(left(trim(p_owner_reply), 600), '');
    v_reply_ts := CASE WHEN v_clean_reply IS NOT NULL THEN now() ELSE NULL END;
  END IF;

  IF lower(trim(coalesce(p_kind, 'dish'))) = 'comment' THEN
    UPDATE public.comments
       SET owner_reply = CASE WHEN p_owner_reply IS NOT NULL THEN v_clean_reply ELSE owner_reply END,
           owner_reply_at = CASE WHEN p_owner_reply IS NOT NULL THEN v_reply_ts ELSE owner_reply_at END,
           is_verified = CASE WHEN p_is_verified IS NOT NULL THEN p_is_verified ELSE is_verified END
     WHERE id = p_id AND is_deleted = false
     RETURNING jsonb_build_object(
       'id', id, 'rating', rating, 'text', text, 'ts', ts, 'name', name,
       'img', img, 'photos', photos, 'is_verified', is_verified,
       'owner_reply', owner_reply, 'owner_reply_at', owner_reply_at, 'created_at', created_at
     ) INTO v_row;
  ELSE
    UPDATE public.dish_reviews
       SET owner_reply = CASE WHEN p_owner_reply IS NOT NULL THEN v_clean_reply ELSE owner_reply END,
           owner_reply_at = CASE WHEN p_owner_reply IS NOT NULL THEN v_reply_ts ELSE owner_reply_at END,
           is_verified = CASE WHEN p_is_verified IS NOT NULL THEN p_is_verified ELSE is_verified END
     WHERE id = p_id AND is_deleted = false
     RETURNING jsonb_build_object(
       'id', id, 'dish_key', dish_key, 'dish_name', dish_name,
       'rating', rating, 'text', text, 'name', name, 'ts', ts,
       'photos', photos, 'is_verified', is_verified,
       'owner_reply', owner_reply, 'owner_reply_at', owner_reply_at, 'created_at', created_at
     ) INTO v_row;
  END IF;

  IF v_row IS NULL THEN
    RAISE EXCEPTION 'Không tìm thấy đánh giá.';
  END IF;

  RETURN v_row;
END;
$function$;
