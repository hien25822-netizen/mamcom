// Vercel Admin Handler: Review Moderation (reply / verify / delete + Storage purge) & Admin Image Upload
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
  sanitizeReviewRowPublic,
  invokeReviewEdgeBridge
} from "./review-utils.js";

function getRowPhotoUrls(row) {
  const urls = [];
  if (Array.isArray(row?.photos)) {
    for (const u of row.photos) {
      if (typeof u === "string" && u.trim()) urls.push(u.trim());
    }
  }
  if (typeof row?.img === "string" && row.img.trim()) {
    urls.push(row.img.trim());
  }
  return urls;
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
    const kind = String(body.kind || "dish").trim().toLowerCase() === "comment" ? "comment" : "dish";
    const table = kind === "comment" ? "comments" : "dish_reviews";
    const id = parseInt(body.id || req.query?.id, 10);

    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "ID đánh giá không hợp lệ." });
    }
    if (!["reply", "verify", "delete"].includes(action)) {
      return res.status(400).json({ ok: false, error: "Hành động kiểm duyệt không hợp lệ." });
    }

    const sb = getSupabaseConfig();

    if (sb.hasServiceKey) {
      if (action === "delete") {
        // 1. Read row first to purge attached Storage photos
        const getRes = await fetch(
          `${sb.url}/rest/v1/${table}?id=eq.${id}&select=id,photos${kind === "comment" ? ",img" : ""}&limit=1`,
          { headers: sbHeaders(sb.serviceKey) }
        );
        const existingRows = getRes.ok ? await getRes.json().catch(() => []) : [];
        const targetRow = Array.isArray(existingRows) ? existingRows[0] : null;
        const photoUrls = getRowPhotoUrls(targetRow);

        const patchPayload = {
          is_deleted: true,
          deleted_at: new Date().toISOString(),
          photos: [],
          ...(kind === "comment" ? { img: null } : {})
        };
        const delRes = await fetch(`${sb.url}/rest/v1/${table}?id=eq.${id}`, {
          method: "PATCH",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" }),
          body: JSON.stringify(patchPayload)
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
            action: kind === "comment" ? "admin_delete_comment" : "admin_delete_dish_review",
            details: { id, deleted_photos: storageCleanup.deleted, time: new Date().toISOString() }
          })
        }).catch(() => {});

        return res.status(200).json({ ok: true, action, kind, deletedId: id, deletedPhotos: storageCleanup.deleted });
      }

      const patch = {};
      if (action === "reply") {
        const replyText = sanitizeCleanText(body.reply ?? body.owner_reply ?? "", 600);
        patch.owner_reply = replyText || null;
        patch.owner_reply_at = replyText ? new Date().toISOString() : null;
      } else if (action === "verify") {
        patch.is_verified = body.is_verified === true;
      }

      const updRes = await fetch(`${sb.url}/rest/v1/${table}?id=eq.${id}&is_deleted=eq.false`, {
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
          action: `admin_review_${action}`,
          details: { kind, id, time: new Date().toISOString() }
        })
      }).catch(() => {});

      return res.status(200).json({
        ok: true,
        action,
        kind,
        row: sanitizeReviewRowPublic(updatedRows[0])
      });
    }

    // Privileged Edge Bridge fallback (purges Storage + checks PIN cleanly) when SUPABASE_SERVICE_ROLE_KEY is unset on Vercel
    if (!pin) {
      return res.status(401).json({ ok: false, error: "Vui lòng nhập lại mã PIN quản trị." });
    }
    const bridgeMod = await invokeReviewEdgeBridge(sb, {
      action: "admin-review-action",
      subAction: action,
      pin,
      kind,
      id,
      reply: action === "reply" ? sanitizeCleanText(body.reply ?? body.owner_reply ?? "", 600) : undefined,
      is_verified: action === "verify" ? (body.is_verified === true) : undefined
    });
    if (bridgeMod.ok) {
      if (action === "delete") {
        return res.status(200).json({ ok: true, action, kind, deletedId: id, deletedPhotos: bridgeMod.data?.deletedPhotos || 0 });
      }
      return res.status(200).json({
        ok: true,
        action,
        kind,
        row: sanitizeReviewRowPublic(bridgeMod.data?.row)
      });
    }
    if (action === "delete") {
      const rpcName = kind === "comment" ? "admin_delete_comment" : "admin_delete_dish_review";
      const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/${rpcName}`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_pin: pin, p_id: id })
      });
      if (!rpcRes.ok) {
        const d = await rpcRes.json().catch(() => ({}));
        return res.status(400).json({ ok: false, error: d?.message || "Không xóa được đánh giá." });
      }
      return res.status(200).json({ ok: true, action, kind, deletedId: id, deletedPhotos: 0 });
    }

    const rpcBody = {
      p_pin: pin,
      p_kind: kind,
      p_id: id,
      p_owner_reply: action === "reply" ? sanitizeCleanText(body.reply ?? body.owner_reply ?? "", 600) : null,
      p_is_verified: action === "verify" ? (body.is_verified === true) : null
    };
    const modRes = await fetch(`${sb.url}/rest/v1/rpc/admin_moderate_review`, {
      method: "POST",
      headers: sbHeaders(sb.key),
      body: JSON.stringify(rpcBody)
    });
    const modData = await modRes.json().catch(() => ({}));
    if (!modRes.ok) {
      return res.status(400).json({ ok: false, error: modData?.message || "Không cập nhật được đánh giá." });
    }
    return res.status(200).json({
      ok: true,
      action,
      kind,
      row: sanitizeReviewRowPublic(modData)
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
      true // dish-images permits upload after server PIN check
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
