// Vercel Serverless Function: PIN-authenticated Order Status Update (/api/admin/orders/status)
import {
  getSupabaseConfig,
  sbHeaders,
  parseJsonBody,
  extractAdminPin,
  verifyAdminPinServer
} from "../../_shared.js";

const ALLOWED_STATUSES = new Set(["pending", "confirmed", "preparing", "done", "cancelled"]);

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin");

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
    const id = String(body.id || body.orderId || "").trim().toUpperCase();
    const status = String(body.status || "").trim().toLowerCase();
    if (!id || !/^[A-Z0-9_-]{3,64}$/.test(id)) {
      return res.status(400).json({ ok: false, error: "Mã đơn hàng không hợp lệ." });
    }
    if (!ALLOWED_STATUSES.has(status)) {
      return res.status(400).json({ ok: false, error: "Trạng thái đơn không hợp lệ." });
    }

    const sb = getSupabaseConfig();
    const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_set_order_status`, {
      method: "POST",
      headers: sbHeaders(sb.key),
      body: JSON.stringify({ p_pin: pin, p_order_id: id, p_status: status })
    });
    const data = await rpcRes.json().catch(() => ({}));
    if (!rpcRes.ok) {
      return res.status(400).json({ ok: false, error: data?.message || "Không cập nhật được trạng thái đơn." });
    }
    return res.status(200).json({ ok: true, order: data });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}
