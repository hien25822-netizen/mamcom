// Shared server-side helpers for Mâm Cơm Vercel Serverless Functions
import crypto from "crypto";

export const DEFAULT_SUPABASE_URL = "https://sdlpldhldyyytkbpujdk.supabase.co";
export const DEFAULT_SUPABASE_KEY = "sb_publishable_9-Z47h5jf1Dtj2ZJ-RslwA_RjL1rz9_";

export const DEFAULT_PRICING = {
  solo2: 69000,
  solo34: 62000,
  group2: 59000,
  group34: 53000
};

export const DEFAULT_DELIVERY_SCHEDULE = {
  blockedDates: [],
  minDeliveryDate: "",
  holidayNotice: "",
  cutoffEnabled: true,
  cutoffHour: 22
};

export const DEFAULT_SHIPPING_CONFIG = {
  freeNearThreshold: 300000,
  freeAllThreshold: 600000,
  nearTripFee: 20000,
  farTripFeeUnder: 30000,
  farTripFeeOver: 25000,
  nearAnchorFee: 30000,
  farAnchorFee: 55000,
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

export function normalizePricingServer(rawPricing) {
  const out = { ...DEFAULT_PRICING };
  if (!rawPricing || typeof rawPricing !== "object") return out;
  for (const k of ["solo2", "solo34", "group2", "group34"]) {
    const v = parseInt(rawPricing[k], 10);
    if (Number.isFinite(v) && v >= 10000 && v <= 5000000) {
      out[k] = v;
    }
  }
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
  for (const k of [
    "freeNearThreshold",
    "freeAllThreshold",
    "nearTripFee",
    "farTripFeeUnder",
    "farTripFeeOver",
    "nearAnchorFee",
    "farAnchorFee"
  ]) {
    const v = parseInt(rawShip[k], 10);
    if (Number.isFinite(v) && v >= 0 && v <= 10000000) {
      out[k] = v;
    }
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

export function calcShippingMetricsServer(subtotal, meals, rawDistrict, shippingCfg) {
  const sCfg = normalizeShippingConfigServer(shippingCfg);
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
      shipFee: 0,
      anchorTotal: 0,
      subsidy: 0,
      grandTotal: sub
    };
  }
  const zone = resolved.zone;
  const anchorPerTrip = zone === 1 ? sCfg.nearAnchorFee : sCfg.farAnchorFee;
  const anchorTotal = anchorPerTrip * trips;
  let shipFee = 0;

  if (sub >= sCfg.freeAllThreshold) {
    shipFee = 0;
  } else if (zone === 1) {
    if (sub >= sCfg.freeNearThreshold) {
      shipFee = trips === 1 ? 0 : sCfg.nearTripFee;
    } else {
      shipFee = sCfg.nearTripFee * trips;
    }
  } else {
    const perTrip = sub >= sCfg.freeNearThreshold ? sCfg.farTripFeeOver : sCfg.farTripFeeUnder;
    shipFee = perTrip * trips;
  }

  const subsidy = Math.max(0, anchorTotal - shipFee);
  return {
    valid: true,
    district: resolved.district,
    zone,
    trips,
    shipFee,
    anchorTotal,
    subsidy,
    grandTotal: sub + shipFee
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

export function extractOrderMetaFromRow(ord) {
  if (!ord || typeof ord !== "object") {
    return { customerName: "", phone: "", address: "", district: "", shipZone: 0, shipFee: 0, trafficSource: "direct" };
  }
  const noteStr = String(ord.note || "");
  let customerName = "";
  const nmMatch = noteStr.match(/Khách:\s*([^·|\n\[]+)/i);
  if (nmMatch && nmMatch[1]) {
    customerName = nmMatch[1].trim();
  }
  return {
    customerName,
    phone: String(ord.phone || "").trim(),
    address: String(ord.address || "").trim(),
    district: String(ord.district || "").trim(),
    shipZone: Number(ord.ship_zone || 0) || 0,
    shipFee: Number(ord.ship_fee || 0) || 0,
    trafficSource: String(ord.traffic_source || "direct").trim().toLowerCase()
  };
}

export function buildPaidTelegramText({ orderId, transferAmount, orderRow, gatewayLabel, subNote }) {
  const meta = extractOrderMetaFromRow(orderRow);
  const amountNum = Number(transferAmount || (orderRow && orderRow.total) || 0) || 0;
  const amountText = amountNum > 0 ? `${amountNum.toLocaleString("vi-VN")} ₫` : "Đã đối soát khớp";
  const srcLabel = formatTrafficSourceLabel(meta.trafficSource);

  const lines = [
    `🎉 <b>KHÁCH HÀNG ĐÃ THANH TOÁN THÀNH CÔNG!</b>`,
    `━━━━━━━━━━━━━━━━━━━━━`,
    `🆔 <b>Mã đơn:</b> <code>${escapeTelegramHtml(orderId)}</code>`,
    `💰 <b>Tổng thanh toán:</b> <b>${amountText}</b>`,
    `📣 <b>Nguồn khách:</b> ${escapeTelegramHtml(srcLabel)}`
  ];

  if (meta.customerName) {
    lines.push(`👤 <b>Khách hàng:</b> <code>${escapeTelegramHtml(meta.customerName)}</code>`);
  }
  if (meta.phone) {
    lines.push(`📞 <b>Điện thoại:</b> <code>${escapeTelegramHtml(meta.phone)}</code>`);
  }
  if (meta.address) {
    lines.push(`🏠 <b>Địa chỉ:</b> <code>${escapeTelegramHtml(meta.address)}</code>`);
  }
  if (meta.district) {
    const zLabel = meta.shipZone === 1 ? "Vùng 1 - Gần" : (meta.shipZone === 2 ? "Vùng 2 - Xa" : "");
    const shipStr = meta.shipFee === 0 ? "0đ (Freeship)" : `${meta.shipFee.toLocaleString("vi-VN")}đ`;
    lines.push(`📍 <b>Quận/Huyện:</b> ${escapeTelegramHtml(meta.district)}${zLabel ? ` (${zLabel})` : ""} · Ship: ${shipStr}`);
  }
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
  if (p === 1) {
    const baseUnitPrice = pr.solo2;
    const unitPrice = m === 2 ? pr.solo2 : pr.solo34;
    const servings = m;
    const totalPrice = unitPrice * servings;
    const savings = m === 2 ? 0 : Math.max(0, (baseUnitPrice - unitPrice) * servings);
    const discountPct = (m === 2 || baseUnitPrice <= unitPrice)
      ? 0
      : Math.round(((baseUnitPrice - unitPrice) / baseUnitPrice) * 100);
    return { people: p, meals: m, servings, unitPrice, baseUnitPrice, totalPrice, savings, discountPct };
  }
  const baseUnitPrice = pr.group2;
  const unitPrice = m === 2 ? pr.group2 : pr.group34;
  const servings = p * m;
  const totalPrice = unitPrice * servings;
  const savings = m === 2 ? 0 : Math.max(0, (baseUnitPrice - unitPrice) * servings);
  const discountPct = (m === 2 || baseUnitPrice <= unitPrice)
    ? 0
    : Math.round(((baseUnitPrice - unitPrice) / baseUnitPrice) * 100);
  return { people: p, meals: m, servings, unitPrice, baseUnitPrice, totalPrice, savings, discountPct };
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

export function getEarliestAvailableDateServer(scheduleCfg, nowMs = Date.now()) {
  const sched = normalizeDeliveryScheduleServer(scheduleCfg);
  const vn = getVietnamNowParts(nowMs);
  const offsetDays = (sched.cutoffEnabled && vn.hour >= sched.cutoffHour) ? 2 : 1;
  let candidate = addDaysISO(vn.ymd, offsetDays);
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
