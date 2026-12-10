-- Migration: 20261211000000_funnel_events_and_security.sql
-- Mâm Cơm: Session-based 9-step Funnel Analytics (Zero-PII, RLS-locked to service_role)

CREATE TABLE IF NOT EXISTS public.funnel_events (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL,
  visitor_id TEXT,
  event_name TEXT NOT NULL,
  source TEXT DEFAULT 'direct',
  device TEXT DEFAULT 'mobile',
  lang TEXT DEFAULT 'vi',
  is_returning BOOLEAN DEFAULT FALSE,
  people SMALLINT,
  meals SMALLINT,
  amount INTEGER,
  meta JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT funnel_events_session_event_unique UNIQUE (session_id, event_name)
);

CREATE INDEX IF NOT EXISTS idx_funnel_events_created_at
  ON public.funnel_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_funnel_events_event_created
  ON public.funnel_events (event_name, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_funnel_events_source
  ON public.funnel_events (source, created_at DESC);

ALTER TABLE public.funnel_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.funnel_events FROM anon, authenticated, public;
GRANT ALL ON public.funnel_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.funnel_events_id_seq TO service_role;

DROP POLICY IF EXISTS "funnel_events service only" ON public.funnel_events;
CREATE POLICY "funnel_events service only"
  ON public.funnel_events
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
