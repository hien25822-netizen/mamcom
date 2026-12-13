// Vercel Serverless Function: Kiểm tra trạng thái đơn PayOS, đồng bộ Sheets & kiểm tra Khách Mới (check_first_order)
import {
  getSupabaseConfig,
  sbHeaders,
  parseJsonBody,
  getClientIp,
  isValidVNPhoneServer,
  countCustomerPaidOrdersServer,
  syncPaidOrderToGoogleSheets,
  buildPaidTelegramText
} from "../_shared.js";

const CONFIRMED_STATUSES = new Set(["confirmed", "preparing", "prepping", "done", "completed"]);
const ORDER_SELECT_FIELDS = "id,status,total,phone,address,note,people,date,time,products,schedule,district,ship_zone,ship_fee,traffic_source,extra_meat_total,extra_meat_meals,first_order_discount,is_first_order,customer_order_number,sheets_synced_at";

const firstOrderCheckBuckets = new Map();
const CHECK_WINDOW_MS = 5 * 60 * 1000;
const CHECK_MAX_REQUESTS = 45;

function allowFirstOrderCheck(ip) {
  const now = Date.now();
  const prev = firstOrderCheckBuckets.get(ip);
  if (!prev || now > prev.resetAt) {
    firstOrderCheckBuckets.set(ip, { count: 1, resetAt: now + CHECK_WINDOW_MS });
    return true;
  }
  if (prev.count >= CHECK_MAX_REQUESTS) return false;
  prev.count += 1;
  return true;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const body = req.method === "POST" ? parseJsonBody(req) : {};
  const action = String((req.query && req.query.action) || (body && body.action) || "").trim();

  if (action === "check_first_order") {
    const ip = getClientIp(req);
    if (!allowFirstOrderCheck(ip)) {
      return res.status(429).json({ ok: false, error: "Too many checks, please try again shortly" });
    }
    const rawPhone = String((req.query && req.query.phone) || (body && body.phone) || "").trim();
    if (!isValidVNPhoneServer(rawPhone)) {
      return res.status(400).json({ ok: false, error: "Số điện thoại không hợp lệ" });
    }
    const sb = getSupabaseConfig();
    const resCount = await countCustomerPaidOrdersServer(sb, rawPhone);
    return res.status(200).json({ isFirstOrder: Boolean(resCount.isFirstOrder) });
  }

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const rawId = String((req.query && (req.query.orderId || req.query.orderCode)) || "").trim();
  const numericOrderCode = Number(rawId.replace(/\D/g, ""));
  if (!numericOrderCode || numericOrderCode <= 0) {
    return res.status(400).json({ error: "Thiếu orderId/orderCode hợp lệ" });
  }

  const cleanOrderId = "MC" + numericOrderCode;
  const sb = getSupabaseConfig();
  const PAYOS_CLIENT_ID = process.env.PAYOS_CLIENT_ID;
  const PAYOS_API_KEY = process.env.PAYOS_API_KEY;
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "5756916605";

  try {
    // 1. Kiểm tra Supabase trước (nhanh nhất)
    let curStatus = null;
    try {
      const stRes = await fetch(`${sb.url}/rest/v1/rpc/get_order_status`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_order_id: cleanOrderId })
      });
      if (stRes.ok) {
        curStatus = await stRes.json();
        if (CONFIRMED_STATUSES.has(String(curStatus || "").toLowerCase())) {
          return res.status(200).json({ success: true, orderId: cleanOrderId, status: "confirmed", source: "supabase" });
        }
      }
    } catch {}

    if (!PAYOS_CLIENT_ID || !PAYOS_API_KEY) {
      return res.status(200).json({ success: true, orderId: cleanOrderId, status: curStatus || "pending", source: "supabase_only" });
    }

    // 2. Hỏi trực tiếp PayOS trạng thái thanh toán của orderCode
    const payosRes = await fetch(`https://api-merchant.payos.vn/v2/payment-requests/${numericOrderCode}`, {
      method: "GET",
      headers: {
        "x-client-id": PAYOS_CLIENT_ID,
        "x-api-key": PAYOS_API_KEY
      }
    });

    if (!payosRes.ok) {
      return res.status(200).json({ success: true, orderId: cleanOrderId, status: curStatus || "pending", source: "payos_unavailable" });
    }

    const pData = await payosRes.json();
    const pStatus = pData && pData.data && pData.data.status;

    if (pStatus === "PAID") {
      const paidAmount = Number(pData.data.amountPaid || pData.data.amount || 0);

      // Xác minh số tiền đã trả >= order.total trên Supabase trước khi xác nhận
      let matchedOrderRow = null;
      try {
        const ordRes = await fetch(
          `${sb.url}/rest/v1/orders?select=${ORDER_SELECT_FIELDS}&id=eq.${encodeURIComponent(cleanOrderId)}&limit=1`,
          { headers: sbHeaders(sb.key, { "x-order-id": cleanOrderId }) }
        );
        if (ordRes.ok) {
          const rows = await ordRes.json().catch(() => []);
          const ord = Array.isArray(rows) ? rows[0] : null;
          matchedOrderRow = ord;
          if (ord && CONFIRMED_STATUSES.has(String(ord.status || "").toLowerCase())) {
            return res.status(200).json({ success: true, orderId: cleanOrderId, status: "confirmed", source: "supabase" });
          }
          if (ord && Number(ord.total) > 0 && paidAmount < Number(ord.total)) {
            return res.status(200).json({
              success: true,
              orderId: cleanOrderId,
              status: "pending",
              underpaid: true,
              source: "payos_api"
            });
          }
        }
      } catch {}

      const confRes = await fetch(`${sb.url}/rest/v1/rpc/confirm_order_payment`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_order_id: cleanOrderId })
      });
      const confData = confRes.ok ? await confRes.json().catch(() => null) : null;
      const shouldNotify = confRes.ok && !(confData && confData.newly_confirmed === false);

      let sheetsSyncResult = null;
      if (shouldNotify) {
        sheetsSyncResult = await syncPaidOrderToGoogleSheets(
          matchedOrderRow || { id: cleanOrderId, total: paidAmount }
        );
      }

      if (TELEGRAM_BOT_TOKEN && shouldNotify) {
        try {
          const paidMsg = buildPaidTelegramText({
            orderId: cleanOrderId,
            transferAmount: paidAmount,
            orderRow: matchedOrderRow,
            gatewayLabel: "MB Bank (VietQR PRO · PayOS)",
            subNote: "⚡ Hệ thống tự động đối soát trực tiếp từ PayOS và đã cập nhật đơn.",
            sheetsSyncResult
          });
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: TELEGRAM_CHAT_ID,
              text: paidMsg,
              parse_mode: "HTML"
            })
          });
        } catch {}
      }

      return res.status(200).json({
        success: true,
        orderId: cleanOrderId,
        status: "confirmed",
        payosStatus: pStatus,
        source: "payos_api"
      });
    }

    return res.status(200).json({
      success: true,
      orderId: cleanOrderId,
      status: curStatus || "pending",
      payosStatus: pStatus || "PENDING",
      source: "payos_api"
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
