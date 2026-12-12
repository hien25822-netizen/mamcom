// Shared helpers for Review & Dish Media Uploads, Magic-Bytes validation, Nicknames, and Private Verified-Buyer checks
import crypto from "node:crypto";
import { getVietnamNowParts } from "../_shared.js";

export const MAX_REVIEW_PHOTO_BYTES = 512000; // 500 KB (500 * 1024)
export const MAX_REVIEW_PHOTOS = 3;

export const CULINARY_NICKNAMES_VI = [
  "Mẹ Bắp",
  "Cô Út Bếp Quê",
  "Anh Tùng Cơm Nhà",
  "Chị Lan Góc Bếp",
  "Bé Mỡ",
  "Bố Sóc",
  "Chị Hân Thích Nấu",
  "Bếp Nhỏ Nhà Vy",
  "Anh Minh Văn Phòng",
  "Mẹ Cam",
  "Chị Thảo Cầu Giấy",
  "Cô Ba Nấu Khéo",
  "Em Linh Ăn Ngon",
  "Anh Khôi Chiều Muộn"
];

export const CULINARY_NICKNAMES_EN = [
  "Hanoi Food Lover",
  "Chef At Home",
  "Tay Ho Foodie",
  "Mama's Table",
  "Quick Wok Hanoi",
  "Ba Dinh Home Cook",
  "Bowl & Chopsticks",
  "Cozy Kitchen Fan",
  "Expats Cook VN",
  "Warm Pot Foodie"
];

export function sanitizeCleanText(raw, maxLen = 600) {
  return String(raw || "")
    .replace(/\u0000/g, "")
    .replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, maxLen);
}

export function detectImageFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  // WebP: "RIFF" + 4-byte size + "WEBP"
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

export function decodeAndValidateBase64Image(rawInput) {
  const raw = String(rawInput || "").trim();
  if (!raw) {
    return { ok: false, status: 400, error: "Thiếu dữ liệu ảnh tải lên." };
  }

  let base64Part = raw;
  const dataUrlMatch = raw.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (raw.startsWith("data:")) {
    if (!dataUrlMatch) {
      return { ok: false, status: 400, error: "Định dạng ảnh không hợp lệ (chỉ hỗ trợ WebP, JPG, PNG)." };
    }
    const declaredMime = String(dataUrlMatch[1] || "").toLowerCase().trim();
    if (!["image/webp", "image/jpeg", "image/jpg", "image/png"].includes(declaredMime)) {
      return { ok: false, status: 400, error: "Định dạng ảnh không được hỗ trợ (chỉ chấp nhận WebP/JPG/PNG)." };
    }
    base64Part = dataUrlMatch[2];
  } else if (!/^[A-Za-z0-9+/=\r\n]+$/.test(base64Part)) {
    return { ok: false, status: 400, error: "Dữ liệu base64 ảnh không hợp lệ." };
  }

  const normalizedB64 = base64Part.replace(/\s+/g, "");
  if (!normalizedB64 || normalizedB64.length > 740000) {
    return { ok: false, status: 413, error: "Ảnh quá lớn sau nén (tối đa 500KB/ảnh)." };
  }

  const buffer = Buffer.from(normalizedB64, "base64");
  if (!buffer || buffer.length < 12) {
    return { ok: false, status: 400, error: "File ảnh bị lỗi hoặc rỗng." };
  }
  if (buffer.length > MAX_REVIEW_PHOTO_BYTES) {
    return { ok: false, status: 413, error: "Ảnh vượt quá giới hạn 500KB/ảnh sau nén." };
  }

  const fmt = detectImageFormat(buffer);
  if (!fmt) {
    return { ok: false, status: 400, error: "Magic Bytes không khớp WebP, JPEG hoặc PNG hợp lệ." };
  }

  return { ok: true, buffer, ext: fmt.ext, mime: fmt.mime };
}

export function buildStorageObjectPath(prefixFolder, ext) {
  const vn = getVietnamNowParts(Date.now());
  const yyyy = vn.ymd.slice(0, 4);
  const mm = vn.ymd.slice(5, 7);
  const id = crypto.randomUUID();
  return `${prefixFolder}/${yyyy}/${mm}/${id}.${ext}`;
}

export async function uploadToSupabaseBucket(sb, bucket, objectPath, buffer, mime, allowAnonFallback = false) {
  const tokenKey = sb.hasServiceKey ? sb.serviceKey : (allowAnonFallback ? sb.key : "");
  if (!tokenKey) {
    return {
      ok: false,
      status: 503,
      error: "Chưa cấu hình SUPABASE_SERVICE_ROLE_KEY trên Vercel để lưu ảnh vào Storage."
    };
  }

  const uploadUrl = `${sb.url}/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath}`;
  const upRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      apikey: tokenKey,
      Authorization: `Bearer ${tokenKey}`,
      "Content-Type": mime,
      "cache-control": "public, max-age=31536000, immutable",
      "x-upsert": "false"
    },
    body: buffer
  });

  if (!upRes.ok) {
    const errText = await upRes.text().catch(() => "");
    return {
      ok: false,
      status: upRes.status >= 400 ? upRes.status : 500,
      error: `Không thể lưu ảnh vào Storage (${upRes.status}): ${errText.slice(0, 180)}`
    };
  }

  const publicUrl = `${sb.url}/storage/v1/object/public/${bucket}/${objectPath}`;
  return { ok: true, url: publicUrl, path: objectPath };
}

export function extractStoragePathFromUrl(rawUrl, sbUrl, bucket) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsedUrl = new URL(rawUrl.trim());
    const parsedSb = new URL(sbUrl);
    if (parsedUrl.origin !== parsedSb.origin) return null;
    const prefix = `/storage/v1/object/public/${bucket}/`;
    if (!parsedUrl.pathname.startsWith(prefix)) return null;
    const rel = decodeURIComponent(parsedUrl.pathname.slice(prefix.length)).replace(/^\/+/, "");
    if (!rel || rel.includes("..") || rel.includes("\\") || rel.length > 300) return null;
    return rel;
  } catch {
    return null;
  }
}

export async function deleteStorageObjectsByUrls(sb, bucket, urls) {
  if (!sb?.hasServiceKey || !Array.isArray(urls) || !urls.length) {
    return { deleted: 0 };
  }
  const uniquePaths = [];
  const seen = new Set();
  for (const u of urls) {
    const p = extractStoragePathFromUrl(u, sb.url, bucket);
    if (p && !seen.has(p)) {
      seen.add(p);
      uniquePaths.push(p);
    }
  }
  if (!uniquePaths.length) return { deleted: 0 };

  try {
    const delRes = await fetch(`${sb.url}/storage/v1/object/${encodeURIComponent(bucket)}`, {
      method: "DELETE",
      headers: {
        apikey: sb.serviceKey,
        Authorization: `Bearer ${sb.serviceKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ prefixes: uniquePaths })
    });
    return { deleted: delRes.ok ? uniquePaths.length : 0 };
  } catch {
    return { deleted: 0 };
  }
}

export function sanitizeReviewPhotoUrls(rawPhotos, sbUrl, legacySingleImg = "") {
  const inputList = Array.isArray(rawPhotos) ? [...rawPhotos] : [];
  if (legacySingleImg && !inputList.includes(legacySingleImg)) {
    inputList.unshift(legacySingleImg);
  }
  if (inputList.length > MAX_REVIEW_PHOTOS) {
    return { ok: false, error: `Tối đa ${MAX_REVIEW_PHOTOS} ảnh cho mỗi đánh giá.` };
  }

  let sbOrigin = "";
  try {
    sbOrigin = new URL(sbUrl).origin;
  } catch {
    return { ok: false, error: "Cấu hình Storage URL không hợp lệ." };
  }

  const out = [];
  const seen = new Set();
  for (const item of inputList) {
    const s = String(item || "").trim();
    if (!s) continue;
    let parsed;
    try {
      parsed = new URL(s);
    } catch {
      return { ok: false, error: "URL ảnh đánh giá không hợp lệ." };
    }
    if (parsed.origin !== sbOrigin) {
      return { ok: false, error: "Ảnh đánh giá phải được lưu trên Storage của Mâm Cơm." };
    }
    if (!/^\/storage\/v1\/object\/public\/review-photos\/reviews\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\.(webp|jpg|png)$/.test(parsed.pathname)) {
      return { ok: false, error: "Đường dẫn ảnh đánh giá không hợp lệ." };
    }
    const cleanUrl = `${sbOrigin}${parsed.pathname}`;
    if (!seen.has(cleanUrl)) {
      seen.add(cleanUrl);
      out.push(cleanUrl);
    }
  }
  return { ok: true, photos: out };
}

export function normalizePhoneVN(rawPhone) {
  let digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("84") && digits.length >= 10 && digits.length <= 12) {
    digits = "0" + digits.slice(2);
  }
  if (!/^0\d{8,10}$/.test(digits)) return "";
  return digits;
}

export async function checkPhoneVerifiedBuyer(sb, rawPhone) {
  const cleanPhone = normalizePhoneVN(rawPhone);
  if (!cleanPhone || !sb?.hasServiceKey) return false;
  try {
    const res = await fetch(
      `${sb.url}/rest/v1/orders?select=phone,status&status=in.(confirmed,preparing,prepping,done,completed)&limit=2000`,
      {
        headers: {
          apikey: sb.serviceKey,
          Authorization: `Bearer ${sb.serviceKey}`,
          "Content-Type": "application/json"
        }
      }
    );
    if (!res.ok) return false;
    const rows = await res.json().catch(() => []);
    if (!Array.isArray(rows)) return false;
    return rows.some((r) => normalizePhoneVN(r?.phone) === cleanPhone);
  } catch {
    return false;
  }
}

export function pickCulinaryNickname(lang, recentRows = []) {
  const pool = String(lang || "vi").toLowerCase() === "en"
    ? CULINARY_NICKNAMES_EN
    : CULINARY_NICKNAMES_VI;
  const recentSet = new Set(
    (Array.isArray(recentRows) ? recentRows : [])
      .slice(0, 3)
      .map((r) => String(r?.name || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const candidates = pool.filter((n) => !recentSet.has(n.toLowerCase()));
  const activePool = candidates.length ? candidates : pool;
  const idx = crypto.randomInt(0, activePool.length);
  return activePool[idx];
}

export function sanitizeReviewRowPublic(row) {
  const rawPhotos = Array.isArray(row?.photos)
    ? row.photos.filter((u) => typeof u === "string" && /^https?:\/\//i.test(u.trim())).map((u) => u.trim())
    : [];
  if (!rawPhotos.length && typeof row?.img === "string" && /^https?:\/\//i.test(row.img.trim())) {
    rawPhotos.push(row.img.trim());
  }
  const out = {
    id: row?.id,
    rating: Math.min(5, Math.max(1, parseInt(row?.rating, 10) || 5)),
    text: String(row?.text || ""),
    name: String(row?.name || ""),
    ts: Number(row?.ts) || 0,
    img: rawPhotos[0] || null,
    photos: rawPhotos.slice(0, MAX_REVIEW_PHOTOS),
    is_verified: Boolean(row?.is_verified),
    owner_reply: row?.owner_reply ? String(row.owner_reply) : null,
    owner_reply_at: row?.owner_reply_at || null,
    created_at: row?.created_at || null
  };
  if (row?.dish_key !== undefined) out.dish_key = String(row.dish_key || "");
  if (row?.dish_name !== undefined) out.dish_name = String(row.dish_name || "");
  return out;
}
