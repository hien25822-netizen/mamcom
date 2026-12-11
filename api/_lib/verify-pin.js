// Vercel Serverless Function: Backend PIN verification & Signed Session Token for Mâm Cơm
import {
  parseJsonBody,
  verifyAdminPinServer,
  verifyAdminSessionToken,
  signAdminSessionToken,
  extractAdminToken
} from "../_shared.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin, X-Admin-Token");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();

  if (req.method === "GET" && String(req.query?.check || "") === "1") {
    return res.status(200).json({ ok: true, has_pin: true });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Phương thức không được hỗ trợ (chỉ nhận POST)" });
  }

  try {
    const body = parseJsonBody(req);
    const pin = typeof body.pin === "string" ? body.pin.trim() : "";
    const tok = typeof body.token === "string" ? body.token.trim() : extractAdminToken(req);

    if (!pin && tok) {
      if (verifyAdminSessionToken(tok)) {
        return res.status(200).json({
          ok: true,
          viaToken: true,
          token: tok,
          message: "Phiên đăng nhập quản trị hợp lệ"
        });
      }
      return res.status(401).json({ ok: false, error: "Phiên đăng nhập đã hết hạn" });
    }

    if (!pin) {
      return res.status(400).json({ ok: false, error: "Vui lòng nhập mã PIN quản trị" });
    }

    const auth = await verifyAdminPinServer(pin, req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ ok: false, error: auth.error });
    }

    return res.status(200).json({
      ok: true,
      token: signAdminSessionToken(),
      message: "Xác thực mã PIN quản trị thành công"
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: "Lỗi máy chủ: " + ((err && err.message) || err)
    });
  }
}
