// Mâm Cơm — Privileged Review, Multi-Photo Storage & Admin Moderation Edge Function
// Invoked server-to-server by Vercel /api/reviews & /api/admin (never blocked by browser CORS/adblockers)
// Runs cleanly with Supabase's built-in SUPABASE_SERVICE_ROLE_KEY even when Vercel only has publishable SUPABASE_KEY.
import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_BYTES = 512000;
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-visitor-id, x-supabase-api-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function sanitizeText(raw: unknown, maxLen = 600): string {
  return String(raw || "")
    .replace(/\u0000/g, "")
    .replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, maxLen);
}

function detectImageFormat(buf: Uint8Array): { ext: string; mime: string } | null {
  if (!buf || buf.length < 12) return null;
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  return null;
}

function decodeBase64Image(rawInput: unknown): { ok: true; bytes: Uint8Array; ext: string; mime: string } | { ok: false; status: number; error: string } {
  const raw = String(rawInput || "").trim();
  if (!raw) return { ok: false, status: 400, error: "Thiếu dữ liệu ảnh." };

  let b64 = raw;
  const m = raw.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (raw.startsWith("data:")) {
    if (!m) return { ok: false, status: 400, error: "Định dạng ảnh không hợp lệ (chỉ hỗ trợ WebP/JPG/PNG)." };
    const decl = String(m[1] || "").toLowerCase().trim();
    if (!["image/webp", "image/jpeg", "image/jpg", "image/png"].includes(decl)) {
      return { ok: false, status: 400, error: "Định dạng ảnh không được hỗ trợ." };
    }
    b64 = m[2];
  } else if (!/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) {
    return { ok: false, status: 400, error: "Dữ liệu base64 ảnh không hợp lệ." };
  }

  const cleanB64 = b64.replace(/\s+/g, "");
  if (!cleanB64 || cleanB64.length > 740000) {
    return { ok: false, status: 413, error: "Ảnh vượt quá 500KB sau nén." };
  }

  let binStr: string;
  try {
    binStr = atob(cleanB64);
  } catch {
    return { ok: false, status: 400, error: "Dữ liệu base64 bị lỗi." };
  }

  if (binStr.length < 12) return { ok: false, status: 400, error: "File ảnh rỗng hoặc lỗi." };
  if (binStr.length > MAX_BYTES) return { ok: false, status: 413, error: "Ảnh vượt quá giới hạn 500KB/ảnh." };

  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);

  const fmt = detectImageFormat(bytes);
  if (!fmt) return { ok: false, status: 400, error: "Magic Bytes không khớp WebP, JPEG hoặc PNG." };
  return { ok: true, bytes, ext: fmt.ext, mime: fmt.mime };
}

function getVnYearMonth(): { yyyy: string; mm: string } {
  const vn = new Date(Date.now() + 7 * 3600 * 1000);
  const yyyy = String(vn.getUTCFullYear());
  const mm = String(vn.getUTCMonth() + 1).padStart(2, "0");
  return { yyyy, mm };
}

function sanitizePhotoUrls(rawPhotos: unknown, legacyImg = ""): { ok: true; photos: string[] } | { ok: false; error: string } {
  const list: string[] = Array.isArray(rawPhotos) ? rawPhotos.map((u) => String(u || "").trim()).filter(Boolean) : [];
  if (legacyImg && !list.includes(legacyImg)) list.unshift(legacyImg);
  if (list.length > 3) return { ok: false, error: "Tối đa 3 ảnh cho mỗi đánh giá." };

  const origin = new URL(SB_URL).origin;
  const out: string[] = [];
  for (const s of list) {
    let parsed: URL;
    try {
      parsed = new URL(s);
    } catch {
      return { ok: false, error: "URL ảnh đánh giá không hợp lệ." };
    }
    if (parsed.origin !== origin) {
      return { ok: false, error: "Ảnh đánh giá phải được lưu trên Storage của Mâm Cơm." };
    }
    if (!/^\/storage\/v1\/object\/public\/review-photos\/reviews\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\.(webp|jpg|png)$/.test(parsed.pathname)) {
      return { ok: false, error: "Đường dẫn ảnh đánh giá không hợp lệ." };
    }
    const clean = `${origin}${parsed.pathname}`;
    if (!out.includes(clean)) out.push(clean);
  }
  return { ok: true, photos: out };
}

function extractReviewPhotoPath(url: string): string | null {
  try {
    const parsed = new URL(url);
    const origin = new URL(SB_URL).origin;
    if (parsed.origin !== origin) return null;
    const prefix = "/storage/v1/object/public/review-photos/";
    if (!parsed.pathname.startsWith(prefix)) return null;
    const rel = decodeURIComponent(parsed.pathname.slice(prefix.length)).replace(/^\/+/, "");
    if (!rel || rel.includes("..")) return null;
    return rel;
  } catch {
    return null;
  }
}

function normalizePhoneVN(raw: unknown): string {
  let d = String(raw || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("84") && d.length >= 10 && d.length <= 12) d = "0" + d.slice(2);
  return /^0\d{8,10}$/.test(d) ? d : "";
}

async function checkPhoneVerifiedBuyer(supabase: ReturnType<typeof createClient>, rawPhone: unknown): Promise<boolean> {
  const target = normalizePhoneVN(rawPhone);
  if (!target) return false;
  const { data } = await supabase
    .from("orders")
    .select("phone")
    .in("status", ["confirmed", "preparing", "prepping", "done", "completed"])
    .limit(2000);
  if (!Array.isArray(data)) return false;
  return data.some((r) => normalizePhoneVN((r as any)?.phone) === target);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }

  const supabase = createClient(SB_URL, SB_SERVICE_KEY);
  const action = String(body.action || "submit-review").trim().toLowerCase();

  // ---- 1. UPLOAD REVIEW PHOTO -> Storage bucket 'review-photos' ----
  if (action === "upload-photo") {
    const dec = decodeBase64Image(body.image || body.dataUrl);
    if (!dec.ok) return json({ ok: false, error: dec.error }, dec.status);

    const { yyyy, mm } = getVnYearMonth();
    const objPath = `reviews/${yyyy}/${mm}/${crypto.randomUUID()}.${dec.ext}`;
    const { error: upErr } = await supabase.storage.from("review-photos").upload(objPath, dec.bytes, {
      contentType: dec.mime,
      cacheControl: "31536000",
      upsert: false,
    });
    if (upErr) {
      return json({ ok: false, error: "Storage upload failed: " + upErr.message }, 500);
    }
    const { data: pub } = supabase.storage.from("review-photos").getPublicUrl(objPath);
    return json({ ok: true, url: pub.publicUrl, mime: dec.mime, bytes: dec.bytes.length }, 200);
  }

  // ---- 2. ADMIN UPLOAD DISH IMAGE -> Storage bucket 'dish-images' ----
  if (action === "admin-upload-dish-image") {
    const pin = String(body.pin || "").trim();
    const { data: pinOk } = await supabase.rpc("admin_verify_pin", { p_pin: pin });
    if (pinOk !== true) return json({ ok: false, error: "Mã PIN quản trị không chính xác." }, 401);

    const dec = decodeBase64Image(body.image || body.dataUrl);
    if (!dec.ok) return json({ ok: false, error: dec.error }, dec.status);

    const { yyyy, mm } = getVnYearMonth();
    const objPath = `dishes/${yyyy}/${mm}/${crypto.randomUUID()}.${dec.ext}`;
    const { error: upErr } = await supabase.storage.from("dish-images").upload(objPath, dec.bytes, {
      contentType: dec.mime,
      cacheControl: "31536000",
      upsert: false,
    });
    if (upErr) return json({ ok: false, error: "Dish image upload failed: " + upErr.message }, 500);
    const { data: pub } = supabase.storage.from("dish-images").getPublicUrl(objPath);
    return json({ ok: true, url: pub.publicUrl, mime: dec.mime, bytes: dec.bytes.length }, 200);
  }

  // ---- 3. ADMIN REVIEW MODERATION (REPLY / VERIFY / DELETE + STORAGE PURGE) ----
  if (action === "admin-review-action") {
    const pin = String(body.pin || "").trim();
    const { data: pinOk } = await supabase.rpc("admin_verify_pin", { p_pin: pin });
    if (pinOk !== true) return json({ ok: false, error: "Mã PIN quản trị không chính xác." }, 401);

    const kind = String(body.kind || "dish").trim().toLowerCase() === "comment" ? "comment" : "dish";
    const subAction = String(body.subAction || body.modAction || "").trim().toLowerCase();
    const table = kind === "comment" ? "comments" : "dish_reviews";
    const id = parseInt(String(body.id || ""), 10);
    if (!Number.isFinite(id) || id <= 0) return json({ ok: false, error: "ID đánh giá không hợp lệ." }, 400);

    if (subAction === "delete") {
      const selectCols = kind === "comment" ? "id, photos, img" : "id, photos";
      const { data: targetRow } = await supabase.from(table).select(selectCols).eq("id", id).maybeSingle();
      const rawUrls: string[] = [];
      if (targetRow && Array.isArray((targetRow as any).photos)) {
        for (const u of (targetRow as any).photos) if (typeof u === "string") rawUrls.push(u);
      }
      if (targetRow && typeof (targetRow as any).img === "string" && (targetRow as any).img) {
        rawUrls.push((targetRow as any).img);
      }
      const removePaths = Array.from(new Set(rawUrls.map(extractReviewPhotoPath).filter(Boolean) as string[]));

      const patchDel: Record<string, unknown> = {
        is_deleted: true,
        deleted_at: new Date().toISOString(),
        photos: [],
      };
      if (kind === "comment") patchDel.img = null;

      const { error: delErr } = await supabase.from(table).update(patchDel).eq("id", id);
      if (delErr) return json({ ok: false, error: delErr.message }, 500);

      let deletedPhotos = 0;
      if (removePaths.length) {
        const { error: rmErr } = await supabase.storage.from("review-photos").remove(removePaths);
        if (!rmErr) deletedPhotos = removePaths.length;
      }

      await supabase.from("audit_logs").insert({
        action: kind === "comment" ? "admin_delete_comment" : "admin_delete_dish_review",
        details: { id, deleted_photos: deletedPhotos, time: new Date().toISOString() },
      });

      if (kind === "comment") {
        const { data: rows } = await supabase
          .from("comments")
          .select("id, rating, text, ts, name, img, photos, is_verified, owner_reply, owner_reply_at, created_at")
          .eq("is_deleted", false)
          .order("ts", { ascending: false })
          .order("id", { ascending: false })
          .limit(200);
        return json({ ok: true, kind, deletedId: id, deletedPhotos, comments: rows || [] }, 200);
      }
      const { data: rows } = await supabase
        .from("dish_reviews")
        .select("id, dish_key, dish_name, rating, text, name, ts, photos, is_verified, owner_reply, owner_reply_at, created_at")
        .eq("is_deleted", false)
        .order("ts", { ascending: false })
        .order("id", { ascending: false })
        .limit(300);
      return json({ ok: true, kind, deletedId: id, deletedPhotos, reviews: rows || [] }, 200);
    }

    const patch: Record<string, unknown> = {};
    if (subAction === "reply") {
      const rep = sanitizeText(body.reply ?? body.owner_reply ?? "", 600);
      patch.owner_reply = rep || null;
      patch.owner_reply_at = rep ? new Date().toISOString() : null;
    } else if (subAction === "verify") {
      patch.is_verified = body.is_verified === true;
    } else {
      return json({ ok: false, error: "Hành động không hợp lệ." }, 400);
    }

    const retCols = kind === "comment"
      ? "id, rating, text, ts, name, img, photos, is_verified, owner_reply, owner_reply_at, created_at"
      : "id, dish_key, dish_name, rating, text, name, ts, photos, is_verified, owner_reply, owner_reply_at, created_at";

    const { data: updRow, error: updErr } = await supabase
      .from(table)
      .update(patch)
      .eq("id", id)
      .eq("is_deleted", false)
      .select(retCols)
      .single();
    if (updErr || !updRow) return json({ ok: false, error: "Không tìm thấy đánh giá để cập nhật." }, 404);

    await supabase.from("audit_logs").insert({
      action: `admin_review_${subAction}`,
      details: { kind, id, time: new Date().toISOString() },
    });
    return json({ ok: true, kind, row: updRow }, 200);
  }

  // ---- 4. SUBMIT COMMENT OR DISH REVIEW ----
  const kind = String(body.kind || (body.dishKey ? "dish" : "comment")).trim().toLowerCase() === "comment" ? "comment" : "dish";
  const visitorId = sanitizeText(body.visitorId || "anon", 80) || "anon";
  const text = sanitizeText(body.text, 600);
  if (text.length < 2) return json({ ok: false, error: "Nội dung đánh giá cần ít nhất 2 ký tự." }, 400);

  const name = sanitizeText(body.name, 60); // strictly "" when left blank — NO fake names!
  let rating = parseInt(String(body.rating ?? 5), 10);
  if (!(rating >= 1 && rating <= 5)) rating = 5;

  const photoCheck = sanitizePhotoUrls(body.photos, String(body.img || "").trim());
  if (!photoCheck.ok) return json({ ok: false, error: photoCheck.error }, 400);
  const photos = photoCheck.photos;

  const dishKey = sanitizeText(body.dishKey || body.dish_key || "", 120);
  const dishName = sanitizeText(body.dishName || body.dish_name || "", 140);
  if (kind === "dish" && !dishKey) return json({ ok: false, error: "Thiếu mã món ăn (dishKey)." }, 400);

  const nowSec = Math.floor(Date.now() / 1000);
  if (kind === "comment") {
    const { data: rl } = await supabase.from("rate_limits").select("last_ts").eq("visitor_id", visitorId).maybeSingle();
    if (rl && rl.last_ts != null && nowSec - rl.last_ts < 15) {
      return json({ ok: false, error: "rate-limited" }, 429);
    }
  } else {
    const rKey = `${visitorId}:${dishKey}`.slice(0, 180);
    const { data: rl } = await supabase.from("dish_review_rate_limits").select("last_ts").eq("rate_key", rKey).maybeSingle();
    if (rl && rl.last_ts != null && nowSec - rl.last_ts < 15) {
      return json({ ok: false, error: "rate-limited" }, 429);
    }
  }

  const isVerified = await checkPhoneVerifiedBuyer(supabase, body.phone || body.orderPhone || "");

  if (kind === "comment") {
    const { data: created, error: insErr } = await supabase
      .from("comments")
      .insert({ rating, text, ts: nowSec, name, img: photos[0] || null, photos, is_verified: isVerified })
      .select("id, rating, text, ts, name, img, photos, is_verified, owner_reply, owner_reply_at, created_at")
      .single();
    if (insErr || !created) return json({ ok: false, error: insErr ? insErr.message : "insert failed" }, 500);

    await supabase.from("rate_limits").upsert({ visitor_id: visitorId, last_ts: nowSec });
    const { data: rows } = await supabase
      .from("comments")
      .select("id, rating, text, ts, name, img, photos, is_verified, owner_reply, owner_reply_at, created_at")
      .eq("is_deleted", false)
      .order("ts", { ascending: false })
      .order("id", { ascending: false })
      .limit(200);
    return json({ ok: true, kind: "comment", id: created.id, review: created, comments: rows || [] }, 200);
  }

  const { data: created, error: insErr } = await supabase
    .from("dish_reviews")
    .insert({ dish_key: dishKey, dish_name: dishName || dishKey, rating, text, name, ts: nowSec, photos, is_verified: isVerified })
    .select("id, dish_key, dish_name, rating, text, name, ts, photos, is_verified, owner_reply, owner_reply_at, created_at")
    .single();
  if (insErr || !created) return json({ ok: false, error: insErr ? insErr.message : "insert failed" }, 500);

  const rKey = `${visitorId}:${dishKey}`.slice(0, 180);
  await supabase.from("dish_review_rate_limits").upsert({ rate_key: rKey, last_ts: nowSec });
  const { data: rows } = await supabase
    .from("dish_reviews")
    .select("id, dish_key, dish_name, rating, text, name, ts, photos, is_verified, owner_reply, owner_reply_at, created_at")
    .eq("is_deleted", false)
    .order("ts", { ascending: false })
    .order("id", { ascending: false })
    .limit(300);
  return json({ ok: true, kind: "dish", id: created.id, review: created, reviews: rows || [] }, 200);
});
