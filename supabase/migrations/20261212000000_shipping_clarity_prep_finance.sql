-- Migration: 20261212000000_shipping_clarity_prep_finance.sql
-- Mâm Cơm: 2-Zone Shipping Metadata, Traffic Source Attribution & Prep BOM/Finance Persistence

-- 1. Extend public.orders with structured shipping, traffic_source & actual ship cost
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS district TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS ship_zone SMALLINT,
  ADD COLUMN IF NOT EXISTS ship_fee INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS traffic_source TEXT NOT NULL DEFAULT 'direct',
  ADD COLUMN IF NOT EXISTS actual_ship_cost INTEGER;

CREATE INDEX IF NOT EXISTS idx_orders_traffic_source
  ON public.orders (traffic_source, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_district
  ON public.orders (district);

-- 2. Dedicated RLS-locked JSON store for /prep BOM, Fixed Costs & Market Checklist
CREATE TABLE IF NOT EXISTS public.prep_finance (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.prep_finance ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.prep_finance FROM anon, authenticated, public;
GRANT ALL ON public.prep_finance TO service_role;

DROP POLICY IF EXISTS "prep_finance service only" ON public.prep_finance;
CREATE POLICY "prep_finance service only"
  ON public.prep_finance
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 3. Update order-fetching RPCs to include new metadata fields safely
CREATE OR REPLACE FUNCTION public.get_kitchen_prep_orders()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rows jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT id, status, people, phone, address, note, date, time, products, schedule, total, visitor_id, created_at,
             district, ship_zone, ship_fee, traffic_source, actual_ship_cost
        FROM public.orders
       ORDER BY created_at DESC
       LIMIT 200
    ) t;
  RETURN v_rows;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_get_orders(p_pin text)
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
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT id, status, people, phone, address, note, date, time, products, schedule, total, visitor_id, created_at,
             district, ship_zone, ship_fee, traffic_source, actual_ship_cost
        FROM public.orders
       ORDER BY created_at DESC
       LIMIT 100
    ) t;
  RETURN v_rows;
END;
$function$;

-- 4. PIN-verified RPCs for /prep Finance & Actual Ship Cost (safe even when Vercel lacks service_role key)
CREATE OR REPLACE FUNCTION public.admin_get_prep_finance(p_pin text, p_key text DEFAULT 'bom_v1')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_val jsonb;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  SELECT value INTO v_val
    FROM public.prep_finance
   WHERE key = coalesce(nullif(trim(p_key), ''), 'bom_v1')
   LIMIT 1;
  RETURN coalesce(v_val, '{}'::jsonb);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_save_prep_finance(p_pin text, p_key text, p_value jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_clean_key text;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  v_clean_key := coalesce(nullif(trim(p_key), ''), 'bom_v1');
  INSERT INTO public.prep_finance (key, value, updated_at)
  VALUES (v_clean_key, coalesce(p_value, '{}'::jsonb), now())
  ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        updated_at = now();
  INSERT INTO public.audit_logs (action, details)
  VALUES ('admin_save_prep_finance', jsonb_build_object('key', v_clean_key));
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_order_ship_cost(p_pin text, p_order_id text, p_ship_cost integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  IF p_ship_cost IS NOT NULL AND p_ship_cost < 0 THEN
    RAISE EXCEPTION 'Phí ship thực tế không được âm.';
  END IF;
  UPDATE public.orders
     SET actual_ship_cost = p_ship_cost
   WHERE id = trim(p_order_id);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy đơn hàng.';
  END IF;
  INSERT INTO public.audit_logs (action, details)
  VALUES ('admin_set_order_ship_cost', jsonb_build_object('order_id', trim(p_order_id), 'actual_ship_cost', p_ship_cost));
  RETURN true;
END;
$function$;
