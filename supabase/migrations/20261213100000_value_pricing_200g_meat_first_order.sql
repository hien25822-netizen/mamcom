-- Migration: Value Pricing (Plan A), 200g Meat Upgrade, Flat Per-Trip Shipping & First-Order Promo, Non-Blocking Google Sheets Sync
-- Idempotent & backward-compatible

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS extra_meat_total INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS extra_meat_meals SMALLINT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS first_order_discount INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_first_order BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS customer_order_number INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS sheets_synced_at TIMESTAMPTZ DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_status_created
  ON public.orders (status, created_at DESC);

-- Helper RPC (Zero-PII): Count confirmed/paid orders for a normalized VN phone number
CREATE OR REPLACE FUNCTION public.check_customer_paid_order_count(p_phone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_clean text;
  v_count integer := 0;
BEGIN
  v_clean := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  IF v_clean LIKE '84%' AND length(v_clean) >= 11 THEN
    v_clean := '0' || substring(v_clean from 3);
  END IF;

  IF length(v_clean) < 9 OR length(v_clean) > 12 THEN
    RETURN jsonb_build_object(
      'count', 0,
      'is_first_order', true,
      'valid', false
    );
  END IF;

  SELECT count(*)::integer
    INTO v_count
    FROM public.orders
   WHERE (
     CASE
       WHEN regexp_replace(coalesce(phone, ''), '\D', '', 'g') LIKE '84%'
            AND length(regexp_replace(coalesce(phone, ''), '\D', '', 'g')) >= 11
       THEN '0' || substring(regexp_replace(coalesce(phone, ''), '\D', '', 'g') from 3)
       ELSE regexp_replace(coalesce(phone, ''), '\D', '', 'g')
     END
   ) = v_clean
     AND lower(coalesce(status, '')) IN ('confirmed', 'preparing', 'prepping', 'done', 'completed', 'paid');

  RETURN jsonb_build_object(
    'count', coalesce(v_count, 0),
    'is_first_order', coalesce(v_count, 0) = 0,
    'valid', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_customer_paid_order_count(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_customer_paid_order_count(text) TO anon, authenticated, service_role;

-- Helper RPC: Stamp sheets_synced_at cleanly after confirmed order webhook sync
CREATE OR REPLACE FUNCTION public.mark_order_sheets_synced(p_order_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_synced_at timestamptz;
BEGIN
  IF coalesce(trim(p_order_id), '') = '' THEN
    RETURN jsonb_build_object('updated', false);
  END IF;

  UPDATE public.orders
     SET sheets_synced_at = COALESCE(sheets_synced_at, NOW())
   WHERE id = p_order_id
     AND lower(coalesce(status, '')) IN ('confirmed', 'preparing', 'prepping', 'done', 'completed', 'paid')
   RETURNING sheets_synced_at INTO v_synced_at;

  RETURN jsonb_build_object(
    'updated', v_synced_at IS NOT NULL,
    'sheets_synced_at', v_synced_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mark_order_sheets_synced(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_order_sheets_synced(text) TO anon, authenticated, service_role;

-- Update admin_get_orders to include 200g meat, first-order promo, and sheets sync columns
CREATE OR REPLACE FUNCTION public.admin_get_orders(p_pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT id, status, people, phone, address, note, date, time, products, schedule, total, visitor_id, created_at,
             district, ship_zone, ship_fee, traffic_source, actual_ship_cost,
             extra_meat_total, extra_meat_meals, first_order_discount, is_first_order, customer_order_number, sheets_synced_at
        FROM public.orders
       ORDER BY created_at DESC
       LIMIT 100
    ) t;
  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_orders(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_orders(text) TO anon, authenticated, service_role;

-- Update get_kitchen_prep_orders to include 200g meat & first-order promo columns
CREATE OR REPLACE FUNCTION public.get_kitchen_prep_orders()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT id, status, people, phone, address, note, date, time, products, schedule, total, visitor_id, created_at,
             district, ship_zone, ship_fee, traffic_source, actual_ship_cost,
             extra_meat_total, extra_meat_meals, first_order_discount, is_first_order, customer_order_number, sheets_synced_at
        FROM public.orders
       ORDER BY created_at DESC
       LIMIT 200
    ) t;
  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.get_kitchen_prep_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_kitchen_prep_orders() TO anon, authenticated, service_role;

-- Sync site_config.pricing (Plan A + 200g meat surcharge) and site_config.shipping (flat_per_trip + first order free trip 1)
DO $$
DECLARE
  v_existing_raw text;
  v_existing jsonb := '{}'::jsonb;
  v_contact_raw text;
  v_contact jsonb := '{"address":"Minh Khai, Bạch Mai, Hà Nội","phone":"0965942185"}'::jsonb;
  v_plan_a_pricing jsonb := '{
    "matrix": {
      "p1": {"m2": 79000, "m3": 72000, "m4": 69000},
      "p2": {"m2": 69000, "m3": 64000, "m4": 62000},
      "p3": {"m2": 66000, "m3": 62000, "m4": 59000},
      "p4": {"m2": 66000, "m3": 62000, "m4": 59000}
    },
    "standardMeatGrams": 150,
    "upgradeMeatGrams": 200,
    "extraMeatPerServing": 15000,
    "solo2": 79000,
    "solo34": 72000,
    "group2": 69000,
    "group34": 64000
  }'::jsonb;
  v_flat_shipping jsonb := '{
    "mode": "flat_per_trip",
    "zone1TripFee": 20000,
    "zone2TripFee": 30000,
    "zone1AnchorFee": 30000,
    "zone2AnchorFee": 55000,
    "firstOrderPromoEnabled": true,
    "firstOrderMaxDiscount": 30000,
    "zone1Districts": ["Hai Bà Trưng", "Hoàn Kiếm", "Đống Đa", "Hoàng Mai", "Ba Đình"],
    "zone2Districts": ["Thanh Xuân", "Cầu Giấy", "Tây Hồ", "Long Biên", "Hà Đông", "Nam Từ Liêm", "Bắc Từ Liêm", "Gia Lâm", "Thanh Trì"]
  }'::jsonb;
  v_next jsonb;
BEGIN
  SELECT value INTO v_existing_raw FROM public.state WHERE key = 'site_config';
  IF v_existing_raw IS NOT NULL AND trim(v_existing_raw) <> '' THEN
    BEGIN
      v_existing := v_existing_raw::jsonb;
    EXCEPTION WHEN others THEN
      v_existing := '{}'::jsonb;
    END;
  END IF;

  SELECT value INTO v_contact_raw FROM public.state WHERE key = 'contact_info';
  IF v_contact_raw IS NOT NULL AND trim(v_contact_raw) <> '' THEN
    BEGIN
      v_contact := jsonb_build_object(
        'address', coalesce(v_contact_raw::jsonb->>'address', 'Minh Khai, Bạch Mai, Hà Nội'),
        'phone', coalesce(v_contact_raw::jsonb->>'phone', '0965942185')
      );
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  v_next := v_existing || jsonb_build_object(
    'pricingV2', true,
    'pricingV3PlanA', true,
    'pricing', v_plan_a_pricing,
    'shipping', v_flat_shipping
  );

  IF NOT (v_next ? 'contact') THEN
    v_next := v_next || jsonb_build_object('contact', v_contact);
  END IF;

  INSERT INTO public.state (key, value)
  VALUES ('site_config', v_next::text)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
END;
$$;
