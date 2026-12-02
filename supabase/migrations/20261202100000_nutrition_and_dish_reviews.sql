-- Migration: 20261202100000_nutrition_and_dish_reviews.sql
-- Mâm Cơm: Persistent Dish Nutrition (JSONB + manual priority) & Dish 5-Star Reviews

-- 1. Deterministic Vietnamese slug helper (no extension dependency)
CREATE OR REPLACE FUNCTION public.mamcom_slug(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    NULLIF(
      trim(both '-' FROM regexp_replace(
        translate(
          lower(trim(COALESCE(p_text, ''))),
          'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ',
          'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
        ),
        '[^a-z0-9]+', '-', 'g'
      )),
      ''
    ),
    'dish'
  );
$$;

-- 2. Extend public.dishes with stable dish_key & nutrition JSONB
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS dish_key text;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS nutrition jsonb NOT NULL DEFAULT '{}'::jsonb;

UPDATE public.dishes
   SET dish_key = public.mamcom_slug(name)
 WHERE dish_key IS NULL OR char_length(trim(dish_key)) = 0;

CREATE INDEX IF NOT EXISTS dishes_dish_key_idx ON public.dishes (dish_key);

-- 3. Update admin_save_dish & admin_save_all_dishes to persist nutrition JSONB & dish_key atomically
CREATE OR REPLACE FUNCTION public.admin_save_dish(
  p_pin text,
  p_slot integer,
  p_name text,
  p_emoji text,
  p_img text,
  p_description text,
  p_categories text DEFAULT ''::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row record;
  v_cat_json jsonb := NULL;
  v_nutri jsonb := NULL;
  v_key text := NULL;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  IF p_slot < 1 THEN
    RAISE EXCEPTION 'Vị trí món ăn phải lớn hơn hoặc bằng 1.';
  END IF;
  p_name := trim(p_name);
  IF char_length(p_name) < 1 OR char_length(p_name) > 80 THEN
    RAISE EXCEPTION 'Tên món phải từ 1 đến 80 ký tự.';
  END IF;

  IF p_categories IS NOT NULL AND left(trim(p_categories), 1) = '{' THEN
    BEGIN
      v_cat_json := trim(p_categories)::jsonb;
      IF jsonb_typeof(v_cat_json->'nutrition') = 'object' THEN
        v_nutri := v_cat_json->'nutrition';
      END IF;
      v_key := NULLIF(trim(COALESCE(v_cat_json->>'dish_key', '')), '');
    EXCEPTION WHEN others THEN
      v_cat_json := NULL;
    END;
  END IF;

  INSERT INTO public.dishes(slot, name, emoji, img, description, categories, nutrition, dish_key, updated_at)
  VALUES (
    p_slot,
    p_name,
    coalesce(p_emoji, '🍽️'),
    coalesce(p_img, ''),
    left(coalesce(p_description, ''), 200),
    coalesce(p_categories, ''),
    coalesce(v_nutri, '{}'::jsonb),
    coalesce(v_key, public.mamcom_slug(p_name)),
    now()
  )
  ON CONFLICT (slot) DO UPDATE
    SET name = EXCLUDED.name,
        emoji = EXCLUDED.emoji,
        img = EXCLUDED.img,
        description = EXCLUDED.description,
        categories = EXCLUDED.categories,
        nutrition = COALESCE(v_nutri, public.dishes.nutrition),
        dish_key = COALESCE(v_key, NULLIF(trim(public.dishes.dish_key), ''), public.mamcom_slug(EXCLUDED.name)),
        updated_at = now()
  RETURNING slot, name, emoji, img, description, categories, nutrition, dish_key INTO v_row;

  INSERT INTO public.audit_logs (action, details)
  VALUES ('admin_save_dish', jsonb_build_object('slot', p_slot, 'name', p_name, 'dish_key', v_row.dish_key, 'time', now()));

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_save_all_dishes(
  p_pin text,
  p_dishes jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_len int;
  v_item jsonb;
  v_idx int := 0;
  v_name text;
  v_emoji text;
  v_img text;
  v_desc text;
  v_cat text;
  v_nutri jsonb;
  v_key text;
  v_rows jsonb;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  IF jsonb_typeof(p_dishes) <> 'array' THEN
    RAISE EXCEPTION 'Dữ liệu món ăn phải là mảng JSON.';
  END IF;
  v_len := jsonb_array_length(p_dishes);
  IF v_len < 1 THEN
    RAISE EXCEPTION 'Thực đơn phải có ít nhất 1 món.';
  END IF;

  DELETE FROM public.dishes WHERE slot > v_len;

  FOR v_idx IN 0..(v_len - 1) LOOP
    v_item := p_dishes->v_idx;
    v_name := trim(coalesce(v_item->>'name', 'Món ăn'));
    IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
      RAISE EXCEPTION 'Tên món #% phải từ 1 đến 80 ký tự.', (v_idx + 1);
    END IF;
    v_emoji := coalesce(v_item->>'emoji', '🍽️');
    v_img := coalesce(v_item->>'img', '');
    v_desc := left(coalesce(v_item->>'description', ''), 200);
    v_cat := coalesce(v_item->>'categories', '');
    v_nutri := CASE
      WHEN jsonb_typeof(v_item->'nutrition') = 'object' THEN v_item->'nutrition'
      ELSE '{}'::jsonb
    END;
    v_key := NULLIF(trim(coalesce(v_item->>'dish_key', '')), '');
    IF v_key IS NULL THEN
      v_key := public.mamcom_slug(v_name);
    END IF;

    INSERT INTO public.dishes(slot, name, emoji, img, description, categories, nutrition, dish_key, updated_at)
    VALUES (v_idx + 1, v_name, v_emoji, v_img, v_desc, v_cat, v_nutri, v_key, now())
    ON CONFLICT (slot) DO UPDATE
      SET name = EXCLUDED.name,
          emoji = EXCLUDED.emoji,
          img = EXCLUDED.img,
          description = EXCLUDED.description,
          categories = EXCLUDED.categories,
          nutrition = EXCLUDED.nutrition,
          dish_key = EXCLUDED.dish_key,
          updated_at = now();
  END LOOP;

  INSERT INTO public.state(key, value)
  VALUES ('dishes_backup', p_dishes::text)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

  INSERT INTO public.audit_logs (action, details)
  VALUES ('admin_save_all_dishes', jsonb_build_object('dish_count', v_len, 'time', now()));

  SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.slot), '[]'::jsonb)
    INTO v_rows
    FROM public.dishes d;

  RETURN v_rows;
END;
$$;

-- 4. Per-dish customer reviews table + RLS + anti-spam rate limits
CREATE TABLE IF NOT EXISTS public.dish_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dish_key text NOT NULL CHECK (char_length(trim(dish_key)) BETWEEN 1 AND 120),
  dish_name text NOT NULL DEFAULT '',
  rating integer NOT NULL CHECK (rating >= 1 AND rating <= 5),
  text text NOT NULL CHECK (char_length(trim(text)) BETWEEN 2 AND 500),
  name text NOT NULL DEFAULT '',
  ts bigint NOT NULL DEFAULT (EXTRACT(epoch FROM now()))::bigint,
  is_deleted boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.dish_reviews ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'dish_reviews' AND policyname = 'dish_reviews anon read'
  ) THEN
    CREATE POLICY "dish_reviews anon read" ON public.dish_reviews
      FOR SELECT TO anon, public USING (is_deleted = false);
  END IF;
END $$;

GRANT SELECT ON public.dish_reviews TO anon, authenticated, service_role;

CREATE INDEX IF NOT EXISTS dish_reviews_active_idx
  ON public.dish_reviews (dish_key, ts DESC, id DESC)
  WHERE is_deleted = false;

CREATE TABLE IF NOT EXISTS public.dish_review_rate_limits (
  rate_key text PRIMARY KEY,
  last_ts bigint NOT NULL
);

ALTER TABLE public.dish_review_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dish_review_rate_limits FROM anon, public;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'dish_review_rate_limits' AND policyname = 'dish_review_rate_limits service only'
  ) THEN
    CREATE POLICY "dish_review_rate_limits service only" ON public.dish_review_rate_limits
      FOR ALL TO service_role USING (true);
  END IF;
END $$;

-- 5. RPCs for inserting & admin-moderating dish reviews cleanly (RLS-safe)
CREATE OR REPLACE FUNCTION public.add_dish_review(
  p_dish_key text,
  p_dish_name text,
  p_rating integer,
  p_text text,
  p_name text DEFAULT '',
  p_visitor_id text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text;
  v_dish_name text;
  v_text text;
  v_name text;
  v_rating int;
  v_now bigint;
  v_rate_key text;
  v_last_ts bigint;
  v_created jsonb;
  v_rows jsonb;
BEGIN
  v_key := left(trim(COALESCE(p_dish_key, '')), 120);
  IF char_length(v_key) < 1 THEN
    RAISE EXCEPTION 'Mã món ăn không hợp lệ.';
  END IF;

  v_text := left(trim(COALESCE(p_text, '')), 500);
  IF char_length(v_text) < 2 THEN
    RAISE EXCEPTION 'Nội dung đánh giá phải có ít nhất 2 ký tự.';
  END IF;

  v_dish_name := left(trim(COALESCE(p_dish_name, '')), 120);
  v_name := left(trim(COALESCE(p_name, '')), 60);
  v_rating := LEAST(GREATEST(COALESCE(p_rating, 5), 1), 5);
  v_now := (EXTRACT(epoch FROM now()))::bigint;

  v_rate_key := left(COALESCE(NULLIF(trim(p_visitor_id), ''), 'anon') || ':' || v_key, 180);
  SELECT last_ts INTO v_last_ts
    FROM public.dish_review_rate_limits
   WHERE rate_key = v_rate_key;

  IF v_last_ts IS NOT NULL AND (v_now - v_last_ts) < 20 THEN
    RAISE EXCEPTION 'RATE_LIMITED: Bạn vừa đánh giá món này rồi, vui lòng đợi 20 giây trước khi gửi tiếp.';
  END IF;

  INSERT INTO public.dish_reviews (dish_key, dish_name, rating, text, name, ts)
  VALUES (v_key, v_dish_name, v_rating, v_text, v_name, v_now)
  RETURNING jsonb_build_object(
    'id', id,
    'dish_key', dish_key,
    'dish_name', dish_name,
    'rating', rating,
    'text', text,
    'name', name,
    'ts', ts
  ) INTO v_created;

  INSERT INTO public.dish_review_rate_limits (rate_key, last_ts)
  VALUES (v_rate_key, v_now)
  ON CONFLICT (rate_key) DO UPDATE SET last_ts = EXCLUDED.last_ts;

  SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT id, dish_key, dish_name, rating, text, name, ts
        FROM public.dish_reviews
       WHERE is_deleted = false
       ORDER BY ts DESC, id DESC
       LIMIT 300
    ) r;

  RETURN jsonb_build_object(
    'ok', true,
    'review', v_created,
    'reviews', v_rows
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_dish_review(
  p_pin text,
  p_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;

  UPDATE public.dish_reviews
     SET is_deleted = true, deleted_at = now()
   WHERE id = p_id;

  INSERT INTO public.audit_logs (action, details)
  VALUES ('admin_delete_dish_review', jsonb_build_object('review_id', p_id, 'time', now()));

  SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT id, dish_key, dish_name, rating, text, name, ts
        FROM public.dish_reviews
       WHERE is_deleted = false
       ORDER BY ts DESC, id DESC
       LIMIT 300
    ) r;

  RETURN v_rows;
END;
$$;

GRANT EXECUTE ON FUNCTION public.mamcom_slug(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_save_dish(text, integer, text, text, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_save_all_dishes(text, jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_dish_review(text, text, integer, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_delete_dish_review(text, bigint) TO anon, authenticated, service_role;
