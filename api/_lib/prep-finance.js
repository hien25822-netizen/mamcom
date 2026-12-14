// Vercel Serverless Function: PIN-authenticated Prep BOM, Market Checklist & Actual Ship Cost
import crypto from "node:crypto";
import {
  getSupabaseConfig,
  sbHeaders,
  parseJsonBody,
  extractAdminPin,
  verifyAdminPinServer
} from "../_shared.js";

function sanitizeNumber(v, min = 0, max = 50000000, fallback = 0) {
  const n = Number(String(v ?? "").replace(",", "."));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
}

function normalizeIngredientRow(r, idx = 0) {
  return {
    id: String(r?.id || `ing-${idx}`).trim().slice(0, 80),
    name: String(r?.name || "").trim().slice(0, 120),
    category: String(r?.category || "Rau củ").trim().slice(0, 60),
    unit: String(r?.unit || "g").trim().slice(0, 20) || "g",
    finishedQty: sanitizeNumber(r?.finishedQty, 0, 50000, 0),
    yieldPct: sanitizeNumber(r?.yieldPct, 1, 100, 100),
    marketPrice: sanitizeNumber(r?.marketPrice, 0, 20000000, 0),
    prep: String(r?.prep || "").trim().slice(0, 160)
  };
}

function normalizeBomPayload(raw) {
  const src = (raw && typeof raw === "object") ? raw : {};
  const fc = (src.fixedCosts && typeof src.fixedCosts === "object") ? src.fixedCosts : {};
  const asc = (src.assumedShipCosts && typeof src.assumedShipCosts === "object") ? src.assumedShipCosts : {};
  const checkedIn = (src.checkedMarket && typeof src.checkedMarket === "object" && !Array.isArray(src.checkedMarket)) ? src.checkedMarket : {};

  let dishes;
  if (Array.isArray(src.dishes)) {
    dishes = src.dishes.slice(0, 40).map((d, dIdx) => ({
      key: String(d?.key || `dish-${dIdx}`).trim().slice(0, 120),
      code: String(d?.code || `MC0${dIdx + 1}`).trim().slice(0, 24),
      name: String(d?.name || "Món ăn").trim().slice(0, 160),
      ingredients: Array.isArray(d?.ingredients)
        ? d.ingredients.slice(0, 60).map((ing, ii) => normalizeIngredientRow(ing, ii)).filter((r) => r.name)
        : []
    })).filter((d) => d.key && d.name);
  } else {
    const dishesIn = (src.dishes && typeof src.dishes === "object") ? src.dishes : {};
    dishes = {};
    for (const [dishKey, rows] of Object.entries(dishesIn)) {
      const cleanKey = String(dishKey || "").trim().slice(0, 120);
      if (!cleanKey || !Array.isArray(rows)) continue;
      dishes[cleanKey] = rows.slice(0, 60).map((r, ii) => normalizeIngredientRow(r, ii)).filter((r) => r.name);
    }
  }

  const checkedMarket = {};
  for (const [k, v] of Object.entries(checkedIn)) {
    if (v === true) checkedMarket[String(k).slice(0, 140)] = true;
  }

  let googleSheetsUrl = "";
  if (typeof src.googleSheetsUrl === "string") {
    const u = src.googleSheetsUrl.trim().slice(0, 500);
    if (/^https:\/\/docs\.google\.com\/spreadsheets\//i.test(u) || /^https:\/\/script\.google\.com\//i.test(u)) {
      googleSheetsUrl = u;
    }
  }

  let appsScriptUrl = "";
  if (typeof src.appsScriptUrl === "string") {
    const su = src.appsScriptUrl.trim().slice(0, 500);
    if (/^https:\/\/script\.google\.com\/macros\//i.test(su)) {
      appsScriptUrl = su;
    }
  }

  const sheetsSnapshot = (src.sheetsSnapshot && typeof src.sheetsSnapshot === "object" && !Array.isArray(src.sheetsSnapshot))
    ? {
        updatedAt: String(src.sheetsSnapshot.updatedAt || "").slice(0, 40),
        recipes: Array.isArray(src.sheetsSnapshot.recipes) ? src.sheetsSnapshot.recipes.slice(0, 40) : [],
        catalog: (src.sheetsSnapshot.catalog && typeof src.sheetsSnapshot.catalog === "object") ? src.sheetsSnapshot.catalog : {},
        dailyTracking: (src.sheetsSnapshot.dailyTracking && typeof src.sheetsSnapshot.dailyTracking === "object") ? src.sheetsSnapshot.dailyTracking : {},
        dataCoverage: (src.sheetsSnapshot.dataCoverage && typeof src.sheetsSnapshot.dataCoverage === "object") ? src.sheetsSnapshot.dataCoverage : null
      }
    : null;

  return {
    version: 2,
    dishes,
    fixedCosts: {
      packagingPerServing: Math.round(sanitizeNumber(fc.packagingPerServing, 0, 500000, 5000)),
      insulatedBagPerTrip: Math.round(sanitizeNumber(fc.insulatedBagPerTrip, 0, 500000, 5000)),
      laborPerServing: Math.round(sanitizeNumber(fc.laborPerServing, 0, 500000, 0))
    },
    assumedShipCosts: {
      zone1: Math.round(sanitizeNumber(asc.zone1, 0, 500000, 28000)),
      zone2: Math.round(sanitizeNumber(asc.zone2, 0, 500000, 55000))
    },
    googleSheetsUrl,
    appsScriptUrl,
    sheetsSnapshot,
    checkedMarket,
    updatedAt: new Date().toISOString()
  };
}

export async function handlePrepBom(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin, X-Admin-Token");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const pin = extractAdminPin(req);
  const auth = await verifyAdminPinServer(pin, req);
  if (!auth.ok) {
    return res.status(auth.status || 401).json({ ok: false, error: auth.error });
  }

  const sb = getSupabaseConfig();

  try {
    if (req.method === "GET") {
      if (sb.hasServiceKey) {
        const r = await fetch(
          `${sb.url}/rest/v1/prep_finance?select=value,updated_at&key=eq.bom_v1&limit=1`,
          { headers: sbHeaders(sb.serviceKey) }
        );
        if (r.ok) {
          const rows = await r.json().catch(() => []);
          const row = Array.isArray(rows) ? rows[0] : null;
          return res.status(200).json({ ok: true, bom: row?.value || null });
        }
      }
      if (pin) {
        const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_get_prep_finance`, {
          method: "POST",
          headers: sbHeaders(sb.key),
          body: JSON.stringify({ p_pin: pin, p_key: "bom_v1" })
        });
        if (rpcRes.ok) {
          const data = await rpcRes.json().catch(() => null);
          return res.status(200).json({ ok: true, bom: (data && Object.keys(data).length) ? data : null });
        }
      }
      return res.status(200).json({ ok: true, bom: null, fallback: true });
    }

    const body = parseJsonBody(req);
    const rawBom = (body.bom && typeof body.bom === "object")
      ? body.bom
      : ((body.bomData && typeof body.bomData === "object") ? body.bomData : body);
    const normalized = normalizeBomPayload(rawBom);

    if (sb.hasServiceKey) {
      const upRes = await fetch(`${sb.url}/rest/v1/prep_finance?on_conflict=key`, {
        method: "POST",
        headers: sbHeaders(sb.serviceKey, { Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ key: "bom_v1", value: normalized, updated_at: new Date().toISOString() })
      });
      if (!upRes.ok) {
        const errTxt = await upRes.text().catch(() => "");
        return res.status(500).json({ ok: false, error: errTxt || "Failed saving prep BOM" });
      }
      return res.status(200).json({ ok: true, bom: normalized });
    }

    if (pin) {
      const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_save_prep_finance`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_pin: pin, p_key: "bom_v1", p_value: normalized })
      });
      if (rpcRes.ok) {
        return res.status(200).json({ ok: true, bom: normalized });
      }
      const errTxt = await rpcRes.text().catch(() => "");
      return res.status(400).json({ ok: false, error: errTxt || "Không lưu được định lượng BOM" });
    }

    return res.status(401).json({ ok: false, error: "Cần xác thực mã PIN quản trị để lưu BOM lên Supabase." });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}

export async function handlePrepShipCost(req, res) {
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
    const orderId = String(body.orderId || body.id || "").trim();
    if (!orderId || !/^[A-Za-z0-9_-]{3,64}$/.test(orderId)) {
      return res.status(400).json({ ok: false, error: "Mã đơn hàng không hợp lệ." });
    }

    let shipCost = null;
    if (body.actualShipCost !== null && body.actualShipCost !== undefined && body.actualShipCost !== "") {
      const parsed = Math.round(Number(body.actualShipCost));
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5000000) {
        return res.status(400).json({ ok: false, error: "Phí ship thực tế không hợp lệ (0 – 5.000.000đ)." });
      }
      shipCost = parsed;
    }

    const sb = getSupabaseConfig();
    if (sb.hasServiceKey) {
      const patchRes = await fetch(
        `${sb.url}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`,
        {
          method: "PATCH",
          headers: sbHeaders(sb.serviceKey, { Prefer: "return=representation" }),
          body: JSON.stringify({ actual_ship_cost: shipCost })
        }
      );
      if (!patchRes.ok) {
        const errTxt = await patchRes.text().catch(() => "");
        return res.status(500).json({ ok: false, error: errTxt || "Failed saving actual_ship_cost" });
      }
      const rows = await patchRes.json().catch(() => []);
      if (!Array.isArray(rows) || !rows.length) {
        return res.status(404).json({ ok: false, error: "Không tìm thấy đơn hàng." });
      }
      return res.status(200).json({ ok: true, orderId, actualShipCost: shipCost });
    }

    if (pin) {
      const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_set_order_ship_cost`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_pin: pin, p_order_id: orderId, p_ship_cost: shipCost })
      });
      if (rpcRes.ok) {
        return res.status(200).json({ ok: true, orderId, actualShipCost: shipCost });
      }
      const errTxt = await rpcRes.text().catch(() => "");
      return res.status(400).json({ ok: false, error: errTxt || "Không cập nhật được phí ship thực tế." });
    }

    return res.status(401).json({ ok: false, error: "Cần xác thực mã PIN quản trị để lưu phí ship thực tế." });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}

export async function handlePrepOrders(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin, X-Admin-Token");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const pin = extractAdminPin(req);
  const auth = await verifyAdminPinServer(pin, req);
  if (!auth.ok) {
    return res.status(auth.status || 401).json({ ok: false, error: auth.error });
  }

  const sb = getSupabaseConfig();
  try {
    if (sb.hasServiceKey) {
      const r = await fetch(
        `${sb.url}/rest/v1/orders?select=id,status,people,phone,address,note,date,time,products,schedule,total,visitor_id,created_at,district,ship_zone,ship_fee,traffic_source,actual_ship_cost,extra_meat_total,extra_meat_meals,first_order_discount,is_first_order,customer_order_number,sheets_synced_at&order=created_at.desc&limit=250`,
        { headers: sbHeaders(sb.serviceKey) }
      );
      if (r.ok) {
        const rows = await r.json().catch(() => []);
        return res.status(200).json({ ok: true, orders: Array.isArray(rows) ? rows : [] });
      }
    }
    const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/get_kitchen_prep_orders`, {
      method: "POST",
      headers: sbHeaders(sb.key),
      body: "{}"
    });
    if (rpcRes.ok) {
      const rows = await rpcRes.json().catch(() => []);
      return res.status(200).json({ ok: true, orders: Array.isArray(rows) ? rows : [] });
    }
    return res.status(500).json({ ok: false, error: "Không tải được danh sách đơn hàng" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}

export async function handleSyncSheetsRecipes(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin, X-Admin-Token");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const pin = extractAdminPin(req);
  const auth = await verifyAdminPinServer(pin, req);
  if (!auth.ok) {
    return res.status(auth.status || 401).json({ ok: false, error: auth.error });
  }

  const sb = getSupabaseConfig();
  const body = parseJsonBody(req);
  const webhookSecret = String(process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "").trim();

  // Load current bom_v1 first so we can preserve fields & fall back to saved appsScriptUrl if env missing
  let existingBom = {};
  try {
    if (sb.hasServiceKey) {
      const r = await fetch(`${sb.url}/rest/v1/prep_finance?select=value&key=eq.bom_v1&limit=1`, { headers: sbHeaders(sb.serviceKey) });
      const rows = r.ok ? await r.json().catch(() => []) : [];
      if (Array.isArray(rows) && rows[0]?.value) existingBom = rows[0].value;
    } else if (pin) {
      const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_get_prep_finance`, {
        method: "POST", headers: sbHeaders(sb.key), body: JSON.stringify({ p_pin: pin, p_key: "bom_v1" })
      });
      const data = rpcRes.ok ? await rpcRes.json().catch(() => null) : null;
      if (data && typeof data === "object") existingBom = data;
    }
  } catch {}

  const envUrl = String(process.env.GOOGLE_SHEETS_WEBHOOK_URL || "").trim();
  const clientUrl = typeof body.scriptUrl === "string" ? body.scriptUrl.trim() : "";
  const candidateUrl = envUrl || clientUrl || String(existingBom.appsScriptUrl || "").trim();

  if (!candidateUrl || !/^https:\/\/script\.google\.com\/macros\//i.test(candidateUrl)) {
    return res.status(200).json({
      ok: false,
      configured: false,
      error: "Chưa cấu hình GOOGLE_SHEETS_WEBHOOK_URL trên Vercel. Vẫn dùng dữ liệu 6 công thức & hóa đơn thật mặc định."
    });
  }
  if (!webhookSecret) {
    return res.status(200).json({
      ok: false,
      configured: false,
      error: "Chưa cấu hình GOOGLE_SHEETS_WEBHOOK_SECRET trên Vercel."
    });
  }

  try {
    const syncUrl = new URL(candidateUrl);
    syncUrl.searchParams.set("secret", webhookSecret);
    const resp = await fetch(syncUrl.toString(), {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(9000)
    });
    if (!resp.ok) {
      return res.status(502).json({ ok: false, error: `Apps Script trả HTTP ${resp.status}` });
    }
    const remoteJson = await resp.json().catch(() => null);
    if (!remoteJson || remoteJson.ok === false) {
      return res.status(400).json({ ok: false, error: remoteJson?.error || "Sai WEBHOOK_SECRET hoặc Apps Script chưa cập nhật doGet()" });
    }

    const nextBom = normalizeBomPayload(Object.assign({}, existingBom, {
      appsScriptUrl: candidateUrl,
      sheetsSnapshot: {
        updatedAt: remoteJson.updatedAt || new Date().toISOString(),
        recipes: Array.isArray(remoteJson.recipes) ? remoteJson.recipes : [],
        catalog: (remoteJson.catalog && typeof remoteJson.catalog === "object") ? remoteJson.catalog : {},
        dailyTracking: (remoteJson.dailyTracking && typeof remoteJson.dailyTracking === "object") ? remoteJson.dailyTracking : {},
        dataCoverage: remoteJson.dataCoverage || null
      }
    }));

    if (sb.hasServiceKey) {
      await fetch(`${sb.url}/rest/v1/prep_finance?on_conflict=key`, {
        method: "POST",
        headers: sbHeaders(sb.serviceKey, { Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ key: "bom_v1", value: nextBom, updated_at: new Date().toISOString() })
      }).catch(() => {});
    } else if (pin) {
      await fetch(`${sb.url}/rest/v1/rpc/admin_save_prep_finance`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_pin: pin, p_key: "bom_v1", p_value: nextBom })
      }).catch(() => {});
    }

    return res.status(200).json({ ok: true, configured: true, snapshot: nextBom.sheetsSnapshot, bom: nextBom });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Không kết nối được Apps Script" });
  }
}

function timingSafeCompare(a, b) {
  const ha = crypto.createHash("sha256").update(String(a || "")).digest();
  const hb = crypto.createHash("sha256").update(String(b || "")).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Telegram 200-OK Webhook Relay -> Google Apps Script doPost
 * Giải quyết triệt để lỗi Google Apps Script luôn trả HTTP 302 Found khiến Telegram retry lặp tin nhắn.
 */
export async function handleTgOpsWebhook(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const expectedSecret = String(process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "").trim();
  const gotToken = String(req.headers?.["x-telegram-bot-api-secret-token"] || "").trim();
  if (!expectedSecret || !gotToken || !timingSafeCompare(gotToken, expectedSecret)) {
    return res.status(403).json({ ok: false, error: "Forbidden" });
  }

  const webhookUrl = String(process.env.GOOGLE_SHEETS_WEBHOOK_URL || "").trim();
  if (!webhookUrl || !/^https:\/\/script\.google\.com\/macros\//i.test(webhookUrl)) {
    return res.status(200).send("OK");
  }

  const body = parseJsonBody(req);
  if (!body || typeof body !== "object" || (!body.message && !body.callback_query && body.update_id === undefined)) {
    return res.status(200).send("OK");
  }

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "follow",
      signal: AbortSignal.timeout(8500)
    });
  } catch (err) {
    console.warn("tg_ops_webhook relay notice:", err?.message || err);
  }

  return res.status(200).send("OK");
}

/**
 * Authenticated Gemini Proxy cho Google Apps Script (bảo mật qua WEBHOOK_SECRET)
 * Giúp Chủ Bếp KHÔNG cần dán thêm GEMINI_API_KEY vào Script Properties mà vẫn chạy full AI.
 */
export async function handleOpsGeminiProxy(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const expectedSecret = String(process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "").trim();
  const gotSecret = String(req.headers?.["x-mamcom-webhook-secret"] || "").trim();
  if (!expectedSecret || !gotSecret || !timingSafeCompare(gotSecret, expectedSecret)) {
    return res.status(403).json({ ok: false, error: "Forbidden" });
  }

  const geminiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!geminiKey) {
    return res.status(503).json({ ok: false, error: "GEMINI_API_KEY not configured on Vercel" });
  }

  const body = parseJsonBody(req);
  const promptText = String(body?.promptText || "").trim();
  if (!promptText) {
    return res.status(400).json({ ok: false, error: "Missing promptText" });
  }

  const parts = [{ text: promptText }];
  if (body?.mediaPart && body.mediaPart.data && body.mediaPart.mimeType) {
    parts.push({ inline_data: { mime_type: String(body.mediaPart.mimeType), data: String(body.mediaPart.data) } });
  }

  const expectJson = Boolean(body?.expectJson);
  const payload = {
    contents: [{ parts }],
    generationConfig: {
      temperature: expectJson ? 0.1 : 0.2,
      maxOutputTokens: expectJson ? 1000 : 700
    }
  };
  if (expectJson) payload.generationConfig.responseMimeType = "application/json";

  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": geminiKey
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(7000)
    });
    if (!r.ok) {
      return res.status(502).json({ ok: false, error: `Gemini HTTP ${r.status}` });
    }
    const j = await r.json().catch(() => null);
    const text = j?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    if (!text) {
      return res.status(502).json({ ok: false, error: "Empty Gemini response" });
    }
    return res.status(200).json({ ok: true, text: String(text).trim() });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Gemini request failed" });
  }
}
