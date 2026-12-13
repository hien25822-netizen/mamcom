// Vercel Serverless Function: Xác nhận đơn hàng đã nhận tiền (Telegram 1-click button)
import { getSupabaseConfig, sbHeaders, syncPaidOrderToGoogleSheets, buildPaidTelegramText } from "./_shared.js";

const CONFIRMED_STATUSES = new Set(["confirmed", "preparing", "prepping", "done", "completed"]);
const ORDER_SELECT_FIELDS = "id,status,total,phone,address,note,people,date,time,products,schedule,district,ship_zone,ship_fee,traffic_source,extra_meat_total,extra_meat_meals,first_order_discount,is_first_order,customer_order_number,sheets_synced_at";

function escapeHtmlBasic(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export default async function handler(req, res) {
  const { id } = req.query || {};

  if (!id) {
    return res.status(400).send("Thiếu mã đơn hàng (id)");
  }

  const cleanId = String(id).trim().toUpperCase();
  if (!/^MC\d{4,12}$/.test(cleanId)) {
    return res.status(400).send("Mã đơn hàng không hợp lệ");
  }

  const sb = getSupabaseConfig();
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "5756916605";

  try {
    let alreadyConfirmed = false;
    try {
      const stRes = await fetch(`${sb.url}/rest/v1/rpc/get_order_status`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_order_id: cleanId })
      });
      if (stRes.ok) {
        const curSt = await stRes.json();
        if (CONFIRMED_STATUSES.has(String(curSt || "").toLowerCase())) {
          alreadyConfirmed = true;
        }
      }
    } catch {}

    if (!alreadyConfirmed) {
      const confRes = await fetch(`${sb.url}/rest/v1/rpc/confirm_order_payment`, {
        method: "POST",
        headers: sbHeaders(sb.key),
        body: JSON.stringify({ p_order_id: cleanId })
      });

      if (!confRes.ok) {
        const errText = await confRes.text();
        return res.status(500).send(`Lỗi cập nhật đơn: ${escapeHtmlBasic(errText)}`);
      }

      const confData = await confRes.json().catch(() => null);
      const shouldNotify = !(confData && confData.newly_confirmed === false);

      if (shouldNotify) {
        let ordRow = null;
        try {
          const or = await fetch(
            `${sb.url}/rest/v1/orders?select=${ORDER_SELECT_FIELDS}&id=eq.${encodeURIComponent(cleanId)}&limit=1`,
            { headers: sbHeaders(sb.key, { "x-order-id": cleanId }) }
          );
          if (or.ok) {
            const arr = await or.json().catch(() => []);
            if (Array.isArray(arr) && arr[0]) ordRow = arr[0];
          }
        } catch {}
        const sheetsSyncResult = await syncPaidOrderToGoogleSheets(
          ordRow || { id: cleanId }
        );
        if (TELEGRAM_BOT_TOKEN) {
          try {
            const paidMsg = buildPaidTelegramText({
              orderId: cleanId,
              transferAmount: ordRow ? ordRow.total : 0,
              orderRow: ordRow,
              gatewayLabel: "Xác nhận thủ công bởi Chủ Bếp",
              subNote: "⚡ Màn hình khách hàng đã tự động chuyển sang Thanh toán thành công.",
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
    }

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(`
      <!DOCTYPE html>
      <html lang="vi">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Xác nhận thanh toán - Mâm Cơm</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #fffbeb; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 16px; color: #1f2937; }
          .card { background: #ffffff; border-radius: 20px; padding: 32px 24px; max-width: 420px; width: 100%; text-align: center; box-shadow: 0 10px 25px rgba(0,0,0,0.08); border: 1.5px solid #fef3c7; }
          .icon { width: 68px; height: 68px; background: #ecfdf5; color: #10b981; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 34px; margin: 0 auto 18px; border: 2.5px solid #a7f3d0; box-shadow: 0 4px 14px rgba(16, 185, 129, 0.2); }
          h2 { color: #111827; margin: 0 0 10px; font-size: 21px; font-weight: 800; }
          p { color: #4b5563; font-size: 14px; line-height: 1.6; margin: 0 0 20px; }
          .badge { display: inline-block; background: #fef2f2; color: #ce2626; padding: 6px 14px; border-radius: 8px; font-family: monospace; font-size: 16px; font-weight: 700; border: 1px solid #fee2e2; margin-bottom: 16px; }
          .footer { font-size: 12px; color: #9ca3af; border-top: 1px solid #f3f4f6; padding-top: 16px; }
        </style>
      </head>
      <body>
        <div class="card">
          <div class="icon">✓</div>
          <h2>Đã xác nhận đơn hàng!</h2>
          <div class="badge">${escapeHtmlBasic(cleanId)}</div>
          <p>Màn hình của khách hàng trên trang web đã được <b>tự động chuyển sang "Thanh toán thành công"</b> và số mâm đã được cộng vào hệ thống.</p>
          <div class="footer">Mâm Cơm VN • Bếp Sơ Chế Mealkit</div>
        </div>
      </body>
      </html>
    `);
  } catch (err) {
    return res.status(500).send(`Lỗi hệ thống: ${escapeHtmlBasic(err.message)}`);
  }
}
