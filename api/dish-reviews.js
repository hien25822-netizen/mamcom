// Vercel Serverless Function: Per-dish reviews API for Mâm Cơm (server-verified PIN on DELETE + rate-limited POST)
import {
  getSupabaseConfig,
  sbHeaders,
  parseJsonBody,
  extractAdminPin,
  verifyAdminPinServer
} from "./_shared.js";

export default async function handler(req, res) {
  const sb = getSupabaseConfig();

  try {
    if (req.method === "GET") {
      const dishKey = typeof req.query?.dish_key === "string" ? req.query.dish_key.trim() : "";
      let url = `${sb.url}/rest/v1/dish_reviews?select=id,dish_key,dish_name,rating,text,name,ts&is_deleted=eq.false&order=ts.desc,id.desc&limit=300`;
      if (dishKey) {
        url += `&dish_key=eq.${encodeURIComponent(dishKey)}`;
      }
      const r = await fetch(url, { headers: sbHeaders(sb.key) });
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
      const body = parseJsonBody(req);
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

      const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/add_dish_review`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({
          p_dish_key: dishKey,
          p_dish_name: dishName,
          p_rating: rating,
          p_text: text,
          p_name: name,
          p_visitor_id: visitorId
        })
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
        reviews: Array.isArray(payload.reviews) ? payload.reviews : []
      });
    }

    if (req.method === "DELETE") {
      const body = parseJsonBody(req);
      const id = parseInt(body.id || req.query?.id, 10);
      const pin = extractAdminPin(req);

      if (!Number.isFinite(id) || id <= 0) {
        return res.status(400).json({ ok: false, error: "ID đánh giá không hợp lệ." });
      }
      const auth = await verifyAdminPinServer(pin, req);
      if (!auth.ok) {
        return res.status(auth.status || 401).json({ ok: false, error: auth.error });
      }

      if (sb.hasServiceKey && process.env.ADMIN_PIN) {
        // Direct Service Role soft-delete when ADMIN_PIN env differs from DB bCrypt PIN
        await fetch(`${sb.url}/rest/v1/dish_reviews?id=eq.${id}`, {
          method: "PATCH",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" }),
          body: JSON.stringify({ is_deleted: true, deleted_at: new Date().toISOString() })
        });
        const listRes = await fetch(
          `${sb.url}/rest/v1/dish_reviews?select=id,dish_key,dish_name,rating,text,name,ts&is_deleted=eq.false&order=ts.desc,id.desc&limit=300`,
          { headers: sbHeaders(sb.serviceKey) }
        );
        const rows = listRes.ok ? await listRes.json().catch(() => []) : [];
        return res.status(200).json({ ok: true, reviews: Array.isArray(rows) ? rows : [] });
      }

      const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_delete_dish_review`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_pin: pin, p_id: id })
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
        reviews: Array.isArray(payload) ? payload : []
      });
    }

    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: "Lỗi máy chủ: " + ((err && err.message) || String(err))
    });
  }
}
