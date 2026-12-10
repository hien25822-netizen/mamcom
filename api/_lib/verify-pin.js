// Vercel Serverless Function: Backend PIN verification for Mâm Cơm (timingSafeEqual + rate-limit)
import { parseJsonBody, verifyAdminPinServer } from "../_shared.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Phương thức không được hỗ trợ (chỉ nhận POST)" });
  }

  try {
    const body = parseJsonBody(req);
    const pin = typeof body.pin === "string" ? body.pin.trim() : "";

    if (!pin) {
      return res.status(400).json({ ok: false, error: "Vui lòng nhập mã PIN quản trị" });
    }

    const auth = await verifyAdminPinServer(pin, req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ ok: false, error: auth.error });
    }

    return res.status(200).json({
      ok: true,
      message: "Xác thực mã PIN quản trị thành công"
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: "Lỗi máy chủ: " + ((err && err.message) || err)
    });
  }
}
