/**
 * MÂM CƠM — GOOGLE SHEETS FINANCIAL LEDGER & TELEGRAM FINANCE BOT (Apps Script)
 * 0 Vercel Serverless Functions · Independent Accounting & Procurement Layer
 *
 * HƯỚNG DẪN CÀI ĐẶT NHANH:
 * 1. Trong Google Sheets -> Tiện ích mở rộng -> Apps Script -> Dán toàn bộ file này & Lưu.
 * 2. Cài đặt dự án (Project Settings) -> Thuộc tính tập lệnh (Script Properties), thêm:
 *    - TELEGRAM_BOT_TOKEN : Token bot tài chính riêng từ @BotFather
 *    - ALLOWED_CHAT_ID    : Chat ID Telegram của Chủ Bếp (từ @userinfobot)
 *    - WEBHOOK_SECRET     : Chuỗi bí mật ngẫu nhiên khớp với GOOGLE_SHEETS_WEBHOOK_SECRET trên Vercel
 * 3. Chọn hàm `initMamComFinanceSheets` -> Chạy (Run) 1 lần để tạo 7 tab công thức.
 * 4. Triển khai (Deploy) -> Web app -> Execute as: Me -> Who has access: Anyone -> Copy URL.
 * 5. Thêm WEB_APP_URL = <URL vừa copy> vào Script Properties, rồi chạy `setTelegramWebhook`.
 */

var SHEET_NAMES = {
  ORDERS: "Don_Hang",
  MARKET: "Di_Cho",
  CATALOG: "Danh_Muc_NL",
  INVENTORY: "Ton_Kho",
  WASTE: "Huy_Do",
  OPS: "Van_Hanh",
  CFO: "Bao_Cao_CFO"
};

var CACHE_TTL_SEC = 600; // 10 minutes for inline confirmation cards

/**
 * Khởi tạo 1 chạm 7 Tab chuẩn kế toán quản trị F&B (Idempotent — KHÔNG ghi đè dữ liệu cũ!)
 */
function initMamComFinanceSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  setupDonHangSheet_(ss);
  setupDiChoSheet_(ss);
  setupDanhMucNLSheet_(ss);
  setupTonKhoSheet_(ss);
  setupHuyDoSheet_(ss);
  setupVanHanhSheet_(ss);
  setupBaoCaoCFOSheet_(ss);

  // Move Bao_Cao_CFO to front or keep logical CFO flow? Let's keep Don_Hang..Bao_Cao_CFO order
  SpreadsheetApp.flush();
  Logger.log("✓ Đã khởi tạo/kiểm tra hoàn tất 7 Tab Sổ Tài Chính Mâm Cơm!");
}

/**
 * Chạy 1 lần sau khi Deploy Web App (nhớ thêm WEB_APP_URL vào Script Properties)
 */
function setTelegramWebhook() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty("TELEGRAM_BOT_TOKEN");
  var webAppUrl = props.getProperty("WEB_APP_URL");
  if (!token || !webAppUrl) {
    throw new Error("Thiếu TELEGRAM_BOT_TOKEN hoặc WEB_APP_URL trong Script Properties!");
  }
  var res = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/setWebhook", {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify({
      url: webAppUrl,
      allowed_updates: ["message", "callback_query"]
    }),
    muteHttpExceptions: true
  });
  Logger.log("setTelegramWebhook response: " + res.getContentText());
  return res.getContentText();
}

/**
 * Optional GET healthcheck
 */
function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({ ok: true, service: "mamcom-finance-apps-script" }))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Endpoint chung nhận đồng bộ từ Web Mâm Cơm (PayOS Paid) & Telegram Finance Bot
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    var rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    var payload = JSON.parse(rawBody);

    // NGUỒN 1: Đồng bộ đơn đã thanh toán từ Web Mâm Cơm
    if (payload && payload.source === "mamcom_web_order") {
      var result = handleWebOrderSync_(payload);
      return jsonOutput_(result);
    }

    // NGUỒN 2: Telegram Finance Bot (message / callback_query)
    if (payload && (payload.message || payload.callback_query)) {
      handleTelegramFinanceUpdate_(payload);
      return jsonOutput_({ ok: true });
    }

    return jsonOutput_({ ok: false, error: "Unsupported payload" });
  } catch (err) {
    Logger.log("[doPost Error] " + (err && err.stack ? err.stack : err));
    return jsonOutput_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

/* ============================================================================
 * 1. SHEET SETUP HELPERS (IDEMPOTENT)
 * ============================================================================ */

function getOrCreateSheet_(ss, name) {
  var sh = ss.getSheetByName(name);
  var isNew = false;
  if (!sh) {
    sh = ss.insertSheet(name);
    isNew = true;
  }
  return { sheet: sh, isNew: isNew };
}

function styleHeaderRow_(sh, headers, colWidths) {
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  var hdr = sh.getRange(1, 1, 1, headers.length);
  hdr.setBackground("#261F1B")
     .setFontColor("#FFFFFF")
     .setFontWeight("bold")
     .setFontSize(10)
     .setVerticalAlignment("middle")
     .setWrap(true);
  sh.setRowHeight(1, 32);
  sh.setFrozenRows(1);
  if (colWidths && colWidths.length) {
    for (var i = 0; i < colWidths.length; i++) {
      if (colWidths[i]) sh.setColumnWidth(i + 1, colWidths[i]);
    }
  }
}

function setupDonHangSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.ORDERS);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = [
      "Mã đơn", "Ngày TT", "Khách mới?", "Nguồn", "Quận", "Vùng",
      "Số người", "Số bữa", "Tổng suất", "Số chuyến", "Bữa 200g", "Suất 200g",
      "Tiền gói", "Tiền 200g", "Ship khách trả", "Quà đơn đầu", "Tổng thu",
      "Ship thực trả", "Giá vốn ước tính", "Đá gel/túi nhiệt", "Lãi đóng góp CM",
      "Lịch giao", "Thực đơn"
    ];
    styleHeaderRow_(sh, headers, [
      115, 130, 88, 90, 120, 58,
      74, 72, 78, 82, 74, 78,
      105, 95, 105, 95, 110,
      108, 120, 110, 125,
      200, 290
    ]);
    sh.getRange("M2:U2000").setNumberFormat('#,##0"đ"');
    sh.getRange("U2:U2000").setFontWeight("bold");
  }
}

function setupDiChoSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.MARKET);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = [
      "Thời gian", "Ngày", "Nhóm", "Tên chuẩn", "Tiền chi (đ)",
      "Lượng mua", "Đơn vị", "Lượng thực thu", "Yield %",
      "Đơn giá thực (/kg hoặc /đv)", "Ghi chú"
    ];
    styleHeaderRow_(sh, headers, [130, 96, 90, 175, 110, 90, 66, 100, 74, 145, 190]);
    sh.getRange("E2:E2000").setNumberFormat('#,##0"đ"');
    sh.getRange("F2:F2000").setNumberFormat("#,##0.##");
    sh.getRange("H2:H2000").setNumberFormat("#,##0.##");
    sh.getRange("I2:I2000").setNumberFormat("0.0%");
    sh.getRange("J2:J2000").setNumberFormat('#,##0"đ"');
  }
}

function setupDanhMucNLSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.CATALOG);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = [
      "Tên chuẩn", "Nhóm", "Từ khóa gợi nhớ (Aliases)",
      "Đơn vị chuẩn", "Yield mặc định", "Đơn giá bình quân gia quyền", "Tồn kho hiện tại"
    ];
    styleHeaderRow_(sh, headers, [175, 90, 290, 88, 95, 155, 120]);
    var seeds = [
      ["Thịt ba chỉ", "Thịt/Cá", "ba chi, ba chỉ, thịt ba chỉ, thit ba chi", "g", 0.92],
      ["Thịt nạc vai xay", "Thịt/Cá", "thit bam, thịt băm, nac vai, nạc vai, thit vien, thịt viên, thit xay, thịt xay", "g", 0.95],
      ["Gà má đùi", "Thịt/Cá", "ga, gà, ma dui, má đùi, ga ma dui, gà má đùi, thit ga, thịt gà, phi le ga, uc ga", "g", 0.832],
      ["Trứng gà", "Thịt/Cá", "trung, trứng, trung ga, trứng gà", "quả", 1.0],
      ["Rau muống", "Rau", "rau muong, rau muống, muong, muống", "g", 0.65],
      ["Rau cải", "Rau", "rau cai, rau cải, cai ngot, cải ngọt", "g", 0.68],
      ["Cải cúc", "Rau", "cai cuc, cải cúc, tan o, tần ô", "g", 0.65],
      ["Bắp cải", "Rau", "bap cai, bắp cải", "g", 0.82],
      ["Nấm tươi", "Rau", "nam, nấm, nam dui ga, nấm đùi gà, nam dong co, nấm hương", "g", 0.85],
      ["Cà chua & Dứa", "Rau", "ca chua, cà chua, dua, dứa, thom", "g", 0.78],
      ["Hành lá & Rau thơm", "Gia vị", "hanh la, hành lá, hanh hoa, rau thom", "g", 0.75],
      ["Hành tím & Tỏi", "Gia vị", "hanh tim, hành tím, toi, tỏi, hanh toi", "g", 0.82],
      ["Sấu & Gia vị nấu", "Gia vị", "sau, sấu, nuoc mam, nước mắm, dau an, dầu ăn, gia vi, sot, sốt", "g", 0.95],
      ["Hộp đựng thực phẩm", "Bao bì", "hop, hộp, hop dung, hop nhua, hộp nhựa", "cái", 1.0],
      ["Túi hút chân không", "Bao bì", "tui hut, túi hút, hut chan khong, tui, túi", "cái", 1.0],
      ["Túi giữ nhiệt & Đá gel", "Bao bì", "tui giu nhiet, túi giữ nhiệt, da gel, đá gel, tui nhiet", "bộ", 1.0]
    ];
    for (var i = 0; i < seeds.length; i++) {
      var rNum = i + 2;
      var unitPriceFormula =
        '=IFERROR(SUMIF(Di_Cho!$D:$D, A' + rNum + ', Di_Cho!$E:$E) / ' +
        'IF(OR(LOWER(D' + rNum + ')="g",LOWER(D' + rNum + ')="gr",LOWER(D' + rNum + ')="ml"), ' +
        'SUMIF(Di_Cho!$D:$D, A' + rNum + ', Di_Cho!$H:$H)/1000, ' +
        'SUMIF(Di_Cho!$D:$D, A' + rNum + ', Di_Cho!$H:$H)), 0)';
      var stockFormula =
        '=SUMIF(Di_Cho!$D:$D, A' + rNum + ', Di_Cho!$H:$H) ' +
        '- SUMIF(Huy_Do!$C:$C, A' + rNum + ', Huy_Do!$D:$D) ' +
        '+ SUMIF(Ton_Kho!$B:$B, A' + rNum + ', Ton_Kho!$D:$D)';
      sh.getRange(rNum, 1, 1, 7).setValues([[
        seeds[i][0], seeds[i][1], seeds[i][2], seeds[i][3], seeds[i][4],
        unitPriceFormula, stockFormula
      ]]);
    }
    sh.getRange("E2:E200").setNumberFormat("0.0%");
    sh.getRange("F2:F200").setNumberFormat('#,##0"đ"');
    sh.getRange("G2:G200").setNumberFormat("#,##0.##");
  }
}

function setupTonKhoSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.INVENTORY);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = ["Ngày kiểm kê", "Tên chuẩn", "Đơn vị", "Điều chỉnh (+/-)", "Tồn thực tế", "Ghi chú"];
    styleHeaderRow_(sh, headers, [115, 175, 80, 120, 110, 230]);
    sh.getRange("D2:E2000").setNumberFormat("#,##0.##");
  }
}

function setupHuyDoSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.WASTE);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = [
      "Thời gian", "Ngày", "Tên chuẩn", "Lượng hủy",
      "Đơn vị", "Đơn giá", "Giá trị hủy (đ)", "Lý do"
    ];
    styleHeaderRow_(sh, headers, [130, 96, 175, 95, 70, 115, 125, 220]);
    sh.getRange("D2:D2000").setNumberFormat("#,##0.##");
    sh.getRange("F2:G2000").setNumberFormat('#,##0"đ"');
  }
}

function setupVanHanhSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.OPS);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = ["Ngày", "Số phút đi chợ & sơ chế", "Giờ quy đổi", "Ghi chú"];
    styleHeaderRow_(sh, headers, [105, 155, 95, 230, 30, 220, 130]);
    sh.getRange("C2:C2000").setNumberFormat("0.00");

    // Khối Tham số CFO cố định bên cột F:G để append dòng ở A:D không bao giờ làm lệch công thức
    sh.getRange("F1:G1").setValues([["THAM SỐ CFO MÂM CƠM", "GIÁ TRỊ"]])
      .setBackground("#15803D").setFontColor("#FFFFFF").setFontWeight("bold");
    var params = [
      ["Định phí tháng (đ)", 3000000],
      ["Công bếp quy đổi (đ/giờ)", 40000],
      ["Vốn chuẩn 150g (đ/suất)", 33800],
      ["Phụ phí vốn 200g (đ/suất)", 6200],
      ["Đá gel / túi nhiệt (đ/chuyến)", 6000]
    ];
    sh.getRange("F2:G6").setValues(params);
    sh.getRange("F2:F6").setBackground("#FAF6F0").setFontWeight("bold");
    sh.getRange("G2:G6").setNumberFormat('#,##0"đ"').setFontWeight("bold");
  }
}

function setupBaoCaoCFOSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.CFO);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    sh.getRange("A1:C1").merge()
      .setValue("MÂM CƠM — BÁO CÁO P&L 4 TẦNG & 7 CHỈ SỐ CFO SỐNG")
      .setBackground("#261F1B").setFontColor("#FFFFFF").setFontWeight("bold").setFontSize(12);
    sh.setRowHeight(1, 34);

    sh.getRange("A2").setValue("Lọc kỳ (YYYY-MM hoặc TOÀN BỘ):").setFontWeight("bold").setBackground("#FAF6F0");
    sh.getRange("B2").setValue("TOÀN BỘ").setFontWeight("bold").setBackground("#FEF3C7").setHorizontalAlignment("center");
    sh.getRange("C2").setValue("Đổi ô B2 sang VD 2026-12 để xem riêng tháng đó").setFontColor("#5C534E").setFontStyle("italic");

    // Crash-proof boolean mask for Sheets FILTER supporting both "TOÀN BỘ" and "YYYY-MM"
    var fOrder = 'ARRAYFORMULA((Don_Hang!$A$2:$A<>"") * ((($B$2="TOÀN BỘ") + (LEFT(TO_TEXT(Don_Hang!$B$2:$B),7)=$B$2)) > 0))';
    var fMarket = 'ARRAYFORMULA((Di_Cho!$A$2:$A<>"") * ((($B$2="TOÀN BỘ") + (LEFT(TO_TEXT(Di_Cho!$B$2:$B),7)=$B$2)) > 0))';
    var fWaste = 'ARRAYFORMULA((Huy_Do!$A$2:$A<>"") * ((($B$2="TOÀN BỘ") + (LEFT(TO_TEXT(Huy_Do!$B$2:$B),7)=$B$2)) > 0))';
    var fOps = 'ARRAYFORMULA((Van_Hanh!$A$2:$A<>"") * ((($B$2="TOÀN BỘ") + (LEFT(TO_TEXT(Van_Hanh!$A$2:$A),7)=$B$2)) > 0))';

    var rows = [
      ["", "", ""],
      ["CHỈ TIÊU QUY MÔ VẬN HÀNH", "GIÁ TRỊ", "GHI CHÚ"],
      ["Số đơn hàng đã thanh toán", '=IFERROR(ROWS(FILTER(Don_Hang!$A$2:$A, ' + fOrder + ')), 0)', "Đơn từ PayOS/SePay"],
      ["Khách mới (Đơn đầu tiên)", '=IFERROR(ROWS(FILTER(Don_Hang!$A$2:$A, (' + fOrder + ')*(Don_Hang!$C$2:$C="Khách mới"))), 0)', "Nhận quà miễn phí ship lần 1"],
      ["Tổng số suất ăn đã bán", '=IFERROR(SUM(FILTER(Don_Hang!$I$2:$I, ' + fOrder + ')), 0)', "Bao gồm suất 150g & 200g"],
      ["Tổng số chuyến giao hàng", '=IFERROR(SUM(FILTER(Don_Hang!$J$2:$J, ' + fOrder + ')), 0)', "Gói 4 bữa = 2 chuyến"],
      ["Tỷ lệ suất nâng cấp 200g thịt", '=IFERROR(SUM(FILTER(Don_Hang!$L$2:$L, ' + fOrder + ')) / MAX(1, B7), 0)', "Suất 200g / Tổng suất"],
      ["", "", ""],
      ["THÁC P&L 4 TẦNG (VNĐ)", "SỐ TIỀN / TỶ LỆ", "DIỄN GIẢI"],
      ["TẦNG 1 — Tiền gói (chuẩn 150g thịt)", '=IFERROR(SUM(FILTER(Don_Hang!$M$2:$M, ' + fOrder + ')), 0)', "Doanh thu món tiêu chuẩn"],
      ["TẦNG 1 — Phụ thu nâng 200g thịt", '=IFERROR(SUM(FILTER(Don_Hang!$N$2:$N, ' + fOrder + ')), 0)', "+15.000đ/người/bữa nâng cấp"],
      ["TẦNG 1 — Ship khách thanh toán", '=IFERROR(SUM(FILTER(Don_Hang!$O$2:$O, ' + fOrder + ')), 0)', "Đã trừ Quà đơn đầu"],
      ["TẦNG 1 — TỔNG DOANH THU THUẦN (Net Rev)", '=B12+B13+B14', "Tổng tiền thực thu về tài khoản"],
      ["TẦNG 2 — Giá vốn nguyên liệu ước tính (BOM)", '=IFERROR(SUM(FILTER(Don_Hang!$S$2:$S, ' + fOrder + ')), 0)', "Theo đơn giá suất trong Van_Hanh"],
      ["TẦNG 2 — Tiền chi đi chợ thực tế (Di_Cho)", '=IFERROR(SUM(FILTER(Di_Cho!$E$2:$E, ' + fMarket + ')), 0)', "Đối chiếu dòng tiền chi mua thô"],
      ["TẦNG 2 — LÃI GỘP MÓN (Gross Profit)", '=B15-B16', "Doanh thu − Giá vốn BOM"],
      ["TẦNG 2 — Biên Lãi Gộp GP %", '=IFERROR(B18/B15, 0)', "Mục tiêu >= 42%"],
      ["TẦNG 3 — Ship thực trả shipper", '=IFERROR(SUM(FILTER(Don_Hang!$R$2:$R, ' + fOrder + ')), 0)', "Điền bằng lệnh: ship <4 số> <tiền>"],
      ["TẦNG 3 — Trợ ship ròng (Ship thực − Ship thu)", '=B20-B14', "Chi phí tài trợ giao hàng"],
      ["TẦNG 3 — Túi giữ nhiệt & Đá gel", '=IFERROR(SUM(FILTER(Don_Hang!$T$2:$T, ' + fOrder + ')), 0)', "Theo Van_Hanh!G6 / chuyến"],
      ["TẦNG 3 — Giá trị hủy đồ hỏng (Huy_Do)", '=IFERROR(SUM(FILTER(Huy_Do!$G$2:$G, ' + fWaste + ')), 0)', "Thiệt hại rau/thịt bỏ đi"],
      ["TẦNG 3 — LÃI ĐÓNG GÓP TIỀN MẶT (CM)", '=B18-B20-B22-B23', "Tiền mặt còn lại trước định phí & công"],
      ["TẦNG 3 — Biên Lãi Đóng Góp CM %", '=IFERROR(B24/B15, 0)', "Mục tiêu >= 25%"],
      ["TẦNG 4 — Tổng giờ đi chợ & đứng bếp", '=IFERROR(SUM(FILTER(Van_Hanh!$C$2:$C, ' + fOps + ')), 0)', "Cập nhật bằng lệnh: gio 150p"],
      ["TẦNG 4 — Công bếp quy đổi", '=B26*Van_Hanh!$G$3', "Theo Van_Hanh!G3 / giờ"],
      ["TẦNG 4 — Định phí tháng cố định", '=Van_Hanh!$G$2', "Điện, nước, gas, dụng cụ, khấu hao"],
      ["TẦNG 4 — LÃI RÒNG CUỐI CÙNG (Net Profit)", '=B24-B27-B28', "CM − Công bếp − Định phí"],
      ["TẦNG 4 — Biên Lãi Ròng Net %", '=IFERROR(B29/B15, 0)', "Lợi nhuận kinh tế thực sự"],
      ["", "", ""],
      ["7 CHỈ SỐ CFO SỐNG CÒN", "GIÁ TRỊ", "NGƯỠNG AN TOÀN"],
      ["1. COGS % (Giá vốn / Doanh thu)", '=IFERROR(B16/B15, 0)', "<= 55% (Tối ưu <= 50%)"],
      ["2. CM % (Biên lãi đóng góp)", '=IFERROR(B24/B15, 0)', ">= 25%"],
      ["3. Net % (Biên lãi ròng)", '=IFERROR(B29/B15, 0)', ">= 10%"],
      ["4. Tỷ lệ Trợ Ship Ròng %", '=IFERROR(B21/B15, 0)', "<= 8% tổng doanh thu"],
      ["5. Tỷ lệ Hủy Đồ %", '=IFERROR(B23/B15, 0)', "<= 2% tổng doanh thu"],
      ["6. Thu nhập / 1 giờ đứng bếp", '=IFERROR((B24-B28)/B26, 0)', ">= 60.000đ/giờ"],
      ["7. Tiến độ Hòa vốn Tháng", '=B5 & " / " & IFERROR(CEILING(Van_Hanh!$G$2 / MAX(1, B24 / MAX(1, B5))), 0) & " đơn"', "Số đơn đạt CM bù định phí"]
    ];

    sh.getRange(3, 1, rows.length, 3).setValues(rows);

    // Styling section banners and formats
    [4, 11, 32].forEach(function(r) {
      sh.getRange(r, 1, 1, 3).setBackground("#F4EDE4").setFontWeight("bold").setFontColor("#261F1B");
    });
    [15, 18, 24, 29].forEach(function(r) {
      sh.getRange(r, 1, 1, 3).setBackground("#ECFDF3").setFontWeight("bold").setFontColor("#15803D");
    });

    sh.setColumnWidth(1, 300);
    sh.setColumnWidth(2, 175);
    sh.setColumnWidth(3, 270);

    // Number formats on Bao_Cao_CFO
    sh.getRange("B5:B8").setNumberFormat("#,##0");
    sh.getRange("B9").setNumberFormat("0.0%");
    [12, 13, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 27, 28, 29, 38].forEach(function(r) {
      sh.getRange("B" + r).setNumberFormat('#,##0"đ"');
    });
    [19, 25, 30, 33, 34, 35, 36, 37].forEach(function(r) {
      sh.getRange("B" + r).setNumberFormat("0.0%");
    });
    sh.getRange("B26").setNumberFormat("0.00\" giờ\"");
    sh.getRange("B5:B39").setFontWeight("bold").setHorizontalAlignment("right");
  }
}

/* ============================================================================
 * 2. NGUỒN 1 — WEB MÂM CƠM ORDER SYNC (IDEMPOTENT)
 * ============================================================================ */

function handleWebOrderSync_(payload) {
  var props = PropertiesService.getScriptProperties();
  var expectedSecret = String(props.getProperty("WEBHOOK_SECRET") || "").trim();
  var gotSecret = String(payload.secret || "").trim();
  if (!expectedSecret || gotSecret !== expectedSecret) {
    return { ok: false, error: "Invalid WEBHOOK_SECRET" };
  }

  var o = payload.order || {};
  var orderId = String(o.order_id || "").trim().toUpperCase();
  if (!orderId) return { ok: false, error: "Missing order_id" };

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAMES.ORDERS);
  if (!sh) {
    setupDonHangSheet_(ss);
    sh = ss.getSheetByName(SHEET_NAMES.ORDERS);
  }

  // Anti-duplicate by order_id in Col A
  var lastRow = sh.getLastRow();
  if (lastRow >= 2) {
    var existingIds = sh.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < existingIds.length; i++) {
      if (String(existingIds[i][0] || "").trim().toUpperCase() === orderId) {
        return { ok: true, duplicate: true, order_id: orderId };
      }
    }
  }

  var newRow = lastRow + 1;
  var paidAtDisplay = formatPaidAtVN_(o.paid_at);
  var firstFlag = o.is_first_order ? "Khách mới" : "Khách quen";
  var scheduleTxt = String(o.delivery_date || "") + (o.delivery_time ? (" (" + o.delivery_time + ")") : "");
  if (o.batch2_date) {
    scheduleTxt += " | Đợt 2: " + o.batch2_date + (o.batch2_time ? (" (" + o.batch2_time + ")") : "");
  }
  var defaultEstShip = (Number(o.ship_zone) === 2 ? 55000 : 28000) * (Number(o.trips) || 1);

  var rowVals = [[
    orderId,
    paidAtDisplay,
    firstFlag,
    String(o.traffic_source || "direct"),
    String(o.district || ""),
    Number(o.ship_zone) || 0,
    Number(o.people) || 1,
    Number(o.meals) || 3,
    Number(o.servings) || 1,
    Number(o.trips) || 1,
    Number(o.extra_meat_meals) || 0,
    Number(o.extra_meat_servings) || 0,
    Number(o.subtotal) || 0,
    Number(o.extra_meat_total) || 0,
    Number(o.customer_ship_fee) || 0,
    Number(o.first_order_discount) || 0,
    Number(o.total_amount) || 0,
    defaultEstShip, // R: Dự ước tạm ban đầu, Chủ Bếp ghi đè khi nhắn: ship <4 số> <tiền>
    '=I' + newRow + '*Van_Hanh!$G$4 + L' + newRow + '*Van_Hanh!$G$5',
    '=J' + newRow + '*Van_Hanh!$G$6',
    '=Q' + newRow + '-R' + newRow + '-S' + newRow + '-T' + newRow,
    scheduleTxt,
    String(o.dishes_summary || "")
  ]];

  sh.getRange(newRow, 1, 1, rowVals[0].length).setValues(rowVals);
  sh.getRange(newRow, 13, 1, 9).setNumberFormat('#,##0"đ"');
  SpreadsheetApp.flush();

  return { ok: true, row: newRow, order_id: orderId };
}

function formatPaidAtVN_(isoStr) {
  try {
    var d = isoStr ? new Date(isoStr) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    return Utilities.formatDate(d, "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm");
  } catch (e) {
    return String(isoStr || "").slice(0, 16);
  }
}

/* ============================================================================
 * 3. NGUỒN 2 — TELEGRAM FINANCE BOT
 * ============================================================================ */

function handleTelegramFinanceUpdate_(update) {
  var props = PropertiesService.getScriptProperties();
  var botToken = props.getProperty("TELEGRAM_BOT_TOKEN");
  var allowedChatId = String(props.getProperty("ALLOWED_CHAT_ID") || "").trim();
  if (!botToken || !allowedChatId) return;

  if (update.callback_query) {
    var cb = update.callback_query;
    var cbChatId = String(cb.message && cb.message.chat && cb.message.chat.id || "");
    if (cbChatId !== allowedChatId) {
      answerCallback_(botToken, cb.id, "⛔ Không có quyền truy cập.");
      return;
    }
    handleCallbackQuery_(botToken, cbChatId, cb);
    return;
  }

  var msg = update.message;
  if (!msg || !msg.chat || !msg.text) return;
  var chatId = String(msg.chat.id);
  if (chatId !== allowedChatId) {
    // Reject unauthorized chats strictly
    sendTelegram_(botToken, chatId, "⛔ Bot Tài Chính Mâm Cơm chỉ phục vụ tài khoản Chủ Bếp đã cấp phép.");
    return;
  }

  var text = String(msg.text || "").trim();
  var lower = stripDiacritics_(text).toLowerCase();

  if (lower === "/start" || lower === "/help" || lower === "help") {
    return sendTelegram_(botToken, chatId, buildHelpMessage_());
  }
  if (lower === "/baocao" || lower === "baocao") {
    return sendTelegram_(botToken, chatId, buildCfoReportMessage_(false));
  }
  if (lower === "/gemini" || lower === "gemini") {
    return sendTelegram_(botToken, chatId, buildCfoReportMessage_(true));
  }
  if (lower === "ton" || lower === "/ton") {
    return sendTelegram_(botToken, chatId, buildStockListMessage_());
  }
  if (lower.indexOf("mua ") === 0) {
    return handleMuaCommand_(botToken, chatId, text);
  }
  if (lower.indexOf("ship ") === 0) {
    return handleShipCommand_(botToken, chatId, text);
  }
  if (lower.indexOf("huy ") === 0) {
    return handleHuyCommand_(botToken, chatId, text);
  }
  if (lower.indexOf("gio ") === 0) {
    return handleGioCommand_(botToken, chatId, text);
  }

  sendTelegram_(botToken, chatId, "❓ Chưa nhận diện được lệnh. Nhắn <code>/help</code> để xem cú pháp 3 giây.");
}

function handleCallbackQuery_(botToken, chatId, cb) {
  var data = String(cb.data || "");
  var parts = data.split(":");
  var act = parts[0];
  var token = parts[1];
  var cache = CacheService.getScriptCache();
  var rawDraft = token ? cache.get(token) : null;
  var msgId = cb.message && cb.message.message_id;

  if (act === "cancel") {
    if (token) cache.remove(token);
    answerCallback_(botToken, cb.id, "Đã hủy thao tác.");
    if (msgId) editTelegram_(botToken, chatId, msgId, "❌ Đã hủy thao tác vừa rồi.");
    return;
  }

  if (!rawDraft) {
    answerCallback_(botToken, cb.id, "Phiếu xác nhận đã hết hạn (>10 phút), vui lòng nhắn lại.");
    return;
  }

  var draft = JSON.parse(rawDraft);
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  if (act === "save_mua") {
    var sh = ss.getSheetByName(SHEET_NAMES.MARKET);
    var rNum = sh.getLastRow() + 1;
    var nowTime = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm");
    var todayYmd = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd");
    sh.getRange(rNum, 1, 1, 11).setValues([[
      nowTime,
      todayYmd,
      draft.category || "Khác",
      draft.standardName,
      draft.cost,
      draft.buyQty,
      draft.unit,
      draft.actualQty,
      '=IF(F' + rNum + '>0, H' + rNum + '/F' + rNum + ', 0)',
      '=IF(H' + rNum + '<=0, 0, IF(OR(LOWER(G' + rNum + ')="g",LOWER(G' + rNum + ')="gr",LOWER(G' + rNum + ')="ml"), E' + rNum + '/(H' + rNum + '/1000), E' + rNum + '/H' + rNum + '))',
      draft.note || ""
    ]]);
    sh.getRange(rNum, 5).setNumberFormat('#,##0"đ"');
    sh.getRange(rNum, 6).setNumberFormat("#,##0.##");
    sh.getRange(rNum, 8).setNumberFormat("#,##0.##");
    sh.getRange(rNum, 9).setNumberFormat("0.0%");
    sh.getRange(rNum, 10).setNumberFormat('#,##0"đ"');
    SpreadsheetApp.flush();
    cache.remove(token);
    answerCallback_(botToken, cb.id, "✓ Đã lưu Di_Cho & cộng Ton_Kho!");
    if (msgId) {
      editTelegram_(botToken, chatId, msgId,
        "✅ <b>ĐÃ GHI SỔ ĐI CHỢ</b>\n" +
        "• Nguyên liệu: <b>" + escapeHtml_(draft.standardName) + "</b> (" + escapeHtml_(draft.category) + ")\n" +
        "• Chi phí: <b>" + fmtVnd_(draft.cost) + "</b>\n" +
        "• Lượng mua: " + draft.buyQty + draft.unit + " → Thực thu: <b>" + draft.actualQty + draft.unit + "</b> (Yield " + draft.yieldPctStr + "%)\n" +
        "• Đơn giá thực: <b>" + fmtVnd_(draft.unitPrice) + "/" + draft.unitLabel + "</b>"
      );
    }
    return;
  }

  if (act === "save_huy") {
    var shW = ss.getSheetByName(SHEET_NAMES.WASTE);
    var rW = shW.getLastRow() + 1;
    var nowT = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm");
    var todayW = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd");
    shW.getRange(rW, 1, 1, 8).setValues([[
      nowT,
      todayW,
      draft.standardName,
      draft.qty,
      draft.unit,
      '=IFERROR(VLOOKUP(C' + rW + ', Danh_Muc_NL!$A:$G, 6, FALSE), 0)',
      '=IF(OR(LOWER(E' + rW + ')="g",LOWER(E' + rW + ')="gr",LOWER(E' + rW + ')="ml"), (D' + rW + '/1000)*F' + rW + ', D' + rW + '*F' + rW + ')',
      draft.reason || "Hủy đồ"
    ]]);
    shW.getRange(rW, 4).setNumberFormat("#,##0.##");
    shW.getRange(rW, 6, 1, 2).setNumberFormat('#,##0"đ"');
    SpreadsheetApp.flush();
    var wasteVal = Number(shW.getRange(rW, 7).getValue()) || 0;
    cache.remove(token);
    answerCallback_(botToken, cb.id, "✓ Đã ghi Huy_Do & trừ tồn kho!");
    if (msgId) {
      editTelegram_(botToken, chatId, msgId,
        "🗑️ <b>ĐÃ GHI NHẬN HỦY ĐỒ</b>\n" +
        "• Mặt hàng: <b>" + escapeHtml_(draft.standardName) + "</b>\n" +
        "• Khối lượng hủy: <b>" + draft.qty + draft.unit + "</b>\n" +
        "• Giá trị thiệt hại: <b>" + fmtVnd_(wasteVal) + "</b>\n" +
        "• Lý do: " + escapeHtml_(draft.reason || "Hỏng/dư")
      );
    }
  }
}

/* --- Command: mua <tên> <tiền> <lượng> [loc <thực thu>] --- */
function handleMuaCommand_(botToken, chatId, text) {
  var body = text.replace(/^mua\s+/i, "").trim();
  var locMatch = body.match(/\bloc\s+(\d+(?:[.,]\d+)?)\s*(kg|g|gr|gram|ml|l|lit|lít|cai|cái|qua|quả|bo|bộ|chai)?/i);
  var locQtyObj = locMatch ? normalizeQtyUnit_(locMatch[1], locMatch[2] || "g") : null;
  var mainStr = locMatch ? body.replace(locMatch[0], " ").replace(/\s+/g, " ").trim() : body;

  var tokens = mainStr.split(/\s+/);
  var moneyIdx = -1;
  var cost = 0;
  var buyQty = 0;
  var unit = "g";

  for (var i = 0; i < tokens.length; i++) {
    var parsedCost = parseMoneyToken_(tokens[i]);
    if (parsedCost !== null && moneyIdx === -1) {
      moneyIdx = i;
      cost = parsedCost;
      continue;
    }
    var parsedQty = parseQtyToken_(tokens[i]);
    if (parsedQty !== null) {
      buyQty = parsedQty.qty;
      unit = parsedQty.unit;
    }
  }

  // Item name = tokens not money and not qty
  var nameTokens = [];
  for (var j = 0; j < tokens.length; j++) {
    if (j === moneyIdx) continue;
    if (parseQtyToken_(tokens[j]) !== null) continue;
    nameTokens.push(tokens[j]);
  }
  var rawName = nameTokens.join(" ").trim();
  if (!rawName || cost <= 0 || buyQty <= 0) {
    return sendTelegram_(botToken, chatId,
      "⚠️ Cú pháp: <code>mua &lt;tên&gt; &lt;tiền&gt; &lt;lượng&gt; [loc &lt;lượng thực thu&gt;]</code>\n" +
      "VD: <code>mua ba chi 56k 410g</code> hoặc <code>mua ga 51k 536g loc 446g</code>"
    );
  }

  var matched = matchCatalogItem_(rawName);
  var stdName = matched ? matched.name : capitalizeWords_(rawName);
  var category = matched ? matched.category : "Khác";
  var actualQty = locQtyObj ? locQtyObj.qty : buyQty;
  var yieldPct = buyQty > 0 ? Math.round((actualQty / buyQty) * 1000) / 10 : 100;
  var unitPrice = (unit === "g" || unit === "ml")
    ? (actualQty > 0 ? Math.round(cost / (actualQty / 1000)) : 0)
    : (actualQty > 0 ? Math.round(cost / actualQty) : 0);
  var unitLabel = unit === "g" ? "kg" : (unit === "ml" ? "lít" : unit);

  var draftToken = "m_" + Utilities.getUuid().slice(0, 12);
  CacheService.getScriptCache().put(draftToken, JSON.stringify({
    standardName: stdName,
    category: category,
    cost: cost,
    buyQty: buyQty,
    unit: unit,
    actualQty: actualQty,
    yieldPctStr: yieldPct.toFixed(1),
    unitPrice: unitPrice,
    unitLabel: unitLabel,
    note: matched ? "" : ("Chưa có trong Danh_Muc_NL (" + rawName + ")")
  }), CACHE_TTL_SEC);

  var preview =
    "🛒 <b>XÁC NHẬN GHI SỔ ĐI CHỢ</b>\n" +
    "• Mặt hàng chuẩn: <b>" + escapeHtml_(stdName) + "</b> (" + escapeHtml_(category) + ")\n" +
    "• Tiền chi: <b>" + fmtVnd_(cost) + "</b>\n" +
    "• Lượng mua: <b>" + buyQty + unit + "</b> → Thực thu: <b>" + actualQty + unit + "</b> (Yield <b>" + yieldPct.toFixed(1) + "%</b>)\n" +
    "• Đơn giá thực: <b>" + fmtVnd_(unitPrice) + "/" + unitLabel + "</b>";

  sendTelegram_(botToken, chatId, preview, {
    inline_keyboard: [[
      { text: "✅ Lưu", callback_data: "save_mua:" + draftToken },
      { text: "❌ Hủy", callback_data: "cancel:" + draftToken }
    ]]
  });
}

/* --- Command: ship <mã đơn hoặc 4 số cuối> <tiền> --- */
function handleShipCommand_(botToken, chatId, text) {
  var m = text.match(/^ship\s+([A-Za-z0-9]+)\s+(\S+)/i);
  if (!m) {
    return sendTelegram_(botToken, chatId, "⚠️ Cú pháp: <code>ship 2412 55k</code> (nhập 4 số cuối hoặc đủ mã đơn)");
  }
  var orderQuery = m[1].trim().toUpperCase();
  var shipFee = parseMoneyToken_(m[2].trim());
  if (shipFee === null || shipFee < 0) {
    return sendTelegram_(botToken, chatId, "⚠️ Số tiền ship không hợp lệ (VD: <code>55k</code> hoặc <code>55000</code>).");
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAMES.ORDERS);
  if (!sh || sh.getLastRow() < 2) {
    return sendTelegram_(botToken, chatId, "⚠️ Tab Don_Hang chưa có đơn nào.");
  }

  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 23).getValues();
  var matches = [];
  for (var i = vals.length - 1; i >= 0; i--) {
    var oid = String(vals[i][0] || "").trim().toUpperCase();
    if (!oid) continue;
    if (oid === orderQuery || oid.slice(-orderQuery.length) === orderQuery) {
      matches.push({ rowNum: i + 2, id: oid, total: Number(vals[i][16]) || 0 });
      if (oid === orderQuery) { matches = [matches[matches.length - 1]]; break; }
    }
  }

  if (!matches.length) {
    return sendTelegram_(botToken, chatId, "⚠️ Không tìm thấy đơn khớp <code>" + escapeHtml_(orderQuery) + "</code> trong Don_Hang.");
  }
  if (matches.length > 1) {
    return sendTelegram_(botToken, chatId,
      "⚠️ Có " + matches.length + " đơn cùng đuôi <code>" + escapeHtml_(orderQuery) + "</code>: " +
      matches.map(function(x) { return "<code>" + x.id + "</code>"; }).join(", ") + ". Vui lòng nhập đầy đủ mã đơn."
    );
  }

  var hit = matches[0];
  sh.getRange(hit.rowNum, 18).setValue(shipFee).setNumberFormat('#,##0"đ"'); // Col R: Ship thực trả
  SpreadsheetApp.flush();
  var realCm = Number(sh.getRange(hit.rowNum, 21).getValue()) || 0; // Col U: Lãi đóng góp CM
  var custShip = Number(sh.getRange(hit.rowNum, 15).getValue()) || 0;
  var totalRev = Number(sh.getRange(hit.rowNum, 17).getValue()) || 0;
  var cmPct = totalRev > 0 ? ((realCm / totalRev) * 100).toFixed(1) : "0.0";

  sendTelegram_(botToken, chatId,
    "🚚 <b>ĐÃ CẬP NHẬT SHIP THỰC TRẢ</b>\n" +
    "• Mã đơn: <code>" + escapeHtml_(hit.id) + "</code>\n" +
    "• Khách trả ship: " + fmtVnd_(custShip) + " · Ship thực trả: <b>" + fmtVnd_(shipFee) + "</b>\n" +
    "• Tổng thu đơn: " + fmtVnd_(totalRev) + "\n" +
    "💵 <b>Lãi đóng góp tiền mặt thực: " + (realCm >= 0 ? "+" : "") + fmtVnd_(realCm) + " (" + cmPct + "%)</b>"
  );
}

/* --- Command: huy <tên> <lượng> [lý do] --- */
function handleHuyCommand_(botToken, chatId, text) {
  var body = text.replace(/^huy\s+/i, "").trim();
  var tokens = body.split(/\s+/);
  var qtyIdx = -1;
  var qtyObj = null;
  for (var i = 0; i < tokens.length; i++) {
    var parsed = parseQtyToken_(tokens[i]);
    if (parsed !== null) {
      qtyIdx = i;
      qtyObj = parsed;
      break;
    }
  }
  if (!qtyObj || qtyIdx === 0) {
    return sendTelegram_(botToken, chatId, "⚠️ Cú pháp: <code>huy &lt;tên&gt; &lt;lượng&gt; [lý do]</code>\nVD: <code>huy rau muong 200g heo</code>");
  }
  var rawName = tokens.slice(0, qtyIdx).join(" ").trim();
  var reason = tokens.slice(qtyIdx + 1).join(" ").trim() || "Hỏng/dư";
  var matched = matchCatalogItem_(rawName);
  var stdName = matched ? matched.name : capitalizeWords_(rawName);

  var draftToken = "h_" + Utilities.getUuid().slice(0, 12);
  CacheService.getScriptCache().put(draftToken, JSON.stringify({
    standardName: stdName,
    qty: qtyObj.qty,
    unit: qtyObj.unit,
    reason: reason
  }), CACHE_TTL_SEC);

  sendTelegram_(botToken, chatId,
    "🗑️ <b>XÁC NHẬN HỦY ĐỒ</b>\n" +
    "• Mặt hàng: <b>" + escapeHtml_(stdName) + "</b>\n" +
    "• Lượng hủy: <b>" + qtyObj.qty + qtyObj.unit + "</b>\n" +
    "• Lý do: " + escapeHtml_(reason) + "\n" +
    "<i>(Tiền hủy tự tính theo đơn giá bình quân trên Danh_Muc_NL)</i>",
    {
      inline_keyboard: [[
        { text: "✅ Lưu", callback_data: "save_huy:" + draftToken },
        { text: "❌ Hủy", callback_data: "cancel:" + draftToken }
      ]]
    }
  );
}

/* --- Command: gio <150p | 2.5h> --- */
function handleGioCommand_(botToken, chatId, text) {
  var m = text.match(/^gio\s+(\d+(?:[.,]\d+)?)\s*(p|phut|phút|m|h|gio|giờ)?(?:\s+(.*))?$/i);
  if (!m) {
    return sendTelegram_(botToken, chatId, "⚠️ Cú pháp: <code>gio 150p</code> hoặc <code>gio 2.5h</code>");
  }
  var num = parseFloat(m[1].replace(",", "."));
  var u = stripDiacritics_(m[2] || "p").toLowerCase();
  var minutes = (u === "h" || u === "gio") ? Math.round(num * 60) : Math.round(num);
  if (!isFinite(minutes) || minutes <= 0) {
    return sendTelegram_(botToken, chatId, "⚠️ Số phút/giờ không hợp lệ.");
  }
  var note = (m[3] || "Đi chợ & sơ chế").trim();

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAMES.OPS);
  var rNum = sh.getLastRow() + 1;
  var todayYmd = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd");
  sh.getRange(rNum, 1, 1, 4).setValues([[
    todayYmd,
    minutes,
    '=IF(ISNUMBER(B' + rNum + '), ROUND(B' + rNum + '/60, 2), 0)',
    note
  ]]);
  sh.getRange(rNum, 3).setNumberFormat("0.00");
  SpreadsheetApp.flush();

  var hrs = (minutes / 60).toFixed(2);
  var wageRate = Number(sh.getRange("G3").getValue()) || 40000;
  var laborCost = Math.round((minutes / 60) * wageRate);

  sendTelegram_(botToken, chatId,
    "⏱️ <b>ĐÃ CHỐT GIỜ VẬN HÀNH BẾP</b>\n" +
    "• Ngày: " + todayYmd + "\n" +
    "• Thời lượng: <b>" + minutes + " phút</b> (" + hrs + " giờ)\n" +
    "• Công bếp quy đổi (" + fmtVnd_(wageRate) + "/h): <b>" + fmtVnd_(laborCost) + "</b>"
  );
}

/* --- Command: ton --- */
function buildStockListMessage_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAMES.CATALOG);
  if (!sh || sh.getLastRow() < 2) return "⚠️ Danh_Muc_NL chưa có dữ liệu.";
  SpreadsheetApp.flush();
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues();
  var activeLines = [];
  var totalVal = 0;

  for (var i = 0; i < rows.length; i++) {
    var name = String(rows[i][0] || "").trim();
    var unit = String(rows[i][3] || "").trim();
    var unitPrice = Number(rows[i][5]) || 0;
    var stock = Number(rows[i][6]) || 0;
    if (!name || stock <= 0) continue;
    var val = (unit === "g" || unit === "ml") ? Math.round((stock / 1000) * unitPrice) : Math.round(stock * unitPrice);
    totalVal += val;
    activeLines.push("• " + escapeHtml_(name) + ": <b>" + Math.round(stock) + unit + "</b>" + (val > 0 ? (" (~" + fmtVnd_(val) + ")") : ""));
  }

  if (!activeLines.length) {
    return "📦 <b>TỒN KHO HIỆN TẠI: 0đ</b>\nTủ mát đang trống — chưa có nhập kho nào dương trong Di_Cho.";
  }
  return "📦 <b>TỒN KHO HIỆN TẠI TRONG TỦ MÁT</b>\n" +
    activeLines.join("\n") +
    "\n───────────────\n💰 <b>Tổng giá trị tồn ước tính: " + fmtVnd_(totalVal) + "</b>";
}

/* --- Commands: /baocao & /gemini --- */
function buildCfoReportMessage_(forGemini) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cfo = ss.getSheetByName(SHEET_NAMES.CFO);
  if (!cfo) return "⚠️ Chưa chạy initMamComFinanceSheets().";
  SpreadsheetApp.flush();

  var period = String(cfo.getRange("B2").getDisplayValue() || "TOÀN BỘ");
  var v = function(cell) { return Number(cfo.getRange(cell).getValue()) || 0; };
  var d = function(cell) { return String(cfo.getRange(cell).getDisplayValue() || ""); };

  if (forGemini) {
    // Zero-PII Markdown block ready to paste directly into Gemini
    var ordersSh = ss.getSheetByName(SHEET_NAMES.ORDERS);
    var srcMix = {};
    var zoneMix = { z1: 0, z2: 0 };
    if (ordersSh && ordersSh.getLastRow() >= 2) {
      var oRows = ordersSh.getRange(2, 1, ordersSh.getLastRow() - 1, 17).getValues();
      for (var i = 0; i < oRows.length; i++) {
        var sName = String(oRows[i][3] || "direct");
        srcMix[sName] = (srcMix[sName] || 0) + 1;
        if (Number(oRows[i][5]) === 1) zoneMix.z1++;
        else if (Number(oRows[i][5]) === 2) zoneMix.z2++;
      }
    }
    var md = [
      "```markdown",
      "# MÂM CƠM — SNAPSHOT TÀI CHÍNH (ZERO-PII)",
      "- Kỳ báo cáo: " + period,
      "- Quy mô: " + v("B5") + " đơn (" + v("B6") + " khách mới) · " + v("B7") + " suất · " + v("B8") + " chuyến · Tỷ lệ 200g: " + d("B9"),
      "- Phân bổ vùng: Vùng 1 = " + zoneMix.z1 + " đơn | Vùng 2 = " + zoneMix.z2 + " đơn",
      "- Kênh đơn: " + JSON.stringify(srcMix),
      "## Thác P&L 4 Tầng",
      "- Doanh thu thuần: " + d("B15") + " (Gói: " + d("B12") + " | 200g: " + d("B13") + " | Ship thu: " + d("B14") + ")",
      "- Lãi Gộp (GP): " + d("B18") + " (" + d("B19") + ") | Chi chợ thực: " + d("B17"),
      "- Lãi Đóng Góp CM: " + d("B24") + " (" + d("B25") + ") | Ship thực: " + d("B20") + " | Đá gel: " + d("B22") + " | Hủy: " + d("B23"),
      "- Lãi Ròng (Net): " + d("B29") + " (" + d("B30") + ") | Giờ bếp: " + d("B26") + " | Định phí: " + d("B28"),
      "## 7 Chỉ Số CFO",
      "- COGS%: " + d("B33") + " | CM%: " + d("B34") + " | Net%: " + d("B35"),
      "- Trợ ship ròng%: " + d("B36") + " | Hủy đồ%: " + d("B37") + " | Thu nhập/giờ: " + d("B38") + " | Hòa vốn: " + d("B39"),
      "Hãy phân tích điểm nghẽn biên lãi và đề xuất hành động tuần tới.",
      "```"
    ].join("\n");
    return md;
  }

  return [
    "📊 <b>BÁO CÁO P&amp;L CFO MÂM CƠM (" + escapeHtml_(period) + ")</b>",
    "• Quy mô: <b>" + v("B5") + " đơn</b> (" + v("B6") + " mới) · " + v("B7") + " suất · 200g: <b>" + escapeHtml_(d("B9")) + "</b>",
    "───────────────",
    "1️⃣ <b>Doanh thu thuần: " + escapeHtml_(d("B15")) + "</b>",
    "   <i>(Gói: " + escapeHtml_(d("B12")) + " · 200g: " + escapeHtml_(d("B13")) + " · Ship thu: " + escapeHtml_(d("B14")) + ")</i>",
    "2️⃣ <b>Lãi Gộp (GP): " + escapeHtml_(d("B18")) + " (" + escapeHtml_(d("B19")) + ")</b>",
    "   <i>(Chi đi chợ thực tế: " + escapeHtml_(d("B17")) + ")</i>",
    "3️⃣ <b>Lãi Đóng Góp CM: " + escapeHtml_(d("B24")) + " (" + escapeHtml_(d("B25")) + ")</b>",
    "   <i>(Ship thực: " + escapeHtml_(d("B20")) + " · Đá gel: " + escapeHtml_(d("B22")) + " · Hủy: " + escapeHtml_(d("B23")) + ")</i>",
    "4️⃣ <b>Lãi Ròng (Net): " + escapeHtml_(d("B29")) + " (" + escapeHtml_(d("B30")) + ")</b>",
    "───────────────",
    "📈 <b>7 CHỈ SỐ CFO:</b>",
    "• COGS: <b>" + escapeHtml_(d("B33")) + "</b> · CM: <b>" + escapeHtml_(d("B34")) + "</b> · Net: <b>" + escapeHtml_(d("B35")) + "</b>",
    "• Trợ ship ròng: <b>" + escapeHtml_(d("B36")) + "</b> · Hủy đồ: <b>" + escapeHtml_(d("B37")) + "</b>",
    "• Thu nhập/giờ bếp: <b>" + escapeHtml_(d("B38")) + "</b>",
    "• Hòa vốn tháng: <b>" + escapeHtml_(d("B39")) + "</b>"
  ].join("\n");
}

function buildHelpMessage_() {
  return [
    "🧾 <b>TRỢ LÝ TÀI CHÍNH MÂM CƠM — CÚ PHÁP 3 GIÂY</b>",
    "• <code>mua ba chi 56k 410g</code> — Ghi sổ đi chợ &amp; cộng tồn kho",
    "• <code>mua ga 51k 536g loc 446g</code> — Tự tính Yield % &amp; đơn giá lọc",
    "• <code>ship 2412 55k</code> — Điền ship thực cho đơn đuôi 2412 &amp; xem lãi CM",
    "• <code>huy rau muong 200g heo</code> — Ghi hủy đồ &amp; trừ tồn kho",
    "• <code>gio 150p</code> <i>(hoặc 2.5h)</i> — Chốt giờ đứng bếp",
    "• <code>ton</code> — Xem tồn kho tủ mát hiện tại",
    "• <code>/baocao</code> — Xem Thác P&amp;L 4 tầng + 7 chỉ số CFO",
    "• <code>/gemini</code> — Xuất snapshot Zero-PII dán vào Gemini"
  ].join("\n");
}

/* ============================================================================
 * 4. PARSERS & TELEGRAM HTTP UTILITIES
 * ============================================================================ */

function matchCatalogItem_(rawQuery) {
  var q = stripDiacritics_(rawQuery).toLowerCase().trim();
  if (!q) return null;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAMES.CATALOG);
  if (!sh || sh.getLastRow() < 2) return null;
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();

  var bestMatch = null;
  var bestScore = 0;

  for (var i = 0; i < rows.length; i++) {
    var stdName = String(rows[i][0] || "").trim();
    var category = String(rows[i][1] || "Khác").trim();
    var aliasesRaw = String(rows[i][2] || "");
    if (!stdName) continue;

    var candList = [stdName].concat(aliasesRaw.split(/[,;]+/));
    for (var j = 0; j < candList.length; j++) {
      var cand = stripDiacritics_(candList[j]).toLowerCase().trim();
      if (!cand) continue;
      if (cand === q) {
        return { name: stdName, category: category, unit: String(rows[i][3] || "g") };
      }
      if (q.indexOf(cand) !== -1 || cand.indexOf(q) !== -1) {
        var score = Math.min(cand.length, q.length);
        if (score > bestScore) {
          bestScore = score;
          bestMatch = { name: stdName, category: category, unit: String(rows[i][3] || "g") };
        }
      }
    }
  }
  return bestMatch;
}

function parseMoneyToken_(tok) {
  var s = stripDiacritics_(String(tok || "")).toLowerCase().replace(/,/g, ".").trim();
  var m = s.match(/^(\d+(?:\.\d+)?)(k|nghin|tr|trieu|d|dong)?$/);
  if (!m) return null;
  var num = parseFloat(m[1]);
  var suf = m[2] || "";
  if (suf === "k" || suf === "nghin") return Math.round(num * 1000);
  if (suf === "tr" || suf === "trieu") return Math.round(num * 1000000);
  if (suf === "d" || suf === "dong") return Math.round(num);
  // Plain integer >= 1000 is treated as money when no weight suffix
  if (!suf && num >= 1000) return Math.round(num);
  return null;
}

function parseQtyToken_(tok) {
  var s = stripDiacritics_(String(tok || "")).toLowerCase().replace(/,/g, ".").trim();
  var m = s.match(/^(\d+(?:\.\d+)?)(kg|g|gr|gram|ml|l|lit|cai|qua|bo|chai|goi)$/);
  if (!m) return null;
  return normalizeQtyUnit_(m[1], m[2]);
}

function normalizeQtyUnit_(rawNum, rawUnit) {
  var num = parseFloat(String(rawNum).replace(",", ".")) || 0;
  var u = stripDiacritics_(String(rawUnit || "g")).toLowerCase().trim();
  if (u === "kg") return { qty: Math.round(num * 1000), unit: "g" };
  if (u === "l" || u === "lit") return { qty: Math.round(num * 1000), unit: "ml" };
  if (u === "gr" || u === "gram" || u === "g") return { qty: num, unit: "g" };
  if (u === "cai") return { qty: num, unit: "cái" };
  if (u === "qua") return { qty: num, unit: "quả" };
  if (u === "bo") return { qty: num, unit: "bộ" };
  if (u === "goi") return { qty: num, unit: "gói" };
  return { qty: num, unit: u };
}

function stripDiacritics_(str) {
  return String(str || "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function capitalizeWords_(str) {
  return String(str || "").trim().replace(/\S+/g, function(w) {
    return w.charAt(0).toUpperCase() + w.slice(1);
  });
}

function fmtVnd_(n) {
  return Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "đ";
}

function escapeHtml_(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function jsonOutput_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function sendTelegram_(token, chatId, text, replyMarkup) {
  var body = {
    chat_id: chatId,
    text: text,
    parse_mode: "HTML"
  };
  if (replyMarkup) body.reply_markup = replyMarkup;
  UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
}

function editTelegram_(token, chatId, msgId, text) {
  UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/editMessageText", {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify({
      chat_id: chatId,
      message_id: msgId,
      text: text,
      parse_mode: "HTML"
    }),
    muteHttpExceptions: true
  });
}

function answerCallback_(token, cbId, text) {
  UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/answerCallbackQuery", {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify({ callback_query_id: cbId, text: text }),
    muteHttpExceptions: true
  });
}
