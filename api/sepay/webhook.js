// Vercel Serverless Function: Webhook SePay liên kết MB Bank (yêu cầu SEPAY_API_KEY + đối soát số tiền & idempotent)
import { getSupabaseConfig, sbHeaders, parseJsonBody, timingSafeEqualStr, syncPaidOrderToGoogleSheets, buildPaidTelegramText } from "../_shared.js";

const CONFIRMED_STATUSES = new Set(["confirmed", "preparing", "prepping", "done", "completed"]);
const ORDER_SELECT_FIELDS = "id,status,total,phone,address,note,people,date,time,products,schedule,district,ship_zone,ship_fee,traffic_source,extra_meat_total,extra_meat_meals,first_order_discount,is_first_order,customer_order_number,sheets_synced_at";

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Chỉ chấp nhận phương thức POST" });
  }

  const SEPAY_API_KEY = process.env.SEPAY_API_KEY;
  if (!SEPAY_API_KEY) {
    return res.status(503).json({ success: false, error: "SEPAY_API_KEY chưa được cấu hình" });
  }

  const authHeader = String(req.headers.authorization || req.headers["x-api-key"] || "").trim();
  const expected = `Apikey ${SEPAY_API_KEY}`;
  if (!timingSafeEqualStr(authHeader, expected) && !timingSafeEqualStr(authHeader, SEPAY_API_KEY)) {
    return res.status(401).json({ success: false, error: "Invalid SePay API Key" });
  }

  const sb = getSupabaseConfig();
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "5756916605";

  try {
    const payload = parseJsonBody(req);

    if (payload.transferType && String(payload.transferType).toLowerCase() !== "in") {
      return res.status(200).json({ success: true, ignored: true, reason: "not_incoming_transfer" });
    }

    const searchText = [
      payload.code,
      payload.content,
      payload.description,
      payload.referenceCode
    ]
      .filter(Boolean)
      .join(" ");

    const match = searchText.match(/MC\d{4,}/i);
    const orderId = match ? match[0].toUpperCase() : "";
    const transferAmount = Number(payload.transferAmount || payload.amount || 0) || 0;

    if (!orderId) {
      return res.status(200).json({ success: true, ignored: true, reason: "no_mc_order_code" });
    }

    let alreadyConfirmed = false;
    let expectedTotal = 0;
    let existingOrderRow = null;
    try {
      const ordRes = await fetch(
        `${sb.url}/rest/v1/orders?select=${ORDER_SELECT_FIELDS}&id=eq.${encodeURIComponent(orderId)}&limit=1`,
        { headers: sbHeaders(sb.key, { "x-order-id": orderId }) }
      );
      if (ordRes.ok) {
        const rows = await ordRes.json().catch(() => []);
        const ord = Array.isArray(rows) ? rows[0] : null;
        if (ord) {
          existingOrderRow = ord;
          expectedTotal = Number(ord.total) || 0;
          if (CONFIRMED_STATUSES.has(String(ord.status || "").toLowerCase())) {
            alreadyConfirmed = true;
          }
        }
      }
    } catch {}

    if (!alreadyConfirmed) {
      if (expectedTotal > 0 && transferAmount < expectedTotal) {
        return res.status(400).json({
          success: false,
          error: "Số tiền chuyển khoản chưa đủ theo giá trị đơn hàng",
          orderId,
          received: transferAmount,
          expected: expectedTotal
        });
      }

      const confRes = await fetch(`${sb.url}/rest/v1/rpc/confirm_order_payment`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_order_id: orderId })
      });
      if (!confRes.ok) {
        const errText = await confRes.text();
        return res.status(500).json({ success: false, error: errText });
      }
      const confData = await confRes.json().catch(() => null);
      const shouldNotify = !(confData && confData.newly_confirmed === false);

      let sheetsSyncResult = null;
      if (shouldNotify) {
        sheetsSyncResult = await syncPaidOrderToGoogleSheets(
          existingOrderRow || { id: orderId, total: transferAmount }
        );
      }

      if (TELEGRAM_BOT_TOKEN && shouldNotify) {
        try {
          const paidMsg = buildPaidTelegramText({
            orderId,
            transferAmount,
            orderRow: existingOrderRow,
            gatewayLabel: `MB Bank ${payload.accountNumber || "2258228668"} (SePay)`,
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
    }

    return res.status(200).json({
      success: true,
      orderId,
      alreadyConfirmed
    });
  } catch (err) {
    console.error("[SePay Webhook Error]:", err);
    return res.status(500).json({ success: false, error: err.message });
  }
}
