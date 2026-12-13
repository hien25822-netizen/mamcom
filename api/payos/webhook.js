// Vercel Serverless Function: Webhook nhận biến động số dư chính thức từ PayOS (HMAC-SHA256 + Idempotency + Check Amount)
import crypto from "crypto";
import { getSupabaseConfig, sbHeaders, parseJsonBody, syncPaidOrderToGoogleSheets, buildPaidTelegramText } from "../_shared.js";

const CONFIRMED_STATUSES = new Set(["confirmed", "preparing", "prepping", "done", "completed"]);
const ORDER_SELECT_FIELDS = "id,status,total,phone,address,note,people,date,time,products,schedule,district,ship_zone,ship_fee,traffic_source,extra_meat_total,extra_meat_meals,first_order_discount,is_first_order,customer_order_number,sheets_synced_at";

function sortObjDataByKey(object) {
  const ordered = {};
  Object.keys(object)
    .sort()
    .forEach((key) => {
      ordered[key] = object[key];
    });
  return ordered;
}

function convertObjToQueryStr(object) {
  return Object.keys(object)
    .filter((key) => object[key] !== undefined)
    .map((key) => {
      let value = object[key];
      if (value && Array.isArray(value)) {
        value = JSON.stringify(value.map((val) => (val && typeof val === "object" ? sortObjDataByKey(val) : val)));
      } else if (value && typeof value === "object") {
        value = JSON.stringify(sortObjDataByKey(value));
      } else if (value === null || value === undefined) {
        value = "";
      }
      return `${key}=${value}`;
    })
    .join("&");
}

function verifyPayosSignature(data, signature, checksumKey) {
  if (!data || typeof data !== "object" || !signature || !checksumKey) return false;
  const canonical = convertObjToQueryStr(sortObjDataByKey(data));
  const expected = crypto.createHmac("sha256", checksumKey).update(canonical).digest("hex");
  const sigBuf = Buffer.from(String(signature).trim().toLowerCase(), "utf8");
  const expBuf = Buffer.from(expected.toLowerCase(), "utf8");
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

async function fetchOrderSummary(sb, orderId) {
  try {
    const res = await fetch(
      `${sb.url}/rest/v1/orders?select=${ORDER_SELECT_FIELDS}&id=eq.${encodeURIComponent(orderId)}&limit=1`,
      {
        headers: sbHeaders(sb.key, { "x-order-id": orderId })
      }
    );
    if (!res.ok) return null;
    const rows = await res.json().catch(() => []);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Chỉ chấp nhận phương thức POST" });
  }

  const PAYOS_CHECKSUM_KEY = process.env.PAYOS_CHECKSUM_KEY;
  if (!PAYOS_CHECKSUM_KEY) {
    return res.status(500).json({ error: "Thiếu PAYOS_CHECKSUM_KEY trong Environment Variables" });
  }

  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "5756916605";

  try {
    const payload = parseJsonBody(req);
    const hasDataObj = !!(payload && payload.data && typeof payload.data === "object" && !Array.isArray(payload.data));

    // Bắt buộc xác thực chữ ký HMAC-SHA256 cho mọi webhook (không cho phép bỏ qua bằng cách đổi shape payload)
    if (!hasDataObj || !payload.signature) {
      return res.status(401).json({ error: "Thiếu payload.data hoặc chữ ký xác thực PayOS (signature)" });
    }
    if (!verifyPayosSignature(payload.data, payload.signature, PAYOS_CHECKSUM_KEY)) {
      return res.status(401).json({ error: "Chữ ký PayOS không hợp lệ" });
    }

    // PayOS webhook ping kiểm tra kết nối URL (đã qua xác thực chữ ký)
    const rawOrderCode = payload.data.orderCode ? Number(payload.data.orderCode) : 0;
    if (rawOrderCode === 123 || (payload.code === "00" && rawOrderCode > 0 && rawOrderCode <= 1000)) {
      return res.status(200).json({ success: true, testPing: true });
    }

    // Chỉ xử lý giao dịch thành công
    if ((payload.code && payload.code !== "00") || payload.success === false) {
      return res.status(200).json({ success: true, ignored: true, code: payload.code });
    }

    let orderId = "";
    if (rawOrderCode > 0) {
      orderId = "MC" + rawOrderCode;
    }
    if (!orderId) {
      const searchSrc = payload.data.description ? String(payload.data.description) : JSON.stringify(payload.data);
      const match = searchSrc.match(/MC\d{4,}/i);
      if (match) {
        orderId = match[0].toUpperCase();
      }
    }

    const transferAmount = Number(payload.data.amount || 0) || 0;

    if (orderId) {
      const sb = getSupabaseConfig();

      // 1. Kiểm tra trạng thái & tổng tiền đơn hiện tại trên Supabase
      let alreadyConfirmed = false;
      const existingOrder = await fetchOrderSummary(sb, orderId);
      if (existingOrder && CONFIRMED_STATUSES.has(String(existingOrder.status || "").toLowerCase())) {
        alreadyConfirmed = true;
      } else {
        try {
          const stRes = await fetch(`${sb.url}/rest/v1/rpc/get_order_status`, {
            method: "POST",
            headers: sbHeaders(sb.key),
            body: JSON.stringify({ p_order_id: orderId })
          });
          if (stRes.ok) {
            const curStatus = await stRes.json();
            if (CONFIRMED_STATUSES.has(String(curStatus || "").toLowerCase())) {
              alreadyConfirmed = true;
            }
          }
        } catch {}
      }

      if (alreadyConfirmed) {
        return res.status(200).json({ success: true, orderId, alreadyConfirmed: true });
      }

      // 2. Xác minh số tiền nhận >= order.total
      const expectedTotal = existingOrder ? (Number(existingOrder.total) || 0) : 0;
      if (expectedTotal > 0 && transferAmount < expectedTotal) {
        console.warn(`[PayOS Webhook] Underpaid ${orderId}: received=${transferAmount}, expected=${expectedTotal}`);
        return res.status(400).json({
          success: false,
          error: "Số tiền thanh toán chưa khớp tổng đơn hàng",
          orderId,
          received: transferAmount,
          expected: expectedTotal
        });
      }

      // 3. Xác nhận đơn hàng idempotent via RPC
      const confRes = await fetch(`${sb.url}/rest/v1/rpc/confirm_order_payment`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_order_id: orderId })
      });
      const confData = confRes.ok ? await confRes.json().catch(() => null) : null;
      const shouldNotify = confRes.ok && !(confData && confData.newly_confirmed === false);

      let sheetsSyncResult = null;
      if (shouldNotify) {
        sheetsSyncResult = await syncPaidOrderToGoogleSheets(
          existingOrder || { id: orderId, total: transferAmount }
        );
      }

      if (TELEGRAM_BOT_TOKEN && shouldNotify) {
        try {
          const paidMsg = buildPaidTelegramText({
            orderId,
            transferAmount,
            orderRow: existingOrder,
            gatewayLabel: "MB Bank (VietQR PRO · PayOS)",
            subNote: "⚡ Màn hình khách đã tự động hoàn tất và đơn đã được chuyển sang Bếp Sơ Chế.",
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

      console.log(`[PayOS Webhook] Đã xử lý đơn hàng: ${orderId} (newly=${shouldNotify})`);
    }

    return res.status(200).json({ success: true, orderId: orderId || null });
  } catch (err) {
    console.error("[Webhook Error]:", err);
    return res.status(500).json({ error: err.message });
  }
}
