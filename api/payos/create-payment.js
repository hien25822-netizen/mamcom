// Vercel Serverless Function: Tạo yêu cầu thanh toán VietQR PRO qua PayOS (Xác thực giá & ngày giao phía server)
import crypto from "crypto";
import {
  getSupabaseConfig,
  fetchActiveSiteConfigServer,
  calcPackageMetrics,
  calcShippingMetricsServer,
  countCustomerPaidOrdersServer,
  isValidVNPhoneServer,
  normalizeVNPhoneServer,
  isDateBlockedServer,
  isTimeSlotAllowedForDateServer,
  parseJsonBody
} from "../_shared.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const PAYOS_CLIENT_ID = process.env.PAYOS_CLIENT_ID;
  const PAYOS_API_KEY = process.env.PAYOS_API_KEY;
  const PAYOS_CHECKSUM_KEY = process.env.PAYOS_CHECKSUM_KEY;

  if (!PAYOS_CLIENT_ID || !PAYOS_API_KEY || !PAYOS_CHECKSUM_KEY) {
    return res.status(500).json({ error: "Chưa cấu hình thông tin PayOS trong Environment Variables" });
  }

  try {
    const body = parseJsonBody(req);
    const {
      orderId,
      people,
      meals,
      amount,
      description,
      deliveryDate,
      deliveryDate2,
      deliveryTime,
      district,
      phone,
      selectedSlots
    } = body;

    // 1. Tải cấu hình bảng giá Phương án A, ship phẳng + quà đơn đầu & lịch giao từ Supabase
    const activeCfg = await fetchActiveSiteConfigServer();

    // 2. Xác thực số người (1..4), số bữa (2..4), SĐT & selectedSlots (200g thịt) phía server
    const metrics = calcPackageMetrics(people, meals, activeCfg.pricing);
    if (!metrics) {
      return res.status(400).json({
        code: "INVALID_PLAN",
        error: "Số người (1–4) hoặc số bữa (2–4) không hợp lệ."
      });
    }

    const cleanPhone = normalizeVNPhoneServer(phone);
    if (!cleanPhone || !isValidVNPhoneServer(cleanPhone)) {
      return res.status(400).json({
        code: "INVALID_PHONE",
        error: "Vui lòng nhập số điện thoại Việt Nam hợp lệ (10 số) trước khi tạo thanh toán."
      });
    }

    let extraMeatMeals = 0;
    if (selectedSlots !== undefined && selectedSlots !== null) {
      if (!Array.isArray(selectedSlots) || selectedSlots.length !== metrics.meals) {
        return res.status(400).json({
          code: "INVALID_SLOTS",
          error: "Danh sách món ăn theo bữa chưa đủ hoặc không hợp lệ."
        });
      }
      extraMeatMeals = selectedSlots.filter((slot) =>
        slot === true || (slot && typeof slot === "object" && slot.extraMeat === true)
      ).length;
    }

    const extraMeatPerServing = Number(metrics.extraMeatPerServing) || 15000;
    const expectedExtraMeatTotal = extraMeatMeals * extraMeatPerServing * metrics.people;

    // 3. Server TỰ KIỂM TRA số đơn đã thanh toán trước đó theo SĐT (tuyệt đối không tin client)
    const sb = getSupabaseConfig();
    const orderHistory = await countCustomerPaidOrdersServer(sb, cleanPhone);
    const priorPaidCount = Math.max(0, Number(orderHistory.count) || 0);
    const isFirstOrder = priorPaidCount === 0;
    const customerOrderNumber = priorPaidCount + 1;

    const expectedSubtotal = metrics.subtotal;
    const shipInfo = calcShippingMetricsServer(
      expectedSubtotal,
      metrics.meals,
      district,
      isFirstOrder,
      activeCfg.shipping
    );
    if (!shipInfo || !shipInfo.valid) {
      return res.status(400).json({
        code: "INVALID_DISTRICT",
        error: "Vui lòng chọn Quận/Huyện giao hàng hợp lệ tại Hà Nội."
      });
    }

    const expectedTotal = expectedSubtotal + expectedExtraMeatTotal + shipInfo.finalShipFee;
    const clientAmount = Math.round(Number(amount)) || 0;
    if (clientAmount !== expectedTotal) {
      return res.status(400).json({
        code: "PRICE_MISMATCH",
        error: "PRICE_MISMATCH",
        message: "Giá đơn hàng hoặc ưu đãi ship vừa được cập nhật, vui lòng kiểm tra lại trước khi thanh toán.",
        expectedAmount: expectedTotal,
        expectedSubtotal,
        expectedExtraMeatMeals: extraMeatMeals,
        expectedExtraMeatTotal,
        expectedShipFee: shipInfo.finalShipFee,
        isFirstOrder,
        customerOrderNumber,
        breakdown: {
          subtotal: expectedSubtotal,
          extraMeatMeals,
          extraMeatTotal: expectedExtraMeatTotal,
          rawShipFee: shipInfo.rawShipFee,
          firstOrderDiscount: shipInfo.firstOrderDiscount,
          shipFee: shipInfo.finalShipFee,
          total: expectedTotal
        }
      });
    }

    // 3. Xác thực ngày giao & khung giờ hợp lệ theo luật 22:00–06:00 (UTC+7)
    const cleanDate1 = String(deliveryDate || "").trim();
    if (!cleanDate1 || isDateBlockedServer(cleanDate1, activeCfg.deliverySchedule)) {
      return res.status(400).json({
        code: "DATE_BLOCKED",
        error: "Ngày giao hàng chưa mở hoặc nằm trong ngày nghỉ, vui lòng chọn ngày khác."
      });
    }
    if (deliveryTime && !isTimeSlotAllowedForDateServer(String(deliveryTime).trim(), cleanDate1)) {
      return res.status(400).json({
        code: "TIME_SLOT_RESTRICTED",
        error: "Đơn đặt từ 22:00 – 06:00 giao sớm nhất từ khung 17:30; chọn ngày sau nếu muốn nhận buổi sáng."
      });
    }
    if (metrics.meals === 4 && deliveryDate2) {
      const cleanDate2 = String(deliveryDate2).trim();
      if (isDateBlockedServer(cleanDate2, activeCfg.deliverySchedule) || cleanDate2 <= cleanDate1) {
        return res.status(400).json({
          code: "DATE_BLOCKED",
          error: "Ngày giao Đợt 2 không hợp lệ hoặc trùng ngày nghỉ, vui lòng chọn lại."
        });
      }
    }

    const cleanAmount = expectedTotal;

    // Lấy mã số đơn hàng (dạng số nguyên)
    let numericOrderCode = Number(String(orderId || "").replace(/\D/g, ""));
    if (!numericOrderCode || numericOrderCode <= 0) {
      numericOrderCode = Number(Date.now().toString().slice(-8));
    }

    let desc = String(description || ("MC" + numericOrderCode))
      .replace(/[^A-Za-z0-9 ]/g, "")
      .trim()
      .slice(0, 25) || ("MC" + numericOrderCode);
    const cancelUrl = "https://mamcomvn.vercel.app";
    const returnUrl = "https://mamcomvn.vercel.app";

    function makePayload(code, orderDesc) {
      const rawData = [
        `amount=${cleanAmount}`,
        `cancelUrl=${cancelUrl}`,
        `description=${orderDesc}`,
        `orderCode=${code}`,
        `returnUrl=${returnUrl}`
      ].join("&");

      const signature = crypto
        .createHmac("sha256", PAYOS_CHECKSUM_KEY)
        .update(rawData)
        .digest("hex");

      return {
        orderCode: code,
        amount: cleanAmount,
        description: orderDesc,
        cancelUrl,
        returnUrl,
        signature
      };
    }

    let payosPayload = makePayload(numericOrderCode, desc);

    let payosRes = await fetch("https://api-merchant.payos.vn/v2/payment-requests", {
      method: "POST",
      headers: {
        "x-client-id": PAYOS_CLIENT_ID,
        "x-api-key": PAYOS_API_KEY,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payosPayload)
    });

    let data = await payosRes.json();

    // Nếu mã đơn đã tồn tại (code 231), sinh mã mới theo timestamp và thử lại
    if (data.code === "231" || data.code === 231) {
      numericOrderCode = Number(Date.now().toString().slice(-8));
      desc = "MC" + numericOrderCode;
      payosPayload = makePayload(numericOrderCode, desc);
      payosRes = await fetch("https://api-merchant.payos.vn/v2/payment-requests", {
        method: "POST",
        headers: {
          "x-client-id": PAYOS_CLIENT_ID,
          "x-api-key": PAYOS_API_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payosPayload)
      });
      data = await payosRes.json();
    }

    if (data.code !== "00" && data.code !== 0) {
      return res.status(502).json({ error: data.desc || "Lỗi tạo link thanh toán PayOS", details: data });
    }

    return res.status(200).json({
      success: true,
      orderCode: numericOrderCode,
      orderId: "MC" + numericOrderCode,
      amount: cleanAmount,
      subtotal: expectedSubtotal,
      extraMeatMeals,
      extraMeatTotal: expectedExtraMeatTotal,
      rawShipFee: shipInfo.rawShipFee,
      firstOrderDiscount: shipInfo.firstOrderDiscount,
      shipFee: shipInfo.finalShipFee,
      shipZone: shipInfo.zone,
      district: shipInfo.district,
      isFirstOrder,
      customerOrderNumber,
      description: data.data.description || desc,
      accountNumber: data.data.accountNumber,
      accountName: data.data.accountName,
      bin: data.data.bin || "970422",
      qrCode: data.data.qrCode,
      checkoutUrl: data.data.checkoutUrl,
      paymentLinkId: data.data.paymentLinkId
    });
  } catch (err) {
    console.error("[PayOS Create Error]:", err);
    return res.status(500).json({ error: err.message });
  }
}
