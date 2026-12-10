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

export async function verifyAdminPinServer(pin, req) {
  const cleanPin = String(pin || "").trim();
  if (!cleanPin) {
    return { ok: false, status: 401, error: "Cần xác thực mã PIN quản trị." };
  }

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

export function normalizeSiteConfigServer(raw) {
  const cfg = (raw && typeof raw === "object") ? { ...raw } : {};
  cfg.pricing = normalizePricingServer(cfg.pricing);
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
