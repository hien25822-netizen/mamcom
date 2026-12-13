// Mâm Cơm — Privileged Unified Review, Multi-Photo Storage, Permanent Translation Persistence & Admin Moderation Edge Function
// Invoked server-to-server by Vercel /api/reviews & /api/admin using native SUPABASE_SERVICE_ROLE_KEY.
import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_BYTES = 512000;
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const UNIFIED_SELECT =
  "id, author_name, rating, content, lang_orig, content_vi, content_en, dish_keys, photos, is_verified, owner_reply, owner_reply_vi, owner_reply_en, owner_reply_at, created_at, has_exact_time";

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

function sanitizeDishKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const clean = sanitizeText(item, 120);
    if (clean && /^[a-z0-9][a-z0-9_-]*$/i.test(clean) && !out.includes(clean)) {
      out.push(clean);
      if (out.length >= 12) break;
    }
  }
  return out;
}

function detectImageFormat(buf: Uint8Array): { ext: string; mime: string } | null {
  if (!buf || buf.length < 12) return null;
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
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
    if (upErr) return json({ ok: false, error: "Storage upload failed: " + upErr.message }, 500);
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

  // ---- 3. PERSIST CACHED TRANSLATIONS TO unified_reviews (ONLY fills missing translation fields) ----
  if (action === "save-translations") {
    const items = Array.isArray(body.items) ? body.items.slice(0, 10) : [];
    let updated = 0;
    for (const item of items) {
      const id = String(item?.id || "").trim();
      if (!UUID_RE.test(id)) continue;
      const patch: Record<string, string> = {};
      if (typeof item.content_vi === "string" && item.content_vi.trim()) {
        patch.content_vi = sanitizeText(item.content_vi, 900);
      }
      if (typeof item.content_en === "string" && item.content_en.trim()) {
        patch.content_en = sanitizeText(item.content_en, 900);
      }
      if (typeof item.owner_reply_vi === "string" && item.owner_reply_vi.trim()) {
        patch.owner_reply_vi = sanitizeText(item.owner_reply_vi, 900);
      }
      if (typeof item.owner_reply_en === "string" && item.owner_reply_en.trim()) {
        patch.owner_reply_en = sanitizeText(item.owner_reply_en, 900);
      }
      if (Object.keys(patch).length > 0) {
        const { error: pErr } = await supabase.from("unified_reviews").update(patch).eq("id", id);
        if (!pErr) updated++;
      }
    }
    return json({ ok: true, updated }, 200);
  }

  // ---- 4. ADMIN UNIFIED REVIEW MODERATION (REPLY / VERIFY / DELETE + STORAGE PURGE) ----
  if (action === "admin-review-action") {
    const pin = String(body.pin || "").trim();
    const { data: pinOk } = await supabase.rpc("admin_verify_pin", { p_pin: pin });
    if (pinOk !== true) return json({ ok: false, error: "Mã PIN quản trị không chính xác." }, 401);

    const subAction = String(body.subAction || body.modAction || "").trim().toLowerCase();
    const id = String(body.id || "").trim();
    if (!UUID_RE.test(id)) return json({ ok: false, error: "ID đánh giá không hợp lệ." }, 400);

    if (subAction === "delete") {
      const { data: targetRow } = await supabase.from("unified_reviews").select("id, photos").eq("id", id).maybeSingle();
      const rawUrls: string[] = Array.isArray((targetRow as any)?.photos)
        ? (targetRow as any).photos.filter((u: unknown) => typeof u === "string")
        : [];
      const removePaths = Array.from(new Set(rawUrls.map(extractReviewPhotoPath).filter(Boolean) as string[]));

      const { error: delErr } = await supabase.from("unified_reviews").delete().eq("id", id);
      if (delErr) return json({ ok: false, error: delErr.message }, 500);

      let deletedPhotos = 0;
      if (removePaths.length) {
        const { error: rmErr } = await supabase.storage.from("review-photos").remove(removePaths);
        if (!rmErr) deletedPhotos = removePaths.length;
      }

      await supabase.from("audit_logs").insert({
        action: "admin_delete_unified_review",
        details: { id, deleted_photos: deletedPhotos, time: new Date().toISOString() },
      });

      const { data: rows } = await supabase
        .from("unified_reviews")
        .select(UNIFIED_SELECT)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(300);
      return json({ ok: true, deletedId: id, deletedPhotos, reviews: rows || [] }, 200);
    }

    const patch: Record<string, unknown> = {};
    if (subAction === "reply") {
      const rep = sanitizeText(body.reply ?? body.owner_reply ?? "", 600);
      patch.owner_reply = rep || null;
      patch.owner_reply_vi = rep ? (sanitizeText(body.owner_reply_vi ?? "", 800) || null) : null;
      patch.owner_reply_en = rep ? (sanitizeText(body.owner_reply_en ?? "", 800) || null) : null;
      patch.owner_reply_at = rep ? new Date().toISOString() : null;
    } else if (subAction === "verify") {
      patch.is_verified = body.is_verified === true;
    } else {
      return json({ ok: false, error: "Hành động không hợp lệ." }, 400);
    }

    const { data: updRow, error: updErr } = await supabase
      .from("unified_reviews")
      .update(patch)
      .eq("id", id)
      .select(UNIFIED_SELECT)
      .single();
    if (updErr || !updRow) return json({ ok: false, error: "Không tìm thấy đánh giá để cập nhật." }, 404);

    await supabase.from("audit_logs").insert({
      action: `admin_unified_review_${subAction}`,
      details: { id, time: new Date().toISOString() },
    });
    return json({ ok: true, row: updRow }, 200);
  }

  // ---- 5. SUBMIT UNIFIED REVIEW ----
  const visitorId = sanitizeText(body.visitorId || "anon", 80) || "anon";
  const text = sanitizeText(body.text ?? body.content, 600);
  if (text.length < 2) return json({ ok: false, error: "Nội dung đánh giá cần ít nhất 2 ký tự." }, 400);

  const authorName = sanitizeText(body.name ?? body.author_name ?? "", 60);
  let rating = parseInt(String(body.rating ?? 5), 10);
  if (!(rating >= 1 && rating <= 5)) rating = 5;

  const photoCheck = sanitizePhotoUrls(body.photos, String(body.img || "").trim());
  if (!photoCheck.ok) return json({ ok: false, error: photoCheck.error }, 400);
  const photos = photoCheck.photos;
  const dishKeys = sanitizeDishKeys(body.dishKeys ?? body.dish_keys ?? (body.dishKey ? [body.dishKey] : []));

  const nowSec = Math.floor(Date.now() / 1000);
  const { data: rl } = await supabase.from("rate_limits").select("last_ts").eq("visitor_id", visitorId).maybeSingle();
  if (rl && rl.last_ts != null && nowSec - rl.last_ts < 15) {
    return json({ ok: false, error: "rate-limited" }, 429);
  }

  const langOrig = body.langOrig === "en" ? "en" : "vi";
  const contentVi = sanitizeText(body.contentVi ?? (langOrig === "vi" ? text : ""), 900) || null;
  const contentEn = sanitizeText(body.contentEn ?? (langOrig === "en" ? text : ""), 900) || null;

  const { data: created, error: insErr } = await supabase
    .from("unified_reviews")
    .insert({
      author_name: authorName,
      rating,
      content: text,
      lang_orig: langOrig,
      content_vi: contentVi,
      content_en: contentEn,
      dish_keys: dishKeys,
      photos,
      is_verified: false,
      has_exact_time: true,
    })
    .select(UNIFIED_SELECT)
    .single();
  if (insErr || !created) return json({ ok: false, error: insErr ? insErr.message : "insert failed" }, 500);

  await supabase.from("rate_limits").upsert({ visitor_id: visitorId, last_ts: nowSec });
  const { data: rows } = await supabase
    .from("unified_reviews")
    .select(UNIFIED_SELECT)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(300);

  return json({ ok: true, id: created.id, review: created, reviews: rows || [] }, 200);
});
