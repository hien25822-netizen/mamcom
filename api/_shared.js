// Shared server-side helpers for Mâm Cơm Vercel Serverless Functions
import crypto from "crypto";

export const DEFAULT_SUPABASE_URL = "https://sdlpldhldyyytkbpujdk.supabase.co";
export const DEFAULT_SUPABASE_KEY = "sb_publishable_9-Z47h5jf1Dtj2ZJ-RslwA_RjL1rz9_";

export const DEFAULT_PRICING = {
  matrix: {
    p1: { m2: 79000, m3: 72000, m4: 69000 },
    p2: { m2: 69000, m3: 64000, m4: 62000 },
    p3: { m2: 66000, m3: 62000, m4: 59000 },
    p4: { m2: 66000, m3: 62000, m4: 59000 }
  },
  standardMeatGrams: 150,
  upgradeMeatGrams: 200,
  extraMeatPerServing: 15000,
  solo2: 79000,
  solo34: 72000,
  group2: 69000,
  group34: 64000
};

export const DEFAULT_DELIVERY_SCHEDULE = {
  blockedDates: [],
  minDeliveryDate: "",
  holidayNotice: "",
  cutoffEnabled: true,
  cutoffHour: 22
};

export const DEFAULT_SHIPPING_CONFIG = {
  mode: "flat_per_trip",
  zone1TripFee: 20000,
  zone2TripFee: 30000,
  zone1AnchorFee: 30000,
  zone2AnchorFee: 55000,
  firstOrderPromoEnabled: true,
  firstOrderMaxDiscount: 30000,
  zone1Districts: ["Hai Bà Trưng", "Hoàn Kiếm", "Đống Đa", "Hoàng Mai", "Ba Đình"],
  zone2Districts: ["Thanh Xuân", "Cầu Giấy", "Tây Hồ", "Long Biên", "Hà Đông", "Nam Từ Liêm", "Bắc Từ Liêm", "Gia Lâm", "Thanh Trì"]
};

export const DEFAULT_ANALYTICS_CONFIG = {
  clarityId: ""
};

export function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
  const anonKey = process.env.SUPABASE_KEY || DEFAULT_SUPABASE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || "";
  return {
    url,
    anonKey,
    serviceKey,
    hasServiceKey: Boolean(serviceKey),
    key: serviceKey || anonKey
  };
}

export function sbHeaders(key, extra = {}) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    ...extra
  };
}

export function parseJsonBody(req) {
  if (!req || req.body === undefined || req.body === null) return {};
  if (typeof req.body === "string") {
    try {
      const parsed = JSON.parse(req.body);
      return (parsed && typeof parsed === "object") ? parsed : {};
    } catch {
      return {};
    }
  }
  return (typeof req.body === "object") ? req.body : {};
}

export function timingSafeEqualStr(a, b) {
  const ha = crypto.createHash("sha256").update(String(a ?? ""), "utf8").digest();
  const hb = crypto.createHash("sha256").update(String(b ?? ""), "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function getClientIp(req) {
  const xff = req?.headers?.["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim().slice(0, 64);
  }
  const realIp = req?.headers?.["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return realIp.trim().slice(0, 64);
  }
  return "unknown";
}

// Light in-memory brute-force protection for Admin PIN endpoints
const pinFailBuckets = new Map();
const PIN_MAX_FAILS = 5;
const PIN_LOCK_MS = 10 * 60 * 1000;

function recordPinFailure(ip) {
  const now = Date.now();
  const cur = pinFailBuckets.get(ip) || { fails: 0, blockedUntil: 0 };
  if (cur.blockedUntil && cur.blockedUntil < now) {
    cur.fails = 0;
    cur.blockedUntil = 0;
  }
  cur.fails += 1;
  if (cur.fails >= PIN_MAX_FAILS) {
    cur.blockedUntil = now + PIN_LOCK_MS;
  }
  pinFailBuckets.set(ip, cur);
  if (pinFailBuckets.size > 500) {
    for (const [k, v] of pinFailBuckets.entries()) {
      if (v.blockedUntil && v.blockedUntil < now) pinFailBuckets.delete(k);
    }
  }
  return cur;
}

export function extractAdminPin(req) {
  const body = parseJsonBody(req);
  const headerPin = req?.headers?.["x-admin-pin"];
  if (typeof headerPin === "string" && headerPin.trim()) return headerPin.trim();
  if (typeof body?.pin === "string" && body.pin.trim()) return body.pin.trim();
  return "";
}

export function extractAdminToken(req) {
  const body = parseJsonBody(req);
  const headerTok = req?.headers?.["x-admin-token"];
  if (typeof headerTok === "string" && headerTok.trim()) return headerTok.trim();
  if (typeof body?.token === "string" && body.token.trim()) return body.token.trim();
  return "";
}

function getTokenSigningSecret() {
  return String(
    process.env.ADMIN_TOKEN_SECRET ||
    process.env.ADMIN_PIN ||
    process.env.PAYOS_CHECKSUM_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    "mamcom_admin_token_secret_v1"
  );
}

export function signAdminSessionToken(ttlMs = 8 * 3600 * 1000) {
  const exp = Date.now() + Math.max(60000, Number(ttlMs) || 8 * 3600 * 1000);
  const nonce = crypto.randomBytes(8).toString("hex");
  const payload = `${exp}.${nonce}`;
  const sig = crypto.createHmac("sha256", getTokenSigningSecret()).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

export function verifyAdminSessionToken(token) {
  const raw = String(token || "").trim();
  if (!raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 3) return false;
  const exp = Number(parts[0]);
  const nonce = parts[1];
  const sig = parts[2];
  if (!Number.isFinite(exp) || exp < Date.now() || !/^[a-f0-9]{8,32}$/i.test(nonce) || !/^[a-f0-9]{32,128}$/i.test(sig)) {
    return false;
  }
  const expected = crypto.createHmac("sha256", getTokenSigningSecret()).update(`${parts[0]}.${nonce}`).digest("hex");
  return timingSafeEqualStr(sig.toLowerCase(), expected.toLowerCase());
}

export async function verifyAdminPinServer(pin, req) {
  const cleanPin = String(pin || "").trim();
  const ip = getClientIp(req);
  const now = Date.now();
  const bucket = pinFailBuckets.get(ip);
  if (bucket && bucket.blockedUntil > now) {
    return {
      ok: false,
      status: 429,
      error: "Tài khoản chủ tạm khóa 10 phút do nhập sai PIN quá nhiều lần!"
    };
  }

  const token = extractAdminToken(req);
  if (!cleanPin && token) {
    if (verifyAdminSessionToken(token)) {
      return { ok: true, viaToken: true };
    }
    recordPinFailure(ip);
    return { ok: false, status: 401, error: "Phiên đăng nhập quản trị đã hết hạn, vui lòng nhập lại mã PIN." };
  }

  if (!cleanPin) {
    return { ok: false, status: 401, error: "Cần xác thực mã PIN quản trị." };
  }

  const envPin = String(process.env.ADMIN_PIN || "").trim();
  if (envPin) {
    if (timingSafeEqualStr(cleanPin, envPin)) {
      pinFailBuckets.delete(ip);
      return { ok: true };
    }
    const nextB = recordPinFailure(ip);
    if (nextB.blockedUntil > now) {
      return {
        ok: false,
        status: 429,
        error: "Tài khoản chủ tạm khóa 10 phút do nhập sai PIN quá nhiều lần!"
      };
    }
    return { ok: false, status: 401, error: "Mã PIN quản trị không chính xác." };
  }

  // Fall back to Supabase Postgres bCrypt verification RPC when ADMIN_PIN env is not set
  const sb = getSupabaseConfig();
  try {
    const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_verify_pin`, {
      method: "POST",
      headers: sbHeaders(sb.key),
      body: JSON.stringify({ p_pin: cleanPin })
    });

    if (!rpcRes.ok) {
      const errText = await rpcRes.text().catch(() => "");
      let msg = "Mã PIN quản trị không chính xác.";
      try {
        const obj = JSON.parse(errText);
        if (obj && obj.message) msg = obj.message;
      } catch {}
      if (/khóa|lock|10 phút|sai nhiều/i.test(msg)) {
        return { ok: false, status: 429, error: msg };
      }
      recordPinFailure(ip);
      return { ok: false, status: 401, error: msg };
    }

    const ok = await rpcRes.json();
    if (ok === true) {
      pinFailBuckets.delete(ip);
      return { ok: true };
    }
    recordPinFailure(ip);
    return { ok: false, status: 401, error: "Mã PIN quản trị không chính xác." };
  } catch (err) {
    return { ok: false, status: 500, error: "Không thể xác thực mã PIN: " + (err?.message || "Server error") };
  }
}

function cloneDefaultMatrix() {
  return {
    p1: { ...DEFAULT_PRICING.matrix.p1 },
    p2: { ...DEFAULT_PRICING.matrix.p2 },
    p3: { ...DEFAULT_PRICING.matrix.p3 },
    p4: { ...DEFAULT_PRICING.matrix.p4 }
  };
}

export function normalizePricingServer(rawPricing) {
  const matrix = cloneDefaultMatrix();
  const out = {
    matrix,
    standardMeatGrams: DEFAULT_PRICING.standardMeatGrams,
    upgradeMeatGrams: DEFAULT_PRICING.upgradeMeatGrams,
    extraMeatPerServing: DEFAULT_PRICING.extraMeatPerServing,
    solo2: matrix.p1.m2,
    solo34: matrix.p1.m3,
    group2: matrix.p2.m2,
    group34: matrix.p2.m3
  };
  if (!rawPricing || typeof rawPricing !== "object") return out;

  const parsePriceNum = (val) => {
    const n = parseInt(val, 10);
    return (Number.isFinite(n) && n >= 10000 && n <= 5000000) ? n : null;
  };

  if (rawPricing.matrix && typeof rawPricing.matrix === "object") {
    const srcM = rawPricing.matrix;
    for (const pk of ["p1", "p2", "p3", "p4"]) {
      const rowSrc = srcM[pk] || (pk === "p4" ? srcM.p3 : (pk === "p3" ? srcM.p4 : null));
      if (!rowSrc || typeof rowSrc !== "object") continue;
      for (const mk of ["m2", "m3", "m4"]) {
        const v = parsePriceNum(rowSrc[mk]);
        if (v !== null) out.matrix[pk][mk] = v;
      }
    }
  } else {
    const ls2 = parsePriceNum(rawPricing.solo2);
    const ls34 = parsePriceNum(rawPricing.solo34);
    const lg2 = parsePriceNum(rawPricing.group2);
    const lg34 = parsePriceNum(rawPricing.group34);
    const isLegacyUntouched =
      (ls2 === 69000 && ls34 === 62000 && lg2 === 59000 && lg34 === 53000) ||
      (ls2 === 69000 && ls34 === 62000 && lg2 === 60000 && lg34 === 54000);
    if (!isLegacyUntouched && (ls2 || ls34 || lg2 || lg34)) {
      if (ls2) out.matrix.p1.m2 = ls2;
      if (ls34) { out.matrix.p1.m3 = ls34; out.matrix.p1.m4 = ls34; }
      if (lg2) { out.matrix.p2.m2 = lg2; out.matrix.p3.m2 = lg2; out.matrix.p4.m2 = lg2; }
      if (lg34) {
        out.matrix.p2.m3 = lg34; out.matrix.p2.m4 = lg34;
        out.matrix.p3.m3 = lg34; out.matrix.p3.m4 = lg34;
        out.matrix.p4.m3 = lg34; out.matrix.p4.m4 = lg34;
      }
    }
  }

  const stdG = parseInt(rawPricing.standardMeatGrams, 10);
  if (Number.isFinite(stdG) && stdG >= 50 && stdG <= 1000) out.standardMeatGrams = stdG;
  const upgG = parseInt(rawPricing.upgradeMeatGrams, 10);
  if (Number.isFinite(upgG) && upgG >= out.standardMeatGrams && upgG <= 1500) out.upgradeMeatGrams = upgG;
  const extS = parseInt(rawPricing.extraMeatPerServing, 10);
  if (Number.isFinite(extS) && extS >= 0 && extS <= 500000) out.extraMeatPerServing = extS;

  out.solo2 = out.matrix.p1.m2;
  out.solo34 = out.matrix.p1.m3;
  out.group2 = out.matrix.p2.m2;
  out.group34 = out.matrix.p2.m3;
  return out;
}

export function normalizeDeliveryScheduleServer(rawSched) {
  const out = { ...DEFAULT_DELIVERY_SCHEDULE, blockedDates: [] };
  if (!rawSched || typeof rawSched !== "object") return out;
  if (Array.isArray(rawSched.blockedDates)) {
    const seen = new Set();
    for (const d of rawSched.blockedDates) {
      const s = String(d || "").trim();
      if (isValidISODate(s) && !seen.has(s)) {
        seen.add(s);
        out.blockedDates.push(s);
      }
    }
    out.blockedDates.sort();
  }
  if (typeof rawSched.minDeliveryDate === "string") {
    const m = rawSched.minDeliveryDate.trim();
    if (isValidISODate(m)) out.minDeliveryDate = m;
  }
  if (typeof rawSched.holidayNotice === "string") {
    out.holidayNotice = rawSched.holidayNotice.trim().slice(0, 240);
  }
  if (typeof rawSched.cutoffEnabled === "boolean") {
    out.cutoffEnabled = rawSched.cutoffEnabled;
  }
  const ch = parseInt(rawSched.cutoffHour, 10);
  if (Number.isFinite(ch) && ch >= 18 && ch <= 23) {
    out.cutoffHour = ch;
  }
  return out;
}

export function normalizeShippingConfigServer(rawShip) {
  const out = {
    ...DEFAULT_SHIPPING_CONFIG,
    zone1Districts: [...DEFAULT_SHIPPING_CONFIG.zone1Districts],
    zone2Districts: [...DEFAULT_SHIPPING_CONFIG.zone2Districts]
  };
  if (!rawShip || typeof rawShip !== "object") return out;

  const parseFee = (v) => {
    const n = parseInt(v, 10);
    return (Number.isFinite(n) && n >= 0 && n <= 10000000) ? n : null;
  };

  const z1Fee = parseFee(rawShip.zone1TripFee !== undefined ? rawShip.zone1TripFee : rawShip.nearTripFee);
  if (z1Fee !== null) out.zone1TripFee = z1Fee;
  const z2Fee = parseFee(rawShip.zone2TripFee !== undefined ? rawShip.zone2TripFee : rawShip.farTripFeeUnder);
  if (z2Fee !== null) out.zone2TripFee = z2Fee;
  const z1Anchor = parseFee(rawShip.zone1AnchorFee !== undefined ? rawShip.zone1AnchorFee : rawShip.nearAnchorFee);
  if (z1Anchor !== null) out.zone1AnchorFee = z1Anchor;
  const z2Anchor = parseFee(rawShip.zone2AnchorFee !== undefined ? rawShip.zone2AnchorFee : rawShip.farAnchorFee);
  if (z2Anchor !== null) out.zone2AnchorFee = z2Anchor;
  const maxDisc = parseFee(rawShip.firstOrderMaxDiscount);
  if (maxDisc !== null) out.firstOrderMaxDiscount = maxDisc;

  if (typeof rawShip.firstOrderPromoEnabled === "boolean") {
    out.firstOrderPromoEnabled = rawShip.firstOrderPromoEnabled;
  }
  if (Array.isArray(rawShip.zone1Districts)) {
    const z1 = rawShip.zone1Districts.map((s) => String(s || "").trim()).filter(Boolean);
    if (z1.length) out.zone1Districts = z1;
  }
  if (Array.isArray(rawShip.zone2Districts)) {
    const z2 = rawShip.zone2Districts.map((s) => String(s || "").trim()).filter(Boolean);
    if (z2.length) out.zone2Districts = z2;
  }
  return out;
}

export function normalizeAnalyticsConfigServer(rawAna) {
  const rawId = rawAna && typeof rawAna.clarityId === "string" ? rawAna.clarityId.trim() : "";
  const clarityId = /^[A-Za-z0-9_-]{4,40}$/.test(rawId) ? rawId : "";
  return { clarityId };
}

export function normalizeSiteConfigServer(raw) {
  const cfg = (raw && typeof raw === "object") ? { ...raw } : {};
  cfg.pricing = normalizePricingServer(cfg.pricing);
  cfg.shipping = normalizeShippingConfigServer(cfg.shipping);
  cfg.analytics = normalizeAnalyticsConfigServer(cfg.analytics);
  cfg.deliverySchedule = normalizeDeliveryScheduleServer(
    cfg.deliverySchedule || {
      blockedDates: cfg.blockedDates,
      minDeliveryDate: cfg.minDeliveryDate,
      holidayNotice: cfg.holidayNotice,
      cutoffEnabled: cfg.cutoffEnabled,
      cutoffHour: cfg.cutoffHour
    }
  );
  return cfg;
}

function foldVietnameseDistrictKey(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/^(quan|huyen|thi xa|q\.|h\.|district)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveDistrictZoneServer(rawDistrict, shippingCfg) {
  const sCfg = normalizeShippingConfigServer(shippingCfg);
  const key = foldVietnameseDistrictKey(rawDistrict);
  if (!key) return { district: "", zone: 0 };

  for (const d of sCfg.zone1Districts) {
    if (foldVietnameseDistrictKey(d) === key) {
      return { district: d, zone: 1 };
    }
  }
  for (const d of sCfg.zone2Districts) {
    if (foldVietnameseDistrictKey(d) === key) {
      return { district: d, zone: 2 };
    }
  }
  return { district: "", zone: 0 };
}

export function normalizeVNPhoneServer(rawPhone) {
  let clean = String(rawPhone || "").replace(/\D/g, "");
  if (clean.startsWith("84") && clean.length >= 11) {
    clean = "0" + clean.slice(2);
  }
  return clean;
}

export function isValidVNPhoneServer(rawPhone) {
  const clean = normalizeVNPhoneServer(rawPhone);
  return /^0[35789]\d{8}$/.test(clean);
}

const CONFIRMED_PAID_STATUSES = new Set([
  "confirmed",
  "preparing",
  "prepping",
  "done",
  "completed",
  "paid"
]);

export async function countCustomerPaidOrdersServer(sb, rawPhone) {
  const cleanPhone = normalizeVNPhoneServer(rawPhone);
  if (!cleanPhone || cleanPhone.length < 9 || cleanPhone.length > 12) {
    return { count: 0, isFirstOrder: true, valid: false, cleanPhone };
  }

  try {
    const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/check_customer_paid_order_count`, {
      method: "POST",
      headers: sbHeaders(sb.serviceKey || sb.key),
      body: JSON.stringify({ p_phone: cleanPhone })
    });
    if (rpcRes.ok) {
      const data = await rpcRes.json().catch(() => null);
      if (data && typeof data === "object") {
        const count = Number(data.count) || 0;
        return {
          count,
          isFirstOrder: typeof data.is_first_order === "boolean" ? data.is_first_order : count === 0,
          valid: data.valid !== false,
          cleanPhone
        };
      }
    }

    if (sb && sb.hasServiceKey) {
      const res = await fetch(
        `${sb.url}/rest/v1/orders?select=id,phone,status&status=in.(confirmed,preparing,prepping,done,completed,paid)&limit=5000`,
        { headers: sbHeaders(sb.serviceKey) }
      );
      if (res.ok) {
        const rows = await res.json().catch(() => []);
        let cnt = 0;
        if (Array.isArray(rows)) {
          for (const r of rows) {
            if (!r) continue;
            if (!CONFIRMED_PAID_STATUSES.has(String(r.status || "").toLowerCase())) continue;
            if (normalizeVNPhoneServer(r.phone) === cleanPhone) cnt++;
          }
        }
        return { count: cnt, isFirstOrder: cnt === 0, valid: true, cleanPhone };
      }
    }
  } catch (err) {
    console.warn("[countCustomerPaidOrdersServer] Non-fatal lookup failure:", err?.message || err);
  }
  return { count: 0, isFirstOrder: true, valid: true, cleanPhone };
}

export function calcShippingMetricsServer(subtotal, meals, rawDistrict, isFirstOrderOrCfg = false, maybeCfg = null) {
  const isFirstOrder = typeof isFirstOrderOrCfg === "boolean" ? isFirstOrderOrCfg : false;
  const rawCfg = (typeof isFirstOrderOrCfg === "object" && isFirstOrderOrCfg !== null) ? isFirstOrderOrCfg : maybeCfg;
  const sCfg = normalizeShippingConfigServer(rawCfg);
  const sub = Math.max(0, Math.round(Number(subtotal) || 0));
  const m = parseInt(meals, 10);
  const trips = m === 4 ? 2 : 1;
  const resolved = resolveDistrictZoneServer(rawDistrict, sCfg);
  if (!resolved.zone) {
    return {
      valid: false,
      district: "",
      zone: 0,
      trips,
      tripFee: 0,
      rawShipFee: 0,
      firstOrderDiscount: 0,
      finalShipFee: 0,
      shipFee: 0,
      anchorPerTrip: 0,
      anchorTotal: 0,
      totalSubsidy: 0,
      subsidy: 0,
      isFirstOrder,
      grandTotal: sub
    };
  }
  const zone = resolved.zone;
  const tripFee = zone === 1 ? sCfg.zone1TripFee : sCfg.zone2TripFee;
  const rawShipFee = tripFee * trips;
  const anchorPerTrip = zone === 1 ? sCfg.zone1AnchorFee : sCfg.zone2AnchorFee;
  const anchorTotal = anchorPerTrip * trips;
  const firstOrderDiscount = (sCfg.firstOrderPromoEnabled && isFirstOrder)
    ? Math.min(tripFee, sCfg.firstOrderMaxDiscount)
    : 0;
  const finalShipFee = Math.max(0, rawShipFee - firstOrderDiscount);
  const totalSubsidy = Math.max(0, anchorTotal - finalShipFee);

  return {
    valid: true,
    district: resolved.district,
    zone,
    trips,
    tripFee,
    rawShipFee,
    firstOrderDiscount,
    finalShipFee,
    shipFee: finalShipFee,
    anchorPerTrip,
    anchorTotal,
    totalSubsidy,
    subsidy: totalSubsidy,
    isFirstOrder,
    grandTotal: sub + finalShipFee
  };
}

export function escapeTelegramHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function formatTrafficSourceLabel(src) {
  const s = String(src || "").trim().toLowerCase();
  if (s === "tiktok") return "TikTok";
  if (s === "instagram") return "Instagram";
  if (s === "threads") return "Threads";
  if (s === "facebook") return "Facebook";
  if (s === "zalo") return "Zalo";
  if (s === "google") return "Google";
  return "Direct";
}

function parsePeopleCountFromRow(rawPeople) {
  if (typeof rawPeople === "number" && Number.isFinite(rawPeople)) return Math.max(1, Math.min(4, rawPeople));
  const m = String(rawPeople || "").match(/(\d+)/);
  const n = m ? parseInt(m[1], 10) : 1;
  return (Number.isFinite(n) && n >= 1 && n <= 4) ? n : 1;
}

function parseJsonArrayLike(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    const s = val.trim();
    if (s.startsWith("[")) {
      try {
        const p = JSON.parse(s);
        if (Array.isArray(p)) return p;
      } catch {}
    }
  }
  return null;
}

function flattenDishesFromOrderRow(ord) {
  const dishes = [];
  const rawProducts = parseJsonArrayLike(ord?.products) || parseJsonArrayLike(ord?.schedule) || [];
  let batch1Date = String(ord?.date || "").trim();
  let batch1Time = String(ord?.time || "").trim();
  let batch2Date = "";
  let batch2Time = "";

  for (let i = 0; i < rawProducts.length; i++) {
    const item = rawProducts[i];
    if (typeof item === "string" && item.trim()) {
      dishes.push(item.trim());
    } else if (item && typeof item === "object") {
      if (i === 0) {
        if (item.day && !batch1Date) batch1Date = String(item.day).trim();
        if (item.time && !batch1Time) batch1Time = String(item.time).trim();
      } else if (i === 1) {
        if (item.day) batch2Date = String(item.day).trim();
        if (item.time) batch2Time = String(item.time).trim();
      }
      if (Array.isArray(item.dishes)) {
        for (const d of item.dishes) {
          const s = typeof d === "string" ? d.trim() : (d && d.name ? String(d.name).trim() : "");
          if (s) dishes.push(s);
        }
      } else if (item.name || item.dish) {
        dishes.push(String(item.name || item.dish).trim());
      }
    }
  }
  return { dishes, batch1Date, batch1Time, batch2Date, batch2Time };
}

export function extractOrderMetaFromRow(ord) {
  if (!ord || typeof ord !== "object") {
    return {
      orderId: "",
      customerName: "",
      phone: "",
      address: "",
      district: "",
      shipZone: 0,
      shipFee: 0,
      trafficSource: "direct",
      people: 1,
      meals: 3,
      servings: 3,
      trips: 1,
      extraMeatMeals: 0,
      extraMeatServings: 0,
      extraMeatTotal: 0,
      firstOrderDiscount: 0,
      isFirstOrder: false,
      customerOrderNumber: 1,
      totalAmount: 0,
      subtotal: 0,
      rawShipFee: 0,
      deliveryDate: "",
      deliveryTime: "",
      batch2Date: "",
      batch2Time: "",
      dishes: [],
      dishesSummary: ""
    };
  }
  const noteStr = String(ord.note || "");
  let customerName = "";
  const nmMatch = noteStr.match(/Khách:\s*([^·|\n\[]+)/i);
  if (nmMatch && nmMatch[1]) {
    customerName = nmMatch[1].trim();
  }
  let kitchenNote = "";
  if (nmMatch) {
    const afterName = noteStr.slice(nmMatch.index + nmMatch[0].length).replace(/^[\s·|]+/, "").replace(/\[EN\]/gi, "").trim();
    if (afterName) kitchenNote = afterName;
  } else {
    const cleanedNote = noteStr.replace(/\[EN\]/gi, "").trim();
    if (cleanedNote) kitchenNote = cleanedNote;
  }
  const people = parsePeopleCountFromRow(ord.people);
  const { dishes, batch1Date, batch1Time, batch2Date, batch2Time } = flattenDishesFromOrderRow(ord);
  const countedDishesMeals = dishes.length >= 2 && dishes.length <= 6 ? dishes.length : 0;
  const noteMealsMatch = noteStr.match(/(\d+)\s*(?:bữa|meals?)/i);
  const meals = countedDishesMeals || (noteMealsMatch ? parseInt(noteMealsMatch[1], 10) : 3) || 3;
  const servings = people * meals;
  const trips = meals === 4 ? 2 : 1;

  const extraMeatFromDishes = dishes.filter((d) => /\[200g\s*th[ịi]t\]/i.test(d)).length;
  const extraMeatMeals = Math.max(0, parseInt(ord.extra_meat_meals, 10) || extraMeatFromDishes || 0);
  const extraMeatTotal = Math.max(0, Math.round(Number(ord.extra_meat_total) || 0));
  const shipFee = Math.max(0, Math.round(Number(ord.ship_fee) || 0));
  const firstOrderDiscount = Math.max(0, Math.round(Number(ord.first_order_discount) || 0));
  const totalAmount = Math.max(0, Math.round(Number(ord.total) || 0));
  const subtotal = Math.max(0, totalAmount - extraMeatTotal - shipFee);
  const rawShipFee = shipFee + firstOrderDiscount;

  return {
    orderId: String(ord.id || "").trim(),
    customerName,
    kitchenNote,
    phone: String(ord.phone || "").trim(),
    address: String(ord.address || "").trim(),
    district: String(ord.district || "").trim(),
    shipZone: Number(ord.ship_zone || 0) || 0,
    shipFee,
    trafficSource: String(ord.traffic_source || "direct").trim().toLowerCase(),
    people,
    meals,
    servings,
    trips,
    extraMeatMeals,
    extraMeatServings: extraMeatMeals * people,
    extraMeatTotal,
    firstOrderDiscount,
    isFirstOrder: ord.is_first_order === true,
    customerOrderNumber: Math.max(1, parseInt(ord.customer_order_number, 10) || 1),
    totalAmount,
    subtotal,
    rawShipFee,
    deliveryDate: batch1Date,
    deliveryTime: batch1Time,
    batch2Date,
    batch2Time,
    dishes,
    dishesSummary: dishes.join("; ")
  };
}

export async function syncPaidOrderToGoogleSheets(orderRow) {
  const webhookUrl = String(process.env.GOOGLE_SHEETS_WEBHOOK_URL || "").trim();
  const webhookSecret = String(process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "").trim();
  if (!webhookUrl) {
    return { skipped: true, configured: false, reason: "no_webhook_url" };
  }
  if (!orderRow || !orderRow.id) {
    return { skipped: true, configured: true, reason: "missing_order" };
  }
  if (orderRow.sheets_synced_at) {
    return { skipped: true, configured: true, synced: true, reason: "already_synced" };
  }

  try {
    const meta = extractOrderMetaFromRow(orderRow);
    const vnNowIso = new Date(Date.now() + 7 * 3600 * 1000).toISOString().replace("Z", "+07:00");
    const payload = {
      source: "mamcom_web_order",
      secret: webhookSecret,
      order: {
        order_id: meta.orderId || String(orderRow.id),
        paid_at: vnNowIso,
        customer_name: meta.customerName || "",
        kitchen_note: meta.kitchenNote || "",
        phone: meta.phone || "",
        district: meta.district || "",
        ship_zone: meta.shipZone || 0,
        people: meta.people,
        meals: meta.meals,
        servings: meta.servings,
        trips: meta.trips,
        extra_meat_meals: meta.extraMeatMeals,
        extra_meat_servings: meta.extraMeatServings,
        subtotal: meta.subtotal,
        extra_meat_total: meta.extraMeatTotal,
        raw_ship_fee: meta.rawShipFee,
        first_order_discount: meta.firstOrderDiscount,
        customer_ship_fee: meta.shipFee,
        total_amount: meta.totalAmount,
        is_first_order: meta.isFirstOrder,
        customer_order_number: meta.customerOrderNumber,
        traffic_source: meta.trafficSource || "direct",
        delivery_date: meta.deliveryDate || "",
        delivery_time: meta.deliveryTime || "",
        batch2_date: meta.batch2Date || "",
        batch2_time: meta.batch2Time || "",
        dishes_summary: meta.dishesSummary || ""
      }
    };

    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000)
    });

    if (!res.ok) {
      return { synced: false, configured: true, status: res.status };
    }

    // Stamp sheets_synced_at idempotently inside Supabase (never throw)
    try {
      const sb = getSupabaseConfig();
      if (sb.hasServiceKey) {
        await fetch(
          `${sb.url}/rest/v1/orders?id=eq.${encodeURIComponent(orderRow.id)}`,
          {
            method: "PATCH",
            headers: sbHeaders(sb.serviceKey, { Prefer: "return=minimal" }),
            body: JSON.stringify({ sheets_synced_at: new Date().toISOString() }),
            signal: AbortSignal.timeout(2500)
          }
        );
      } else {
        await fetch(`${sb.url}/rest/v1/rpc/mark_order_sheets_synced`, {
          method: "POST",
          headers: sbHeaders(sb.key),
          body: JSON.stringify({ p_order_id: orderRow.id }),
          signal: AbortSignal.timeout(2500)
        });
      }
    } catch {}

    return { synced: true, configured: true };
  } catch (err) {
    console.warn("[syncPaidOrderToGoogleSheets] Non-fatal error:", err?.message || err);
    return { synced: false, configured: true, error: err?.message || "timeout" };
  }
}

export function buildPaidTelegramText({ orderId, transferAmount, orderRow, gatewayLabel, subNote, sheetsSyncResult }) {
  const meta = extractOrderMetaFromRow(orderRow);
  const amountNum = Number(transferAmount || (orderRow && orderRow.total) || 0) || 0;
  const amountText = amountNum > 0 ? `${amountNum.toLocaleString("vi-VN")} ₫` : "Đã đối soát khớp";
  const srcLabel = formatTrafficSourceLabel(meta.trafficSource);
  const custBadge = meta.isFirstOrder
    ? "🆕 Khách mới (Đơn đầu tiên)"
    : `🔁 Khách quen (Đơn thứ ${meta.customerOrderNumber})`;
  const meatLine = meta.extraMeatMeals > 0
    ? `🥩 <b>Nâng 200g thịt:</b> ${meta.extraMeatMeals} bữa (${meta.extraMeatServings} suất) · +${meta.extraMeatTotal.toLocaleString("vi-VN")}đ`
    : `🥩 <b>Định lượng thịt:</b> Chuẩn 150g/người`;
  const sheetsLine = (sheetsSyncResult && sheetsSyncResult.synced)
    ? "📊 <b>Google Sheets:</b> Đã ghi nhận"
    : (sheetsSyncResult && sheetsSyncResult.configured)
      ? "📊 <b>Google Sheets:</b> Chưa đồng bộ (lỗi kết nối)"
      : "📊 <b>Google Sheets:</b> Chưa cấu hình";
  const dishLinesHtml = meta.dishes.length
    ? meta.dishes.map((d) => escapeTelegramHtml(d)).join(" · ")
    : "";

  const lines = [
    `🎉 <b>KHÁCH HÀNG ĐÃ THANH TOÁN THÀNH CÔNG!</b>`,
    `━━━━━━━━━━━━━━━━━━━━━`,
    `🆔 <b>Mã đơn:</b> <code>${escapeTelegramHtml(orderId)}</code>`,
    `💰 <b>Số tiền đã nhận:</b> <b>${amountText}</b>`,
    `📦 <b>Gói:</b> ${meta.meals} bữa × ${meta.people} người · Tiền gói: ${meta.subtotal.toLocaleString("vi-VN")}đ (chuẩn 150g thịt)`,
    `🏷️ <b>Phân loại:</b> ${custBadge}`,
    meatLine,
    `📣 <b>Nguồn kênh:</b> ${escapeTelegramHtml(srcLabel)}`
  ];

  if (meta.customerName) {
    lines.push(`👤 <b>Khách hàng:</b> <code>${escapeTelegramHtml(meta.customerName)}</code>`);
  }
  if (meta.phone) {
    lines.push(`📞 <b>SĐT:</b> <code>${escapeTelegramHtml(meta.phone)}</code>`);
  }
  if (meta.address) {
    lines.push(`🏠 <b>Địa chỉ:</b> <code>${escapeTelegramHtml(meta.address)}</code>`);
  }
  if (meta.district) {
    const zLabel = meta.shipZone === 1 ? "Vùng 1 - Gần" : (meta.shipZone === 2 ? "Vùng 2 - Xa" : "");
    const shipStr = meta.shipFee === 0 ? "0đ (Quà đơn đầu)" : `${meta.shipFee.toLocaleString("vi-VN")}đ`;
    lines.push(`📍 <b>Khu vực:</b> ${escapeTelegramHtml(meta.district)}${zLabel ? ` (${zLabel})` : ""} · Ship: ${shipStr}`);
  }
  if (dishLinesHtml) {
    lines.push(`🍽️ <b>Món:</b> ${dishLinesHtml}`);
  }
  lines.push(sheetsLine);
  if (gatewayLabel) {
    lines.push(`🏦 <b>Kênh nhận:</b> ${gatewayLabel}`);
  }
  if (subNote) {
    lines.push(subNote);
  }
  return lines.join("\n");
}

export async function fetchActiveSiteConfigServer() {
  const sb = getSupabaseConfig();
  try {
    const res = await fetch(
      `${sb.url}/rest/v1/state?select=value&key=eq.site_config&limit=1`,
      { headers: sbHeaders(sb.key) }
    );
    if (!res.ok) return normalizeSiteConfigServer(null);
    const rows = await res.json();
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row || !row.value) return normalizeSiteConfigServer(null);
    const parsed = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
    return normalizeSiteConfigServer(parsed);
  } catch {
    return normalizeSiteConfigServer(null);
  }
}

export function calcPackageMetrics(people, meals, pricing) {
  const p = parseInt(people, 10);
  const m = parseInt(meals, 10);
  if (![1, 2, 3, 4].includes(p) || ![2, 3, 4].includes(m)) {
    return null;
  }
  const pr = normalizePricingServer(pricing);
  const row = pr.matrix[`p${p}`] || pr.matrix.p2;
  const baseUnitPrice = row.m2;
  const unitPrice = row[`m${m}`] || row.m2;
  const servings = p * m;
  const subtotal = unitPrice * servings;
  const savings = m === 2 ? 0 : Math.max(0, (baseUnitPrice - unitPrice) * servings);
  const discountPct = (m === 2 || baseUnitPrice <= unitPrice)
    ? 0
    : Math.round(((baseUnitPrice - unitPrice) / baseUnitPrice) * 100);
  return {
    people: p,
    meals: m,
    servings,
    unitPrice,
    baseUnitPrice,
    subtotal,
    totalPrice: subtotal,
    savings,
    discountPct,
    standardMeatGrams: pr.standardMeatGrams,
    upgradeMeatGrams: pr.upgradeMeatGrams,
    extraMeatPerServing: pr.extraMeatPerServing
  };
}

export function isValidISODate(isoStr) {
  if (typeof isoStr !== "string") return false;
  const m = isoStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === (mo - 1) && dt.getUTCDate() === d;
}

export function addDaysISO(isoStr, days) {
  if (!isValidISODate(isoStr)) return "";
  const [y, m, d] = isoStr.split("-").map((x) => parseInt(x, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + (parseInt(days, 10) || 0)));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function getVietnamNowParts(nowMs = Date.now()) {
  const vnMs = Number(nowMs) + 7 * 3600 * 1000;
  const dt = new Date(vnMs);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return {
    ymd: `${y}-${m}-${d}`,
    hour: dt.getUTCHours(),
    minute: dt.getUTCMinutes()
  };
}

export function parseSlotStartMinutesServer(slotLabel) {
  const m = String(slotLabel || "").match(/(\d{1,2})[:h](\d{2})/);
  if (!m) return -1;
  return (parseInt(m[1], 10) * 60) + parseInt(m[2], 10);
}

/**
 * Luật giờ giao 24/7 theo giờ Việt Nam (UTC+7):
 * - 06:00 – 21:59 ngày D: sớm nhất D+1, mở đủ 6 khung (từ 10:30)
 * - 22:00 – 23:59 ngày D: sớm nhất D+1, nhưng D+1 chỉ mở khung >= 17:30 (D+2+ mở đủ 6 khung)
 * - 00:00 – 05:59 ngày D: sớm nhất chiều hôm nay D, chỉ mở khung >= 17:30 (D+1+ mở đủ 6 khung)
 */
export function getDeliveryWindowRuleServer(nowMs = Date.now()) {
  const vn = getVietnamNowParts(nowMs);
  const isTodayAfternoonWindow = vn.hour < 6;
  const isLateEveningWindow = vn.hour >= 22;
  const baseEarliestISO = isTodayAfternoonWindow ? vn.ymd : addDaysISO(vn.ymd, 1);
  return {
    vn,
    baseEarliestISO,
    isTodayAfternoonWindow,
    isLateEveningWindow,
    eveningOnlyOnBaseDate: isTodayAfternoonWindow || isLateEveningWindow,
    eveningCutoffMinutes: 17 * 60 + 30
  };
}

export function getEarliestAvailableDateServer(scheduleCfg, nowMs = Date.now()) {
  const sched = normalizeDeliveryScheduleServer(scheduleCfg);
  const rule = getDeliveryWindowRuleServer(nowMs);
  let candidate = rule.baseEarliestISO;
  if (sched.minDeliveryDate && sched.minDeliveryDate > candidate) {
    candidate = sched.minDeliveryDate;
  }
  const blocked = new Set(sched.blockedDates);
  for (let i = 0; i < 90; i++) {
    if (!blocked.has(candidate)) return candidate;
    candidate = addDaysISO(candidate, 1);
  }
  return candidate;
}

export function isEveningOnlyDateServer(isoDate, nowMs = Date.now()) {
  if (!isValidISODate(isoDate)) return false;
  const rule = getDeliveryWindowRuleServer(nowMs);
  return Boolean(rule.eveningOnlyOnBaseDate && isoDate === rule.baseEarliestISO);
}

export function isTimeSlotAllowedForDateServer(slotLabel, isoDate, nowMs = Date.now()) {
  if (!isEveningOnlyDateServer(isoDate, nowMs)) return true;
  const startMin = parseSlotStartMinutesServer(slotLabel);
  if (startMin < 0) return false;
  return startMin >= (17 * 60 + 30);
}

export function isDateBlockedServer(isoDate, scheduleCfg, nowMs = Date.now()) {
  if (!isValidISODate(isoDate)) return true;
  const sched = normalizeDeliveryScheduleServer(scheduleCfg);
  const earliest = getEarliestAvailableDateServer(sched, nowMs);
  if (isoDate < earliest) return true;
  if (sched.blockedDates.includes(isoDate)) return true;
  return false;
}

export function isBotUserAgent(ua) {
  return /bot|crawl|spider|headless|lighthouse|pingdom|preview|slurp|mediapartners|adsbot/i.test(String(ua || ""));
}
