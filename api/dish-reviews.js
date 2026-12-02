// Vercel Serverless Function: Per-dish reviews API for Mâm Cơm
// Uses publishable key + RLS-safe PostgreSQL SECURITY DEFINER RPCs (PIN-verified for DELETE)

const DEFAULT_SUPABASE_URL = "https://sdlpldhldyyytkbpujdk.supabase.co";
const DEFAULT_SUPABASE_KEY = "sb_publishable_9-Z47h5jf1Dtj2ZJ-RslwA_RjL1rz9_";

function sbHeaders(key, extra = {}) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return req.body;
}

export default async function handler(req, res) {
  const SUPABASE_URL = process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_KEY || DEFAULT_SUPABASE_KEY;

  try {
    if (req.method === "GET") {
      const dishKey = typeof req.query?.dish_key === "string" ? req.query.dish_key.trim() : "";
      let url = `${SUPABASE_URL}/rest/v1/dish_reviews?select=id,dish_key,dish_name,rating,text,name,ts&is_deleted=eq.false&order=ts.desc,id.desc&limit=300`;
      if (dishKey) {
        url += `&dish_key=eq.${encodeURIComponent(dishKey)}`;
      }
      const r = await fetch(url, { headers: sbHeaders(SUPABASE_KEY) });
      if (!r.ok) {
        const errTxt = await r.text();
        if (errTxt.includes("PGRST205") || errTxt.includes("does not exist")) {
          return res.status(200).json({ ok: true, reviews: [], pendingMigration: true });
        }
        return res.status(r.status).json({ ok: false, error: errTxt || "Failed to load dish reviews" });
      }
      const rows = await r.json();
      return res.status(200).json({ ok: true, reviews: Array.isArray(rows) ? rows : [] });
    }

    if (req.method === "POST") {
      const body = parseBody(req);
      const dishKey = String(body.dishKey || body.dish_key || "").trim().slice(0, 120);
      const dishName = String(body.dishName || body.dish_name || "").trim().slice(0, 120);
      const text = String(body.text || "").trim().slice(0, 500);
      const name = String(body.name || "").trim().slice(0, 60);
      const visitorId = String(body.visitorId || body.visitor_id || req.headers["x-visitor-id"] || "").trim().slice(0, 80);
      let rating = parseInt(body.rating, 10);
      if (!(rating >= 1 && rating <= 5)) rating = 5;

      if (!dishKey) {
        return res.status(400).json({ ok: false, error: "Thiếu mã món ăn (dishKey)." });
      }
      if (text.length < 2) {
        return res.status(400).json({ ok: false, error: "Cảm nhận phải có ít nhất 2 ký tự." });
      }

      const rpcRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/add_dish_review`, {
        method: "POST",
        headers: sbHeaders(SUPABASE_KEY),
        body: JSON.stringify({
          p_dish_key: dishKey,
          p_dish_name: dishName,
          p_rating: rating,
          p_text: text,
          p_name: name,
          p_visitor_id: visitorId,
        }),
      });

      const payload = await rpcRes.json().catch(() => ({}));
      if (!rpcRes.ok) {
        const msg = (payload && payload.message) || "Không thể gửi đánh giá món ăn.";
        if (msg.includes("RATE_LIMITED")) {
          return res.status(429).json({ ok: false, error: msg.replace(/^RATE_LIMITED:\s*/, "") });
        }
        return res.status(400).json({ ok: false, error: msg });
      }

      return res.status(200).json({
        ok: true,
        review: payload.review || null,
        reviews: Array.isArray(payload.reviews) ? payload.reviews : [],
      });
    }

    if (req.method === "DELETE") {
      const body = parseBody(req);
      const id = parseInt(body.id || req.query?.id, 10);
      const pin = String(body.pin || req.headers["x-admin-pin"] || "").trim();

      if (!Number.isFinite(id) || id <= 0) {
        return res.status(400).json({ ok: false, error: "ID đánh giá không hợp lệ." });
      }
      if (!pin) {
        return res.status(401).json({ ok: false, error: "Cần mã PIN quản trị." });
      }

      const rpcRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/admin_delete_dish_review`, {
        method: "POST",
        headers: sbHeaders(SUPABASE_KEY),
        body: JSON.stringify({ p_pin: pin, p_id: id }),
      });

      const payload = await rpcRes.json().catch(() => ({}));
      if (!rpcRes.ok) {
        const msg = (payload && payload.message) || "Không thể xóa đánh giá.";
        if (msg.includes("khóa") || msg.includes("lock")) {
          return res.status(429).json({ ok: false, error: msg });
        }
        if (msg.includes("PIN")) {
          return res.status(401).json({ ok: false, error: msg });
        }
        return res.status(400).json({ ok: false, error: msg });
      }

      return res.status(200).json({
        ok: true,
        reviews: Array.isArray(payload) ? payload : [],
      });
    }

    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: "Lỗi máy chủ: " + ((err && err.message) || String(err)),
    });
  }
}
