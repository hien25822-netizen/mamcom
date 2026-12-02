-- Idempotent family counting:
-- 1) Each paid order counts as exactly 1 family, regardless of 2, 3, or 4 meals.
-- 2) Only paid orders ('confirmed', 'preparing', 'done') count; unpaid ('pending') or 'cancelled' do not.
-- 3) Reconcile historical duplicate increment on MC73477276 (113 -> 112).

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS family_counted boolean NOT NULL DEFAULT false;

UPDATE public.orders
   SET family_counted = true
 WHERE status IN ('confirmed', 'preparing', 'done')
   AND family_counted = false;

UPDATE public.state
   SET value = '112'
 WHERE key = 'meals'
   AND value = '113';

CREATE OR REPLACE FUNCTION public.increment_meals(p_n bigint)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_val text;
  v_delta bigint;
BEGIN
  -- Always +/- 1 family per call (never multiply by number of meals)
  v_delta := CASE
    WHEN COALESCE(p_n, 1) < 0 THEN -1
    WHEN COALESCE(p_n, 1) = 0 THEN 0
    ELSE 1
  END;
  UPDATE public.state
     SET value = GREATEST(0, COALESCE(value::bigint, 112) + v_delta)::text
   WHERE key = 'meals'
   RETURNING value INTO v_val;
  RETURN v_val;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_order_payment(p_order_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev_status text;
  v_prev_counted boolean;
  v_row record;
  v_newly_confirmed boolean := false;
BEGIN
  SELECT status, family_counted
    INTO v_prev_status, v_prev_counted
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.orders (id, status, family_counted)
    VALUES (p_order_id, 'confirmed', true)
    RETURNING id, status, family_counted INTO v_row;
    v_newly_confirmed := true;
  ELSE
    v_newly_confirmed := (NOT COALESCE(v_prev_counted, false))
                         AND (v_prev_status IS DISTINCT FROM 'confirmed')
                         AND (v_prev_status IS DISTINCT FROM 'preparing')
                         AND (v_prev_status IS DISTINCT FROM 'done');
    UPDATE public.orders
       SET status = CASE
             WHEN v_prev_status IN ('preparing', 'done') THEN v_prev_status
             ELSE 'confirmed'
           END,
           family_counted = true
     WHERE id = p_order_id
     RETURNING id, status, family_counted INTO v_row;
  END IF;

  IF v_newly_confirmed THEN
    PERFORM public.increment_meals(1);
    INSERT INTO public.audit_logs (action, details)
    VALUES ('confirm_order_payment', jsonb_build_object('order_id', p_order_id, 'counted_family', 1, 'time', now()));
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'status', v_row.status,
    'family_counted', v_row.family_counted,
    'newly_confirmed', v_newly_confirmed
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_order_status(p_pin text, p_order_id text, p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev_counted boolean := false;
  v_should_count boolean := false;
  v_row record;
BEGIN
  IF NOT public.admin_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'PIN không chính xác.';
  END IF;
  IF p_status NOT IN ('pending', 'confirmed', 'preparing', 'done', 'cancelled') THEN
    RAISE EXCEPTION 'Trạng thái đơn không hợp lệ.';
  END IF;

  SELECT family_counted INTO v_prev_counted
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;

  v_should_count := p_status IN ('confirmed', 'preparing', 'done');

  UPDATE public.orders
     SET status = p_status,
         family_counted = v_should_count
   WHERE id = p_order_id
   RETURNING id, status, family_counted INTO v_row;

  IF FOUND THEN
    IF NOT COALESCE(v_prev_counted, false) AND v_should_count THEN
      PERFORM public.increment_meals(1);
    ELSIF COALESCE(v_prev_counted, false) AND NOT v_should_count THEN
      PERFORM public.increment_meals(-1);
    END IF;
  END IF;

  INSERT INTO public.audit_logs (action, details)
  VALUES ('admin_set_order_status', jsonb_build_object('order_id', p_order_id, 'status', p_status, 'time', now()));
  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_kitchen_order_status(p_order_id text, p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev_counted boolean := false;
  v_should_count boolean := false;
  v_row record;
BEGIN
  IF p_status NOT IN ('pending', 'confirmed', 'preparing', 'done', 'cancelled') THEN
    RAISE EXCEPTION 'Trạng thái đơn không hợp lệ: %', p_status;
  END IF;

  SELECT family_counted INTO v_prev_counted
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy đơn hàng %', p_order_id;
  END IF;

  v_should_count := p_status IN ('confirmed', 'preparing', 'done');

  UPDATE public.orders
     SET status = p_status,
         family_counted = v_should_count
   WHERE id = p_order_id
   RETURNING id, status, family_counted INTO v_row;

  IF NOT COALESCE(v_prev_counted, false) AND v_should_count THEN
    PERFORM public.increment_meals(1);
  ELSIF COALESCE(v_prev_counted, false) AND NOT v_should_count THEN
    PERFORM public.increment_meals(-1);
  END IF;

  INSERT INTO public.audit_logs (action, details)
  VALUES ('set_kitchen_order_status', jsonb_build_object('order_id', p_order_id, 'status', p_status, 'time', now()));

  RETURN to_jsonb(v_row);
END;
$$;
