// Vercel Serverless Function: Unified Reviews (2-Way Home <-> Dish), Bilingual Translation Caching, & Verified Photo Upload
// Routed at /api/dish-reviews and /api/reviews (via vercel.json) to keep total top-level functions <= 11/12.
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
  sanitizeDishKeysList,
  decodeAndValidateBase64Image,
  buildStorageObjectPath,
  uploadToSupabaseBucket,
  deleteStorageObjectsByUrls,
  sanitizeReviewPhotoUrls,
  sanitizeUnifiedReviewRow,
  invokeReviewEdgeBridge
} from "./_lib/review-utils.js";
import {
  detectReviewLang,
  translateReviewText
} from "./_lib/translation.js";

const UPLOAD_RATE_BUCKETS = new Map();
const SUBMIT_RATE_BUCKETS = new Map();
const TRANSLATE_RATE_BUCKETS = new Map();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

const UNIFIED_SELECT = [
  "id",
  "author_name",
  "rating",
  "content",
  "lang_orig",
  "content_vi",
  "content_en",
  "dish_keys",
  "photos",
  "is_verified",
  "owner_reply",
  "owner_reply_vi",
  "owner_reply_en",
  "owner_reply_at",
  "created_at",
  "has_exact_time"
].join(",");

async function fetchPublicUnifiedReviews(sb, dishKey = "") {
  const readKey = sb.hasServiceKey ? sb.serviceKey : sb.key;
  let url = `${sb.url}/rest/v1/unified_reviews?select=${UNIFIED_SELECT}&order=created_at.desc,id.desc&limit=300`;
  if (dishKey) {
    url += `&dish_keys=cs.${encodeURIComponent(JSON.stringify([dishKey]))}`;
  }
  const r = await fetch(url, { headers: sbHeaders(readKey) });
  if (!r.ok) return [];
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) ? rows.map(sanitizeUnifiedReviewRow).filter(Boolean) : [];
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

async function handleTranslateReviews(req, res, sb, body) {
  const ip = getClientIp(req);
  if (!checkMemoryRateLimit(TRANSLATE_RATE_BUCKETS, `tr:${ip}`, 20, 60000)) {
    return res.status(429).json({ ok: false, error: "Quá nhiều yêu cầu dịch liên tiếp, vui lòng thử lại sau." });
  }

  const targetLang = (body.targetLang === "vi" || req.query?.targetLang === "vi") ? "vi" : "en";
  const rawIds = Array.isArray(body.ids) ? body.ids : [];
  const cleanIds = [];
  const seen = new Set();
  for (const rawId of rawIds) {
    const s = String(rawId || "").trim();
    if (UUID_RE.test(s) && !seen.has(s)) {
      seen.add(s);
      cleanIds.push(s);
      if (cleanIds.length >= 10) break;
    }
  }
  if (!cleanIds.length) {
    return res.status(200).json({ ok: true, engine: "none", translations: {} });
  }

  const readKey = sb.hasServiceKey ? sb.serviceKey : sb.key;
  const fetchUrl = `${sb.url}/rest/v1/unified_reviews?id=in.(${cleanIds.join(",")})&select=${UNIFIED_SELECT}`;
  const rowsRes = await fetch(fetchUrl, { headers: sbHeaders(readKey) });
  const rows = rowsRes.ok ? await rowsRes.json().catch(() => []) : [];
  if (!Array.isArray(rows) || !rows.length) {
    return res.status(200).json({ ok: true, engine: "none", translations: {} });
  }

  const translations = {};
  const dbUpdates = [];
  let usedEngine = "cache";

  await Promise.all(rows.map(async (row) => {
    const patch = {};
    const origLang = row.lang_orig === "en" ? "en" : detectReviewLang(row.content);
    let contentVi = row.content_vi || (origLang === "vi" ? row.content : null);
    let contentEn = row.content_en || (origLang === "en" ? row.content : null);

    if (targetLang === "en" && !contentEn && row.content) {
      const tr = await translateReviewText(row.content, origLang, "en");
      if (tr?.text) {
        contentEn = tr.text;
        patch.content_en = tr.text;
        if (tr.engine !== "identity") usedEngine = tr.engine;
      }
    } else if (targetLang === "vi" && !contentVi && row.content) {
      const tr = await translateReviewText(row.content, origLang, "vi");
      if (tr?.text) {
        contentVi = tr.text;
        patch.content_vi = tr.text;
        if (tr.engine !== "identity") usedEngine = tr.engine;
      }
    }

    let replyVi = row.owner_reply_vi || null;
    let replyEn = row.owner_reply_en || null;
    if (row.owner_reply && String(row.owner_reply).trim()) {
      const repOrigLang = detectReviewLang(row.owner_reply);
      if (!replyVi && repOrigLang === "vi") {
        replyVi = String(row.owner_reply).trim();
        patch.owner_reply_vi = replyVi;
      }
      if (!replyEn && repOrigLang === "en") {
        replyEn = String(row.owner_reply).trim();
        patch.owner_reply_en = replyEn;
      }
      if (targetLang === "en" && !replyEn) {
        const repTr = await translateReviewText(row.owner_reply, repOrigLang, "en");
        if (repTr?.text) {
          replyEn = repTr.text;
          patch.owner_reply_en = repTr.text;
          if (repTr.engine !== "identity") usedEngine = repTr.engine;
        }
      } else if (targetLang === "vi" && !replyVi) {
        const repTr = await translateReviewText(row.owner_reply, repOrigLang, "vi");
        if (repTr?.text) {
          replyVi = repTr.text;
          patch.owner_reply_vi = repTr.text;
          if (repTr.engine !== "identity") usedEngine = repTr.engine;
        }
      }
    }

    translations[row.id] = {
      lang_orig: origLang,
      content_vi: contentVi,
      content_en: contentEn,
      owner_reply_vi: replyVi,
      owner_reply_en: replyEn
    };

    if (Object.keys(patch).length > 0) {
      dbUpdates.push({ id: row.id, ...patch });
    }
  }));

  if (dbUpdates.length > 0) {
    if (sb.hasServiceKey) {
      await Promise.all(dbUpdates.map(async (upd) => {
        const { id, ...fields } = upd;
        await fetch(`${sb.url}/rest/v1/unified_reviews?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" }),
          body: JSON.stringify(fields)
        }).catch(() => {});
      }));
    } else {
      await invokeReviewEdgeBridge(sb, {
        action: "save-translations",
        items: dbUpdates
      }).catch(() => {});
    }
  }

  return res.status(200).json({
    ok: true,
    engine: usedEngine,
    persistedCount: dbUpdates.length,
    translations
  });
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
    // --- GET: Unified Reviews OR Order Counts ---
    if (req.method === "GET") {
      if (queryKind === "dish-counts") {
        const counts = await fetchDishOrderCounts(sb);
        return res.status(200).json({ ok: true, counts });
      }
      if (queryKind === "all") {
        const [reviews, dishOrderCounts] = await Promise.all([
          fetchPublicUnifiedReviews(sb, ""),
          fetchDishOrderCounts(sb)
        ]);
        return res.status(200).json({
          ok: true,
          reviews,
          comments: reviews,
          dishReviews: reviews.filter((r) => Array.isArray(r.dish_keys) && r.dish_keys.length > 0),
          dishOrderCounts
        });
      }
      const dishKey = sanitizeCleanText(req.query?.dishKey || "", 120);
      const reviews = await fetchPublicUnifiedReviews(sb, dishKey);
      return res.status(200).json({ ok: true, reviews, comments: reviews });
    }

    // --- POST: Upload photo, Translate & Cache Reviews, OR Create Unified Review ---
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
        if (sb.hasServiceKey) {
          const uploaded = await uploadToSupabaseBucket(
            sb,
            "review-photos",
            objectPath,
            decoded.buffer,
            decoded.mime,
            false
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

        const bridgeRes = await invokeReviewEdgeBridge(sb, {
          action: "upload-photo",
          image: `data:${decoded.mime};base64,${decoded.buffer.toString("base64")}`
        });
        if (!bridgeRes.ok || !bridgeRes.data?.url) {
          return res.status(bridgeRes.status >= 400 ? bridgeRes.status : 500).json({
            ok: false,
            error: bridgeRes.data?.error || "Không thể tải ảnh lên Storage."
          });
        }
        return res.status(200).json({
          ok: true,
          url: bridgeRes.data.url,
          mime: decoded.mime,
          bytes: decoded.buffer.length
        });
      }

      if (action === "translate_reviews" || action === "translate-reviews") {
        return handleTranslateReviews(req, res, sb, body);
      }

      // Create Unified Review (Zero Phone / Zero PII)
      const rating = Math.min(5, Math.max(1, parseInt(body.rating, 10) || 5));
      const text = sanitizeCleanText(body.text ?? body.content, 600);
      if (text.length < 2) {
        return res.status(400).json({ ok: false, error: "Nội dung đánh giá cần ít nhất 2 ký tự." });
      }

      const visitorId = sanitizeCleanText(body.visitorId || body.visitor_id || "", 80) || ip;
      const dishKeys = sanitizeDishKeysList(body.dishKeys || body.dish_keys, body.dishKey || body.dish_key || "");

      if (!checkMemoryRateLimit(SUBMIT_RATE_BUCKETS, `sub:${ip}`, 8, 60000)) {
        return res.status(429).json({ ok: false, error: "Bạn vừa gửi đánh giá xong, vui lòng đợi một lát trước khi gửi tiếp." });
      }

      const photoCheck = sanitizeReviewPhotoUrls(body.photos, sb.url, body.img || "");
      if (!photoCheck.ok) {
        return res.status(400).json({ ok: false, error: photoCheck.error });
      }
      const photos = photoCheck.photos;

      // Preserve empty string "" strictly when author leaves Name blank — ZERO generated nicknames
      const authorName = sanitizeCleanText(body.name ?? body.author_name ?? "", 60);
      const langOrig = detectReviewLang(text);
      const otherLang = langOrig === "en" ? "vi" : "en";

      let contentVi = langOrig === "vi" ? text : null;
      let contentEn = langOrig === "en" ? text : null;
      let translationEngine = "none";
      try {
        const trRes = await translateReviewText(text, langOrig, otherLang);
        if (trRes?.text) {
          if (otherLang === "en") contentEn = trRes.text;
          else contentVi = trRes.text;
          translationEngine = trRes.engine;
        }
      } catch {}

      if (!sb.hasServiceKey) {
        const bridgeRes = await invokeReviewEdgeBridge(sb, {
          action: "submit-review",
          rating,
          text,
          name: authorName,
          dishKeys,
          photos,
          langOrig,
          contentVi,
          contentEn,
          visitorId
        });
        if (!bridgeRes.ok) {
          const errMsg = String(bridgeRes.data?.error || "Không thể gửi đánh giá.");
          if (bridgeRes.status === 429 || /rate-limited|RATE_LIMITED/i.test(errMsg)) {
            return res.status(429).json({ ok: false, error: "RATE_LIMITED" });
          }
          return res.status(bridgeRes.status >= 400 ? bridgeRes.status : 500).json({ ok: false, error: errMsg });
        }
        const d = bridgeRes.data || {};
        const reviews = Array.isArray(d.reviews)
          ? d.reviews.map(sanitizeUnifiedReviewRow).filter(Boolean)
          : await fetchPublicUnifiedReviews(sb, "");
        const created = sanitizeUnifiedReviewRow(d.review) || reviews[0] || null;
        return res.status(200).json({
          ok: true,
          review: created,
          reviews,
          comments: reviews,
          translationEngine
        });
      }

      // Direct Service Role execution path: check 15s visitor cooldown
      const nowSec = Math.floor(Date.now() / 1000);
      const rlRes = await fetch(
        `${sb.url}/rest/v1/rate_limits?visitor_id=eq.${encodeURIComponent(visitorId)}&select=last_ts&limit=1`,
        { headers: sbHeaders(sb.serviceKey) }
      ).catch(() => null);
      if (rlRes && rlRes.ok) {
        const rlRows = await rlRes.json().catch(() => []);
        const lastTs = Number(rlRows?.[0]?.last_ts || 0);
        if (lastTs > 0 && nowSec - lastTs < 15) {
          return res.status(429).json({ ok: false, error: "RATE_LIMITED" });
        }
      }

      const payload = {
        author_name: authorName,
        rating,
        content: text,
        lang_orig: langOrig,
        content_vi: contentVi,
        content_en: contentEn,
        dish_keys: dishKeys,
        photos,
        is_verified: false,
        has_exact_time: true
      };

      const insRes = await fetch(`${sb.url}/rest/v1/unified_reviews`, {
        method: "POST",
        headers: sbHeaders(sb.serviceKey, { Prefer: "return=representation" }),
        body: JSON.stringify(payload)
      });
      const insData = await insRes.json().catch(() => []);
      if (!insRes.ok || !Array.isArray(insData) || !insData[0]) {
        const msg = (insData && insData.message) ? insData.message : "Không thể lưu đánh giá lên hệ thống.";
        return res.status(500).json({ ok: false, error: msg });
      }

      await fetch(`${sb.url}/rest/v1/rate_limits`, {
        method: "POST",
        headers: sbHeaders(sb.serviceKey, { Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ visitor_id: visitorId, last_ts: nowSec })
      }).catch(() => {});

      const created = sanitizeUnifiedReviewRow(insData[0]);
      const reviews = await fetchPublicUnifiedReviews(sb, "");
      return res.status(200).json({
        ok: true,
        review: created,
        reviews,
        comments: reviews,
        translationEngine
      });
    }

    // --- DELETE: Admin Delete Unified Review + Storage Cleanup ---
    if (req.method === "DELETE") {
      const pin = extractAdminPin(req);
      const auth = await verifyAdminPinServer(pin, req);
      if (!auth.ok) {
        return res.status(auth.status || 401).json({ ok: false, error: auth.error });
      }

      const body = parseJsonBody(req);
      const id = String(req.query?.id || body.id || "").trim();
      if (!UUID_RE.test(id)) {
        return res.status(400).json({ ok: false, error: "ID đánh giá không hợp lệ." });
      }

      if (sb.hasServiceKey) {
        const getRes = await fetch(
          `${sb.url}/rest/v1/unified_reviews?id=eq.${encodeURIComponent(id)}&select=id,photos&limit=1`,
          { headers: sbHeaders(sb.serviceKey) }
        );
        const rows = getRes.ok ? await getRes.json().catch(() => []) : [];
        const target = Array.isArray(rows) ? rows[0] : null;
        const urls = Array.isArray(target?.photos) ? target.photos : [];

        const delRes = await fetch(`${sb.url}/rest/v1/unified_reviews?id=eq.${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" })
        });
        if (!delRes.ok) {
          return res.status(500).json({ ok: false, error: "Không xóa được đánh giá." });
        }

        const storageCleanup = await deleteStorageObjectsByUrls(sb, "review-photos", urls);
        await fetch(`${sb.url}/rest/v1/audit_logs`, {
          method: "POST",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" }),
          body: JSON.stringify({
            action: "admin_delete_unified_review",
            details: { id, deleted_photos: storageCleanup.deleted, time: new Date().toISOString() }
          })
        }).catch(() => {});

        const reviews = await fetchPublicUnifiedReviews(sb, "");
        return res.status(200).json({
          ok: true,
          deletedId: id,
          deletedPhotos: storageCleanup.deleted,
          reviews,
          comments: reviews
        });
      }

      if (!pin) {
        return res.status(401).json({ ok: false, error: "Vui lòng nhập lại mã PIN quản trị." });
      }
      const bridgeDel = await invokeReviewEdgeBridge(sb, {
        action: "admin-review-action",
        subAction: "delete",
        pin,
        id
      });
      if (!bridgeDel.ok) {
        return res.status(bridgeDel.status >= 400 ? bridgeDel.status : 500).json({
          ok: false,
          error: bridgeDel.data?.error || "Không xóa được đánh giá."
        });
      }
      const reviews = Array.isArray(bridgeDel.data?.reviews)
        ? bridgeDel.data.reviews.map(sanitizeUnifiedReviewRow).filter(Boolean)
        : await fetchPublicUnifiedReviews(sb, "");
      return res.status(200).json({
        ok: true,
        deletedId: id,
        deletedPhotos: bridgeDel.data?.deletedPhotos || 0,
        reviews,
        comments: reviews
      });
    }

    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}
