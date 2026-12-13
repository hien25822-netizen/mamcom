// Vercel Admin Handler: Unified Review Moderation (reply + auto-translation / verify / delete + Storage purge) & Dish Image Upload
import {
  getSupabaseConfig,
  sbHeaders,
  parseJsonBody,
  extractAdminPin,
  verifyAdminPinServer
} from "../_shared.js";
import {
  sanitizeCleanText,
  decodeAndValidateBase64Image,
  buildStorageObjectPath,
  uploadToSupabaseBucket,
  deleteStorageObjectsByUrls,
  sanitizeUnifiedReviewRow,
  invokeReviewEdgeBridge
} from "./review-utils.js";
import {
  detectReviewLang,
  translateReviewText
} from "./translation.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

async function prepareOwnerReplyTranslation(replyText) {
  if (!replyText) {
    return { owner_reply: null, owner_reply_vi: null, owner_reply_en: null, owner_reply_at: null };
  }
  const repLang = detectReviewLang(replyText);
  const otherLang = repLang === "en" ? "vi" : "en";
  let replyVi = repLang === "vi" ? replyText : null;
  let replyEn = repLang === "en" ? replyText : null;
  try {
    const tr = await translateReviewText(replyText, repLang, otherLang);
    if (tr?.text) {
      if (otherLang === "en") replyEn = tr.text;
      else replyVi = tr.text;
    }
  } catch {}
  return {
    owner_reply: replyText,
    owner_reply_vi: replyVi,
    owner_reply_en: replyEn,
    owner_reply_at: new Date().toISOString()
  };
}

export async function handleAdminReviewAction(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin, X-Admin-Token");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST" && req.method !== "DELETE") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const pin = extractAdminPin(req);
  const auth = await verifyAdminPinServer(pin, req);
  if (!auth.ok) {
    return res.status(auth.status || 401).json({ ok: false, error: auth.error });
  }

  try {
    const body = parseJsonBody(req);
    const action = req.method === "DELETE"
      ? "delete"
      : String(body.action || "").trim().toLowerCase();
    const id = String(body.id || req.query?.id || "").trim();

    if (!UUID_RE.test(id)) {
      return res.status(400).json({ ok: false, error: "ID đánh giá không hợp lệ." });
    }
    if (!["reply", "verify", "delete"].includes(action)) {
      return res.status(400).json({ ok: false, error: "Hành động kiểm duyệt không hợp lệ." });
    }

    const sb = getSupabaseConfig();
    let replyFields = null;
    if (action === "reply") {
      const replyText = sanitizeCleanText(body.reply ?? body.owner_reply ?? "", 600);
      replyFields = await prepareOwnerReplyTranslation(replyText);
    }

    if (sb.hasServiceKey) {
      if (action === "delete") {
        const getRes = await fetch(
          `${sb.url}/rest/v1/unified_reviews?id=eq.${encodeURIComponent(id)}&select=id,photos&limit=1`,
          { headers: sbHeaders(sb.serviceKey) }
        );
        const existingRows = getRes.ok ? await getRes.json().catch(() => []) : [];
        const targetRow = Array.isArray(existingRows) ? existingRows[0] : null;
        const photoUrls = Array.isArray(targetRow?.photos) ? targetRow.photos : [];

        const delRes = await fetch(`${sb.url}/rest/v1/unified_reviews?id=eq.${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" })
        });
        if (!delRes.ok) {
          const errTxt = await delRes.text().catch(() => "");
          return res.status(500).json({ ok: false, error: errTxt || "Không xóa được đánh giá." });
        }

        const storageCleanup = await deleteStorageObjectsByUrls(sb, "review-photos", photoUrls);

        await fetch(`${sb.url}/rest/v1/audit_logs`, {
          method: "POST",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" }),
          body: JSON.stringify({
            action: "admin_delete_unified_review",
            details: { id, deleted_photos: storageCleanup.deleted, time: new Date().toISOString() }
          })
        }).catch(() => {});

        return res.status(200).json({ ok: true, action, deletedId: id, deletedPhotos: storageCleanup.deleted });
      }

      const patch = action === "reply"
        ? replyFields
        : { is_verified: body.is_verified === true };

      const updRes = await fetch(`${sb.url}/rest/v1/unified_reviews?id=eq.${encodeURIComponent(id)}&select=${UNIFIED_SELECT}`, {
        method: "PATCH",
        headers: sbHeaders(sb.serviceKey, { Prefer: "return=representation" }),
        body: JSON.stringify(patch)
      });
      const updatedRows = await updRes.json().catch(() => []);
      if (!updRes.ok || !Array.isArray(updatedRows) || !updatedRows[0]) {
        return res.status(404).json({ ok: false, error: "Không tìm thấy đánh giá để cập nhật." });
      }

      await fetch(`${sb.url}/rest/v1/audit_logs`, {
        method: "POST",
        headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" }),
        body: JSON.stringify({
          action: `admin_unified_review_${action}`,
          details: { id, time: new Date().toISOString() }
        })
      }).catch(() => {});

      return res.status(200).json({
        ok: true,
        action,
        row: sanitizeUnifiedReviewRow(updatedRows[0])
      });
    }

    // Privileged Edge Bridge fallback when SUPABASE_SERVICE_ROLE_KEY is unset on Vercel
    if (!pin) {
      return res.status(401).json({ ok: false, error: "Vui lòng nhập lại mã PIN quản trị." });
    }
    const bridgeMod = await invokeReviewEdgeBridge(sb, {
      action: "admin-review-action",
      subAction: action,
      pin,
      id,
      ...(replyFields || {}),
      reply: replyFields ? replyFields.owner_reply : undefined,
      is_verified: action === "verify" ? (body.is_verified === true) : undefined
    });
    if (!bridgeMod.ok) {
      return res.status(bridgeMod.status >= 400 ? bridgeMod.status : 500).json({
        ok: false,
        error: bridgeMod.data?.error || "Không cập nhật được đánh giá."
      });
    }
    if (action === "delete") {
      return res.status(200).json({ ok: true, action, deletedId: id, deletedPhotos: bridgeMod.data?.deletedPhotos || 0 });
    }
    return res.status(200).json({
      ok: true,
      action,
      row: sanitizeUnifiedReviewRow(bridgeMod.data?.row)
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}

export async function handleAdminUploadImage(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin, X-Admin-Token");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const pin = extractAdminPin(req);
  const auth = await verifyAdminPinServer(pin, req);
  if (!auth.ok) {
    return res.status(auth.status || 401).json({ ok: false, error: auth.error });
  }

  try {
    const body = parseJsonBody(req);
    const decoded = decodeAndValidateBase64Image(body.image || body.dataUrl);
    if (!decoded.ok) {
      return res.status(decoded.status || 400).json({ ok: false, error: decoded.error });
    }

    const sb = getSupabaseConfig();
    if (!sb.hasServiceKey && pin) {
      const bridgeUp = await invokeReviewEdgeBridge(sb, {
        action: "admin-upload-dish-image",
        pin,
        image: `data:${decoded.mime};base64,${decoded.buffer.toString("base64")}`
      });
      if (bridgeUp.ok && bridgeUp.data?.url) {
        return res.status(200).json({
          ok: true,
          url: bridgeUp.data.url,
          mime: decoded.mime,
          bytes: decoded.buffer.length
        });
      }
    }
    const objectPath = buildStorageObjectPath("dishes", decoded.ext);
    const uploaded = await uploadToSupabaseBucket(
      sb,
      "dish-images",
      objectPath,
      decoded.buffer,
      decoded.mime,
      true
    );

    if (!uploaded.ok) {
      return res.status(uploaded.status || 500).json({ ok: false, error: uploaded.error });
    }

    return res.status(200).json({
      ok: true,
      url: uploaded.url,
      mime: decoded.mime,
      bytes: decoded.buffer.length
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}
