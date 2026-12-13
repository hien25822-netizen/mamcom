// Vercel Serverless Function: Privacy-safe Session-based Funnel Event Ingestion (/api/track)
import { getSupabaseConfig, sbHeaders, parseJsonBody, isBotUserAgent } from "./_shared.js";

const VALID_EVENTS = new Set([
  "page_view",
  "step1_interact",
  "step1_done",
  "step2_interact",
  "step2_done",
  "step3_form_start",
  "qr_opened",
  "qr_action",
  "paid"
]);

const VALID_SOURCES = new Set([
  "tiktok",
  "instagram",
  "threads",
  "facebook",
  "zalo",
  "google",
  "direct"
]);

const VALID_DEVICES = new Set(["mobile", "desktop", "tablet"]);
const VALID_LANGS = new Set(["vi", "en"]);
const VALID_ACTIONS = new Set(["pick", "random", "lightbox", "save_qr", "copy_bank"]);

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const rawStr = typeof req.body === "string"
      ? req.body
      : JSON.stringify(req.body || {});
    if (Buffer.byteLength(rawStr, "utf8") > 2048) {
      return res.status(413).json({ ok: false, error: "Payload too large" });
    }

    const ua = req.headers["user-agent"] || "";
    if (isBotUserAgent(ua)) {
      return res.status(204).end();
    }

    const body = parseJsonBody(req);
    const eventName = String(body.event_name || body.event || "").trim();
    if (!VALID_EVENTS.has(eventName)) {
      return res.status(400).json({ ok: false, error: "Invalid event_name" });
    }

    const sessionId = String(body.session_id || "").trim();
    if (!/^[A-Za-z0-9_.:-]{8,120}$/.test(sessionId)) {
      return res.status(400).json({ ok: false, error: "Invalid session_id" });
    }

    const rawVisitorId = String(body.visitor_id || "").trim();
    const visitorId = /^[A-Za-z0-9_.:-]{1,120}$/.test(rawVisitorId) ? rawVisitorId : null;

    const rawSource = String(body.source || "direct").trim().toLowerCase();
    const source = VALID_SOURCES.has(rawSource) ? rawSource : "direct";

    const rawDevice = String(body.device || "mobile").trim().toLowerCase();
    const device = VALID_DEVICES.has(rawDevice) ? rawDevice : "mobile";

    const rawLang = String(body.lang || "vi").trim().toLowerCase();
    const lang = VALID_LANGS.has(rawLang) ? rawLang : "vi";

    const isReturning = body.is_returning === true;

    let people = null;
    if (body.people !== undefined && body.people !== null && body.people !== "") {
      const p = parseInt(body.people, 10);
      if (![1, 2, 3, 4].includes(p)) {
        return res.status(400).json({ ok: false, error: "Invalid people" });
      }
      people = p;
    }

    let meals = null;
    if (body.meals !== undefined && body.meals !== null && body.meals !== "") {
      const m = parseInt(body.meals, 10);
      if (![2, 3, 4].includes(m)) {
        return res.status(400).json({ ok: false, error: "Invalid meals" });
      }
      meals = m;
    }

    let amount = null;
    if (body.amount !== undefined && body.amount !== null && body.amount !== "") {
      const a = Math.round(Number(body.amount));
      if (!Number.isFinite(a) || a < 0 || a > 50000000) {
        return res.status(400).json({ ok: false, error: "Invalid amount" });
      }
      amount = a;
    }

    // Zero-PII strict meta allowlist (behavioral timings & scroll depth only)
    const safeMeta = {};
    if (body.meta && typeof body.meta === "object" && !Array.isArray(body.meta)) {
      if (typeof body.meta.action === "string") {
        const act = body.meta.action.trim();
        if (VALID_ACTIONS.has(act)) safeMeta.action = act;
      }
      if (typeof body.meta.order_id === "string") {
        const oid = body.meta.order_id.trim().toUpperCase();
        if (/^MC\d{4,12}$/.test(oid)) safeMeta.order_id = oid;
      }
      if (body.meta.sec_from_load !== undefined && body.meta.sec_from_load !== null) {
        const sec = Math.round(Number(body.meta.sec_from_load));
        if (Number.isFinite(sec) && sec >= 0 && sec <= 86400) safeMeta.sec_from_load = sec;
      }
      if (body.meta.max_scroll_pct !== undefined && body.meta.max_scroll_pct !== null) {
        const sp = Math.round(Number(body.meta.max_scroll_pct));
        if (Number.isFinite(sp) && sp >= 0 && sp <= 100) safeMeta.max_scroll_pct = sp;
      }
      if (body.meta.district_zone !== undefined && body.meta.district_zone !== null && body.meta.district_zone !== "") {
        const dz = parseInt(body.meta.district_zone, 10);
        if (dz === 1 || dz === 2) safeMeta.district_zone = dz;
      }
      if (body.meta.extra_meat_meals !== undefined && body.meta.extra_meat_meals !== null && body.meta.extra_meat_meals !== "") {
        const em = parseInt(body.meta.extra_meat_meals, 10);
        if (Number.isFinite(em) && em >= 0 && em <= 4) safeMeta.extra_meat_meals = em;
      }
      if (typeof body.meta.first_touch === "string" && VALID_SOURCES.has(body.meta.first_touch.trim().toLowerCase())) {
        safeMeta.first_touch = body.meta.first_touch.trim().toLowerCase();
      }
    }

    const sb = getSupabaseConfig();
    if (!sb.hasServiceKey) {
      res.setHeader("X-Track-Status", "missing-service-role-key");
      return res.status(204).end();
    }

    const row = {
      session_id: sessionId,
      visitor_id: visitorId,
      event_name: eventName,
      source,
      device,
      lang,
      is_returning: isReturning,
      people,
      meals,
      amount,
      meta: safeMeta
    };

    const upRes = await fetch(
      `${sb.url}/rest/v1/funnel_events?on_conflict=session_id,event_name`,
      {
        method: "POST",
        headers: sbHeaders(sb.serviceKey, {
          Prefer: "resolution=ignore-duplicates,return=minimal"
        }),
        body: JSON.stringify(row)
      }
    );

    if (!upRes.ok) {
      const errTxt = await upRes.text().catch(() => "");
      console.warn("[/api/track] Supabase upsert skipped:", upRes.status, errTxt.slice(0, 200));
    }

    return res.status(204).end();
  } catch (err) {
    console.warn("[/api/track] Non-fatal error:", err?.message || err);
    return res.status(204).end();
  }
}
