// Vercel Serverless Function: Reviews (General comments + Dish reviews) & Verified Photo Upload
// Routed at /api/dish-reviews and /api/reviews (via vercel.json) to stay within Vercel Hobby 12-function cap.
import {
  getSupabaseConfig,
  sbHeaders,
  parseJsonBody,
  extractAdminPin,
  verifyAdminPinServer,
  getClientIp
} from "./_shared.js";
import {
  sanitizeCleanText,
  decodeAndValidateBase64Image,
  buildStorageObjectPath,
  uploadToSupabaseBucket,
  deleteStorageObjectsByUrls,
  sanitizeReviewPhotoUrls,
  checkPhoneVerifiedBuyer,
  pickCulinaryNickname,
  sanitizeReviewRowPublic
} from "./_lib/review-utils.js";

const UPLOAD_RATE_BUCKETS = new Map();
const SUBMIT_RATE_BUCKETS = new Map();

function checkMemoryRateLimit(map, key, maxHits, windowMs) {
  const now = Date.now();
  const prev = map.get(key) || [];
  const fresh = prev.filter((ts) => now - ts < windowMs);
  if (fresh.length >= maxHits) {
    map.set(key, fresh);
    return false;
  }
  fresh.push(now);
  map.set(key, fresh);
  if (map.size > 500) {
    for (const [k, list] of map.entries()) {
      if (!list.length || now - list[list.length - 1] > windowMs) {
        map.delete(k);
      }
    }
  }
  return true;
}

const COMMENT_SELECT = "id,rating,text,ts,name,img,photos,is_verified,owner_reply,owner_reply_at,created_at";
const DISH_REVIEW_SELECT = "id,dish_key,dish_name,rating,text,name,ts,photos,is_verified,owner_reply,owner_reply_at,created_at";

async function fetchPublicComments(sb) {
  const readKey = sb.hasServiceKey ? sb.serviceKey : sb.key;
  const url = `${sb.url}/rest/v1/comments?is_deleted=eq.false&select=${COMMENT_SELECT}&order=ts.desc,id.desc&limit=200`;
  const r = await fetch(url, { headers: sbHeaders(readKey) });
  if (!r.ok) return [];
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) ? rows.map(sanitizeReviewRowPublic) : [];
}

async function fetchPublicDishReviews(sb, dishKey = "") {
  const readKey = sb.hasServiceKey ? sb.serviceKey : sb.key;
  let url = `${sb.url}/rest/v1/dish_reviews?is_deleted=eq.false&select=${DISH_REVIEW_SELECT}&order=ts.desc,id.desc&limit=300`;
  if (dishKey) url += `&dish_key=eq.${encodeURIComponent(dishKey)}`;
  const r = await fetch(url, { headers: sbHeaders(readKey) });
  if (!r.ok) return [];
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) ? rows.map(sanitizeReviewRowPublic) : [];
}

async function fetchDishOrderCounts(sb) {
  const readKey = sb.hasServiceKey ? sb.serviceKey : sb.key;
  const r = await fetch(`${sb.url}/rest/v1/rpc/get_public_dish_order_counts`, {
    method: "POST",
    headers: sbHeaders(readKey),
    body: "{}"
  });
  if (!r.ok) return {};
  const d = await r.json().catch(() => ({}));
  return d && typeof d === "object" && !Array.isArray(d) ? d : {};
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin, X-Admin-Token");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();

  const sb = getSupabaseConfig();
  const queryKind = String(req.query?.kind || "").trim().toLowerCase();
  const queryAction = String(req.query?.action || "").trim().toLowerCase();

  try {
    // --- GET: Comments, Dish Reviews, Combined, or Zero-PII Order Counts ---
    if (req.method === "GET") {
      if (queryKind === "dish-counts") {
        const counts = await fetchDishOrderCounts(sb);
        return res.status(200).json({ ok: true, counts });
      }
      if (queryKind === "comment") {
        const comments = await fetchPublicComments(sb);
        return res.status(200).json({ ok: true, comments, reviews: comments });
      }
      if (queryKind === "all") {
        const [comments, dishReviews, dishOrderCounts] = await Promise.all([
          fetchPublicComments(sb),
          fetchPublicDishReviews(sb),
          fetchDishOrderCounts(sb)
        ]);
        return res.status(200).json({ ok: true, comments, dishReviews, dishOrderCounts });
      }
      const dishKey = sanitizeCleanText(req.query?.dishKey || "", 120);
      const reviews = await fetchPublicDishReviews(sb, dishKey);
      return res.status(200).json({ ok: true, reviews });
    }

    // --- POST: Upload photo (review-photos) OR Submit Comment / Dish Review ---
    if (req.method === "POST") {
      const body = parseJsonBody(req);
      const action = queryAction || String(body.action || "").trim().toLowerCase();
      const ip = getClientIp(req);

      if (action === "upload-photo") {
        if (!checkMemoryRateLimit(UPLOAD_RATE_BUCKETS, `up:${ip}`, 15, 60000)) {
          return res.status(429).json({ ok: false, error: "Bạn tải ảnh quá nhanh, vui lòng đợi một chút." });
        }

        const decoded = decodeAndValidateBase64Image(body.image || body.dataUrl);
        if (!decoded.ok) {
          return res.status(decoded.status || 400).json({ ok: false, error: decoded.error });
        }

        const objectPath = buildStorageObjectPath("reviews", decoded.ext);
        const uploaded = await uploadToSupabaseBucket(
          sb,
          "review-photos",
          objectPath,
          decoded.buffer,
          decoded.mime,
          false // Strictly requires Service Role Key; anon never writes to review-photos
        );
        if (!uploaded.ok) {
          return res.status(uploaded.status || 503).json({ ok: false, error: uploaded.error });
        }

        return res.status(200).json({
          ok: true,
          url: uploaded.url,
          mime: decoded.mime,
          bytes: decoded.buffer.length
        });
      }

      // Create Comment or Dish Review
      const inferredKind = queryKind || String(body.kind || (body.dishKey || body.dish_key ? "dish" : "comment")).trim().toLowerCase();
      const kind = inferredKind === "comment" ? "comment" : "dish";

      const rating = Math.min(5, Math.max(1, parseInt(body.rating, 10) || 5));
      const text = sanitizeCleanText(body.text, 600);
      if (text.length < 2) {
        return res.status(400).json({ ok: false, error: "Nội dung đánh giá cần ít nhất 2 ký tự." });
      }

      const rawLang = String(body.lang || "vi").trim().toLowerCase();
      const lang = rawLang === "en" ? "en" : "vi";
      const visitorId = sanitizeCleanText(body.visitorId || body.visitor_id || "", 80);
      const dishKey = sanitizeCleanText(body.dishKey || body.dish_key || "", 120);
      const dishName = sanitizeCleanText(body.dishName || body.dish_name || "", 140);

      if (kind === "dish" && !dishKey) {
        return res.status(400).json({ ok: false, error: "Thiếu mã món ăn (dishKey)." });
      }

      if (!checkMemoryRateLimit(SUBMIT_RATE_BUCKETS, `sub:${ip}:${kind}:${dishKey || "general"}`, 8, 60000)) {
        return res.status(429).json({ ok: false, error: "Bạn vừa gửi đánh giá xong, vui lòng đợi một lát trước khi gửi tiếp." });
      }

      const photoCheck = sanitizeReviewPhotoUrls(body.photos, sb.url, body.img || "");
      if (!photoCheck.ok) {
        return res.status(400).json({ ok: false, error: photoCheck.error });
      }
      const photos = photoCheck.photos;

      let finalName = sanitizeCleanText(body.name, 60);
      if (!finalName) {
        const recent = kind === "comment"
          ? await fetchPublicComments(sb)
          : await fetchPublicDishReviews(sb, "");
        finalName = pickCulinaryNickname(lang, recent);
      }

      // Private server-side verified-buyer check (phone is NEVER persisted or returned)
      const isVerified = await checkPhoneVerifiedBuyer(sb, body.phone || body.orderPhone || "");
      const nowSec = Math.floor(Date.now() / 1000);

      if (kind === "comment") {
        const writeKey = sb.hasServiceKey ? sb.serviceKey : sb.key;
        const payload = {
          rating,
          text,
          name: finalName,
          ts: nowSec,
          img: photos[0] || null,
          photos,
          ...(sb.hasServiceKey ? { is_verified: isVerified } : {})
        };

        const insRes = await fetch(`${sb.url}/rest/v1/comments`, {
          method: "POST",
          headers: sbHeaders(writeKey, { Prefer: "return=representation" }),
          body: JSON.stringify(payload)
        });
        const insData = await insRes.json().catch(() => []);
        if (!insRes.ok || !Array.isArray(insData) || !insData[0]) {
          const msg = (insData && insData.message) ? insData.message : "Không thể lưu đánh giá lên hệ thống.";
          return res.status(500).json({ ok: false, error: msg });
        }
        const created = sanitizeReviewRowPublic(insData[0]);
        const comments = await fetchPublicComments(sb);
        return res.status(200).json({ ok: true, kind: "comment", review: created, comments });
      }

      // kind === "dish"
      if (sb.hasServiceKey) {
        const payload = {
          dish_key: dishKey,
          dish_name: dishName || dishKey,
          rating,
          text,
          name: finalName,
          ts: nowSec,
          photos,
          is_verified: isVerified
        };
        const insRes = await fetch(`${sb.url}/rest/v1/dish_reviews`, {
          method: "POST",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=representation" }),
          body: JSON.stringify(payload)
        });
        const insData = await insRes.json().catch(() => []);
        if (!insRes.ok || !Array.isArray(insData) || !insData[0]) {
          const msg = (insData && insData.message) ? insData.message : "Không thể lưu đánh giá món ăn.";
          return res.status(500).json({ ok: false, error: msg });
        }
        const created = sanitizeReviewRowPublic(insData[0]);
        const reviews = await fetchPublicDishReviews(sb, "");
        return res.status(200).json({ ok: true, kind: "dish", review: created, reviews });
      }

      // Fallback when SUPABASE_SERVICE_ROLE_KEY is unset (no review-photos allowed without serviceKey)
      const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/add_dish_review`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({
          p_dish_key: dishKey,
          p_dish_name: dishName || dishKey,
          p_rating: rating,
          p_text: text,
          p_name: finalName,
          p_visitor_id: visitorId || ip
        })
      });
      const rpcData = await rpcRes.json().catch(() => ({}));
      if (!rpcRes.ok) {
        const rawErr = rpcData?.message || "Không thể gửi đánh giá món.";
        const status = /RATE_LIMITED/i.test(rawErr) ? 429 : 400;
        return res.status(status).json({ ok: false, error: rawErr.replace(/^RATE_LIMITED:\s*/i, "") });
      }
      const reviews = Array.isArray(rpcData?.reviews) ? rpcData.reviews.map(sanitizeReviewRowPublic) : await fetchPublicDishReviews(sb, "");
      const created = rpcData?.review ? sanitizeReviewRowPublic(rpcData.review) : reviews[0] || null;
      return res.status(200).json({ ok: true, kind: "dish", review: created, reviews });
    }

    // --- DELETE: Admin Delete Comment or Dish Review + Storage Cleanup ---
    if (req.method === "DELETE") {
      const pin = extractAdminPin(req);
      const auth = await verifyAdminPinServer(pin, req);
      if (!auth.ok) {
        return res.status(auth.status || 401).json({ ok: false, error: auth.error });
      }

      const body = parseJsonBody(req);
      const kind = (queryKind || String(body.kind || "dish")).trim().toLowerCase() === "comment" ? "comment" : "dish";
      const table = kind === "comment" ? "comments" : "dish_reviews";
      const id = parseInt(req.query?.id || body.id, 10);
      if (!Number.isFinite(id) || id <= 0) {
        return res.status(400).json({ ok: false, error: "ID đánh giá không hợp lệ." });
      }

      if (sb.hasServiceKey) {
        const getRes = await fetch(
          `${sb.url}/rest/v1/${table}?id=eq.${id}&select=id,photos${kind === "comment" ? ",img" : ""}&limit=1`,
          { headers: sbHeaders(sb.serviceKey) }
        );
        const rows = getRes.ok ? await getRes.json().catch(() => []) : [];
        const target = Array.isArray(rows) ? rows[0] : null;
        const urls = [];
        if (Array.isArray(target?.photos)) urls.push(...target.photos);
        if (target?.img) urls.push(target.img);

        const delRes = await fetch(`${sb.url}/rest/v1/${table}?id=eq.${id}`, {
          method: "PATCH",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" }),
          body: JSON.stringify({
            is_deleted: true,
            deleted_at: new Date().toISOString(),
            photos: [],
            ...(kind === "comment" ? { img: null } : {})
          })
        });
        if (!delRes.ok) {
          return res.status(500).json({ ok: false, error: "Không xóa được đánh giá." });
        }

        const storageCleanup = await deleteStorageObjectsByUrls(sb, "review-photos", urls);
        if (kind === "comment") {
          const comments = await fetchPublicComments(sb);
          return res.status(200).json({ ok: true, kind, deletedPhotos: storageCleanup.deleted, comments, reviews: comments });
        }
        const reviews = await fetchPublicDishReviews(sb, "");
        return res.status(200).json({ ok: true, kind, deletedPhotos: storageCleanup.deleted, reviews });
      }

      if (!pin) {
        return res.status(401).json({ ok: false, error: "Vui lòng nhập lại mã PIN quản trị." });
      }
      const rpcName = kind === "comment" ? "admin_delete_comment" : "admin_delete_dish_review";
      const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/${rpcName}`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_pin: pin, p_id: id })
      });
      const rpcData = await rpcRes.json().catch(() => []);
      if (!rpcRes.ok) {
        return res.status(400).json({ ok: false, error: rpcData?.message || "Không xóa được đánh giá." });
      }
      const list = Array.isArray(rpcData) ? rpcData.map(sanitizeReviewRowPublic) : [];
      return res.status(200).json(
        kind === "comment" ? { ok: true, kind, comments: list, reviews: list } : { ok: true, kind, reviews: list }
      );
    }

    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}
