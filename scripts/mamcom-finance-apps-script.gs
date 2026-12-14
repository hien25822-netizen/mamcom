/**
 * MÂM CƠM — HỆ THỐNG ĐỊNH LƯỢNG THẬT, TRACKING ĐI CHỢ & BOT TELEGRAM VẬN HÀNH + TÀI CHÍNH
 * 0 Vercel Serverless Functions · Khớp 100% 6 sheet riêng + Sấu Master_Mealkit + Hóa đơn thật Trang tính11
 *
 * HƯỚNG DẪN CÀI ĐẶT NHANH:
 * 1. Trong Google Sheets ("Định lượng Mâm Cơm") -> Tiện ích mở rộng -> Apps Script -> Dán toàn bộ file này & Lưu.
 * 2. Project Settings -> Script Properties, thêm:
 *    - TELEGRAM_BOT_TOKEN : Token bot Telegram riêng từ @BotFather
 *    - ALLOWED_CHAT_ID    : Chat ID Telegram của Chủ Bếp
 *    - WEBHOOK_SECRET     : Chuỗi bí mật khớp với GOOGLE_SHEETS_WEBHOOK_SECRET trên Vercel
 * 3. Chọn hàm `initMamComOpsSheets` -> Chạy (Run) 1 lần.
 *    (An toàn 100%: KHÔNG xóa hay ghi đè `Trang tính11` hoặc bất kỳ tab cũ nào!)
 * 4. Triển khai (Deploy) -> Web app -> Execute as: Me -> Who has access: Anyone -> Copy URL.
 * 5. Thêm WEB_APP_URL = <URL vừa copy> vào Script Properties, rồi chạy `setTelegramWebhook`.
 */

var SHEET_NAMES = {
  RECIPES: "1_Cong_Thuc",
  PRICES: "2_Gia_Thuc_Te",
  TRACKING: "3_Tracking_Di_Cho",
  ORDERS: "4_Don_&_COGS",
  CFO: "5_Bao_Cao_CFO"
};

var CACHE_TTL_SEC = 600;
var SPOON_TO_ML = 5;

var DISTRICT_ROUTES = {
  z1: { code: "Tuyến 1", label: "Tuyến 1 (Trung tâm)", districts: ["hai ba trung", "hoan kiem", "dong da", "ba dinh", "hoang mai"] },
  z2: { code: "Tuyến 2", label: "Tuyến 2 (Cầu Giấy · Tây Hồ · TX)", districts: ["cau giay", "thanh xuan", "tay ho"] },
  z3: { code: "Tuyến 3", label: "Tuyến 3 (Long Biên · Gia Lâm)", districts: ["long bien", "gia lam"] },
  z4: { code: "Tuyến 4", label: "Tuyến 4 (Hà Đông · Từ Liêm · Xa)", districts: ["ha dong", "nam tu liem", "bac tu liem", "thanh tri", "hoai duc", "dong anh"] }
};

/**
 * 6 CÔNG THỨC THẬT — LẤY 100% CÁCH CHIA TÚI TỪ 6 SHEET RIÊNG
 * Sấu (MC01 & MC06): 2 / 2 / 3 / 3 Quả (Master_Mealkit)
 * MC04: Rau dền (100/200/300/400g) trong Túi chân không to; Má đùi gà trong Túi thực phẩm
 * Túi chân không bé (sheet 4) chuẩn hóa -> Túi chân không nhỏ
 */
function getRealRecipesCatalogSeed_() {
  return [
    {
      code: "MC01",
      name: "Thịt rang cháy cạnh & Canh rau muống dầm sấu",
      aliases: ["thit rang chay canh", "canh rau muong dam sau"],
      rows: [
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 1 - Thịt", item: "Thịt ba chỉ", isMainMeat: true, unit: "g", q: [150, 300, 450, 600] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Hành lá", isMainMeat: false, unit: "g", q: [15, 30, 45, 60] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Rau muống", isMainMeat: false, unit: "g", q: [100, 200, 300, 400] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Hành tím", isMainMeat: false, unit: "g", q: [10, 20, 30, 40] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Ớt", isMainMeat: false, unit: "Quả", q: [1, 2, 3, 4] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Sấu", isMainMeat: false, unit: "Quả", q: [2, 2, 3, 3] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gói rang thịt", item: "Nước mắm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gói rang thịt", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] }
      ]
    },
    {
      code: "MC02",
      name: "Thịt băm trứng rang hành & Canh rau cải",
      aliases: ["thit bam trung rang hanh", "canh rau cai"],
      rows: [
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 1 - Thịt", item: "Thịt băm", isMainMeat: true, unit: "g", q: [150, 300, 450, 600] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Hành lá", isMainMeat: false, unit: "g", q: [15, 30, 45, 60] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Rau cải", isMainMeat: false, unit: "g", q: [100, 200, 300, 400] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Hành tím", isMainMeat: false, unit: "g", q: [10, 20, 30, 40] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Ớt", isMainMeat: false, unit: "Quả", q: [1, 2, 3, 4] },
        { step: "Sáng", bagType: "Giấy báo", bagCode: "Gói 3 - Trứng", item: "Trứng", isMainMeat: false, unit: "Quả", q: [1, 2, 3, 4] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gia vị rang thịt", item: "Nước mắm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gia vị rang thịt", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] }
      ]
    },
    {
      code: "MC03",
      name: "Thịt viên sốt mắm tỏi & Canh bắp cải luộc",
      aliases: ["thit vien sot mam toi", "canh bap cai luoc"],
      rows: [
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 1 - Thịt", item: "Thịt băm", isMainMeat: true, unit: "g", q: [150, 300, 450, 600] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Bắp cải", isMainMeat: false, unit: "g", q: [150, 300, 450, 600] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Hành lá", isMainMeat: false, unit: "g", q: [10, 20, 30, 40] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Hành tím", isMainMeat: false, unit: "g", q: [10, 20, 30, 40] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Tỏi", isMainMeat: false, unit: "g", q: [15, 30, 45, 60] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gói ướp thịt", item: "Nước mắm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gói ướp thịt", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(2) Gói sốt thịt", item: "Nước mắm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(2) Gói sốt thịt", item: "Đường", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(2) Gói sốt thịt", item: "Tương ớt", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(2) Gói sốt thịt", item: "Nước lọc", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] }
      ]
    },
    {
      code: "MC04",
      name: "Gà chiên mắm & Canh rau dền",
      aliases: ["ga chien mam", "canh rau den", "canh chua thit bam", "ga chien mam canh chua thit bam"],
      rows: [
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 1 - Thịt gà", item: "Má đùi gà", isMainMeat: true, unit: "g", q: [150, 300, 450, 600] },
        { step: "Sáng", bagType: "Túi chân không to", bagCode: "Túi 2 - Rau dền & Gia vị tươi", item: "Tỏi", isMainMeat: false, unit: "g", q: [15, 30, 45, 60] },
        { step: "Sáng", bagType: "Túi chân không to", bagCode: "Túi 2 - Rau dền & Gia vị tươi", item: "Rau dền", isMainMeat: false, unit: "g", q: [100, 200, 300, 400] },
        { step: "Sáng", bagType: "Túi chân không to", bagCode: "Túi 2 - Rau dền & Gia vị tươi", item: "Ớt", isMainMeat: false, unit: "Quả", q: [1, 2, 3, 4] },
        { step: "Sáng", bagType: "Túi chân không to", bagCode: "Túi 2 - Rau dền & Gia vị tươi", item: "Hành tím", isMainMeat: false, unit: "g", q: [10, 20, 30, 40] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gói sốt gà", item: "Nước mắm", isMainMeat: false, unit: "thìa", q: [1.5, 2, 2.5, 3] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gói sốt gà", item: "Đường", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gói sốt gà", item: "Tương ớt", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(1) Gói sốt gà", item: "Nước lọc", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(2) Gói ướp thịt", item: "Gia vị (Bột canh)", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(2) Gói ướp thịt", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(3) Gói nêm canh", item: "Gia vị (Bột canh)", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(3) Gói nêm canh", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(3) Gói nêm canh", item: "Nước mắm", isMainMeat: false, unit: "thìa", q: [2, 2.5, 3, 3.5] }
      ]
    },
    {
      code: "MC05",
      name: "Gà xào nấm & Canh cải cúc thịt băm",
      aliases: ["ga xao nam", "canh cai cuc thit bam"],
      rows: [
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 1 - Thịt", item: "Má đùi gà", isMainMeat: true, unit: "g", q: [150, 300, 450, 600] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 1 - Thịt", item: "Thịt băm", isMainMeat: false, unit: "g", q: [20, 40, 60, 80] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Nấm", item: "Nấm hương tươi", isMainMeat: false, unit: "g", q: [20, 40, 60, 80] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Nấm", item: "Hành tím", isMainMeat: false, unit: "g", q: [10, 20, 30, 40] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Nấm", item: "Cải cúc ngọt", isMainMeat: false, unit: "g", q: [100, 200, 300, 400] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(1) Gói ướp gà", item: "Nước mắm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(1) Gói ướp gà", item: "Dầu hào", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(1) Gói ướp gà", item: "Đường", isMainMeat: false, unit: "thìa", q: [0.5, 1, 1.5, 2] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(1) Gói ướp gà", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói xào gà", item: "Xì dầu", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói xào gà", item: "Dầu hào", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói xào gà", item: "Tương ớt", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói xào gà", item: "Đường", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói xào gà", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(3) Gói ướp thịt", item: "Gia vị (Bột canh)", isMainMeat: false, unit: "thìa", q: [0.5, 1, 1.5, 2] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(3) Gói ướp thịt", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [0.5, 1, 1.5, 2] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(4) Gói nêm canh", item: "Gia vị (Bột canh)", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(4) Gói nêm canh", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không nhỏ", bagCode: "(4) Gói nêm canh", item: "Nước mắm", isMainMeat: false, unit: "thìa", q: [2, 2.5, 3, 3.5] }
      ]
    },
    {
      code: "MC06",
      name: "Gà om nấm & Rau muống xào tỏi",
      aliases: ["ga om nam", "rau muong xao toi"],
      rows: [
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 1 - Thịt & Nấm", item: "Má đùi gà", isMainMeat: true, unit: "g", q: [150, 300, 450, 600] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 1 - Thịt & Nấm", item: "Nấm hương tươi", isMainMeat: false, unit: "g", q: [40, 80, 120, 160] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Hành tím", isMainMeat: false, unit: "g", q: [10, 20, 30, 40] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Sấu", isMainMeat: false, unit: "Quả", q: [2, 2, 3, 3] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Tỏi", isMainMeat: false, unit: "g", q: [10, 20, 30, 40] },
        { step: "Sáng", bagType: "Túi thực phẩm", bagCode: "Túi 2 - Rau & Gia vị tươi", item: "Rau muống", isMainMeat: false, unit: "g", q: [100, 200, 300, 400] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(1) Gói ướp gà", item: "Nước tương", isMainMeat: false, unit: "thìa", q: [2, 2.5, 3, 3.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(1) Gói ướp gà", item: "Dầu hào", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(1) Gói ướp gà", item: "Hạt nêm", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(1) Gói ướp gà", item: "Đường", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói om nấm", item: "Nước tương", isMainMeat: false, unit: "thìa", q: [2, 2.5, 3, 3.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói om nấm", item: "Dầu hào", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói om nấm", item: "Tương ớt", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] },
        { step: "Tối", bagType: "Túi chân không to", bagCode: "(2) Gói om nấm", item: "Đường", isMainMeat: false, unit: "thìa", q: [1, 1.5, 2, 2.5] }
      ]
    }
  ];
}

function getMasterCatalogSeed_() {
  return [
    // Thịt & Trứng
    ["Thịt băm", "Thịt", "thit bam, nac bam, vai xay, thit nac vai xay, thịt băm", "g", "g", 1],
    ["Thịt ba chỉ", "Thịt", "thit ba chi, ba chi, ba chi heo, ba roi, thịt ba chỉ", "g", "g", 1],
    ["Má đùi gà", "Thịt", "ma dui ga, ga, ga ma dui, thit ga, má đùi gà", "g", "g", 1],
    ["Trứng", "Thịt", "trung, trung ga, trứng, trứng gà", "Quả", "Quả", 1],
    // Rau củ
    ["Cải cúc ngọt", "Rau củ", "cai cuc ngot, cai cuc, tan o, cải cúc ngọt", "g", "g", 1],
    ["Rau cải", "Rau củ", "rau cai, cai ngot, rau cải, cải ngọt", "g", "g", 1],
    ["Rau muống", "Rau củ", "rau muong, rau muong ngon, rau muống", "g", "g", 1],
    ["Rau dền", "Rau củ", "rau den, den do, rau dền", "g", "g", 1],
    ["Bắp cải", "Rau củ", "bap cai, bap cai trang, bắp cải", "g", "g", 1],
    ["Nấm hương tươi", "Rau củ", "nam huong tuoi, nam huong, nam dong co, nấm hương tươi", "g", "g", 1],
    // Gia vị tươi
    ["Hành lá", "Gia vị tươi", "hanh la, hanh hoa, hành lá", "g", "g", 1],
    ["Hành tím", "Gia vị tươi", "hanh tim, hanh kho, hành tím", "g", "g", 1],
    ["Tỏi", "Gia vị tươi", "toi, toi ta, tỏi", "g", "g", 1],
    ["Ớt", "Gia vị tươi", "ot, ot tuoi, ớt", "Quả", "Quả", 1],
    ["Sấu", "Gia vị tươi", "sau, qua sau, sấu", "Quả", "Quả", 1],
    // Gia vị khô & Sốt (1 thìa = 5ml; Nước lọc = 0đ cố định)
    ["Nước mắm", "Gia vị khô", "nuoc mam, mam, nước mắm", "ml", "thìa", 5],
    ["Hạt nêm", "Gia vị khô", "hat nem, hạt nêm", "ml", "thìa", 5],
    ["Đường", "Gia vị khô", "duong, duong cat, đường", "ml", "thìa", 5],
    ["Tương ớt", "Gia vị khô", "tuong ot, tương ớt", "ml", "thìa", 5],
    ["Gia vị (Bột canh)", "Gia vị khô", "gia vi, bot canh, bột canh", "ml", "thìa", 5],
    ["Dầu hào", "Gia vị khô", "dau hao, dầu hào", "ml", "thìa", 5],
    ["Xì dầu", "Gia vị khô", "xi dau, xì dầu", "ml", "thìa", 5],
    ["Nước tương", "Gia vị khô", "nuoc tuong, nước tương", "ml", "thìa", 5],
    ["Nước lọc", "Nước uống/Lọc", "nuoc loc, nước lọc", "ml", "thìa", 5],
    // 6 Vật tư & Bao bì đóng gói
    ["Túi thực phẩm", "Bao bì", "tui thuc pham, tui tp, túi thực phẩm", "cái", "cái", 1],
    ["Túi chân không to", "Bao bì", "tui ck to, tui chan khong to, túi chân không to", "cái", "cái", 1],
    ["Túi chân không nhỏ", "Bao bì", "tui ck nho, tui chan khong nho, tui chan khong be, túi chân không nhỏ", "cái", "cái", 1],
    ["Giấy báo", "Bao bì", "giay bao, giấy báo", "cái", "cái", 1],
    ["Tờ công thức & Tem", "Bao bì", "to cong thuc, tem, giay in, tờ công thức", "cái", "cái", 1],
    ["Túi giữ nhiệt & Đá gel", "Bao bì", "tui giu nhiet, da gel, túi giữ nhiệt", "bộ", "bộ", 1]
  ];
}

function getRealMarketInvoicesSeed_() {
  return [
    ["2026-12-12 08:00", "2026-12-12", "2026-12-12", "Mua", "Thịt", "Thịt băm", 50000, 484, 484, "g", "Hóa đơn thật Trang tính11"],
    ["2026-12-12 08:05", "2026-12-12", "2026-12-12", "Mua", "Thịt", "Thịt ba chỉ", 56000, 410, 410, "g", "Hóa đơn thật Trang tính11"],
    ["2026-12-12 08:10", "2026-12-12", "2026-12-12", "Mua", "Thịt", "Má đùi gà", 51000, 536, 446, "g", "Lọc xương (Yield 83.2%) - Trang tính11"],
    ["2026-12-12 08:15", "2026-12-12", "2026-12-12", "Mua", "Rau củ", "Cải cúc ngọt", 12000, 420, 420, "g", "Hóa đơn thật Trang tính11"],
    ["2026-12-12 08:20", "2026-12-12", "2026-12-12", "Mua", "Rau củ", "Rau muống", 8000, 400, 400, "g", "Hóa đơn thật Trang tính11"],
    ["2026-12-12 08:25", "2026-12-12", "2026-12-12", "Mua", "Gia vị tươi", "Tỏi", 5000, 100, 100, "g", "Hóa đơn thật Trang tính11"]
  ];
}

/**
 * KHỞI TẠO IDEMPOTENT 5 TAB CHUẨN VẬN HÀNH & TÀI CHÍNH MÂM CƠM
 * TUYỆT ĐỐI KHÔNG XÓA HAY GHI ĐÈ `Trang tính11` HOẶC CÁC TAB CŨ!
 */
function initMamComOpsSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  setupTrackingDiChoSheet_(ss);
  setupGiaThucTeSheet_(ss);
  setupCongThucSheet_(ss);
  setupDonCogsSheet_(ss);
  setupBaoCaoCfoSheet_(ss);
  SpreadsheetApp.flush();
  Logger.log("✓ Đã khởi tạo/kiểm tra idempotent 5 tab vận hành & tài chính Mâm Cơm (giữ nguyên Trang tính11).");
}

function initMamComFinanceSheets() {
  return initMamComOpsSheets();
}

function setTelegramWebhook() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty("TELEGRAM_BOT_TOKEN");
  var webAppUrl = props.getProperty("WEBHOOK_RELAY_URL") || props.getProperty("WEB_APP_URL");
  var secretToken = String(props.getProperty("WEBHOOK_SECRET") || "").trim();
  if (!token || !webAppUrl) {
    throw new Error("Thiếu TELEGRAM_BOT_TOKEN hoặc WEB_APP_URL trong Script Properties!");
  }
  var reqPayload = {
    url: webAppUrl,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true
  };
  if (secretToken) reqPayload.secret_token = secretToken;
  var res = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/setWebhook", {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(reqPayload),
    muteHttpExceptions: true
  });
  return res.getContentText();
}

/**
 * ENDPOINT READ (SYNC SANG /prep): Xác thực WEBHOOK_SECRET, trả JSON live từ 5 sheet
 */
function doGet(e) {
  try {
    var props = PropertiesService.getScriptProperties();
    var expectedSecret = String(props.getProperty("WEBHOOK_SECRET") || "").trim();
    var gotSecret = String((e && e.parameter && e.parameter.secret) || "").trim();
    if (!expectedSecret || gotSecret !== expectedSecret) {
      return jsonOutput_({ ok: false, status: 403, error: "Forbidden: Invalid WEBHOOK_SECRET" });
    }
    var payload = buildSyncSnapshotForPrep_();
    payload.ok = true;
    payload.status = 200;
    return jsonOutput_(payload);
  } catch (err) {
    return jsonOutput_({ ok: false, status: 500, error: String(err && err.message ? err.message : err) });
  }
}

function handleTelegramFastHelp_(msg) {
  var props = PropertiesService.getScriptProperties();
  var botToken = props.getProperty("TELEGRAM_BOT_TOKEN");
  var allowedChatId = String(props.getProperty("ALLOWED_CHAT_ID") || "").trim();
  if (!botToken || !allowedChatId || !msg || !msg.chat) return;
  var chatId = String(msg.chat.id);
  if (chatId !== allowedChatId) {
    sendTelegram_(botToken, chatId, "⛔ Bot Mâm Cơm chỉ phục vụ tài khoản Chủ Bếp đã cấp phép.");
    return;
  }
  sendTelegram_(botToken, chatId, buildHelpMessage_());
}

/**
 * ENDPOINT WRITE: Đồng bộ đơn thanh toán từ Web (PayOS) & Telegram Operations/Finance Bot
 * - Chống lặp update_id qua CacheService (TTL 6 tiếng) trước khi gửi tin nhắn
 * - Luôn trả ContentService.createTextOutput("OK") cho Telegram, chỉ releaseLock() khi lockAcquired === true
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  var lockAcquired = false;
  var isWebOrder = false;
  try {
    var rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    var payload = JSON.parse(rawBody);

    if (payload && payload.source === "mamcom_web_order") {
      isWebOrder = true;
      lockAcquired = lock.tryLock(25000);
      if (!lockAcquired) {
        return jsonOutput_({ ok: false, error: "Lock timeout" });
      }
      return jsonOutput_(handleWebOrderSync_(payload));
    }

    if (payload && (payload.message || payload.callback_query || payload.update_id !== undefined)) {
      if (payload.update_id !== undefined && payload.update_id !== null) {
        var cache = CacheService.getScriptCache();
        var dedupeKey = "tg_upd_" + String(payload.update_id);
        if (cache.get(dedupeKey)) {
          return ContentService.createTextOutput("OK");
        }
        cache.put(dedupeKey, "1", 21600);
      }

      if (payload.message && payload.message.text) {
        var fastLower = stripDiacritics_(String(payload.message.text || "").trim()).toLowerCase();
        if (fastLower === "/start" || fastLower === "/help" || fastLower === "help") {
          handleTelegramFastHelp_(payload.message);
          return ContentService.createTextOutput("OK");
        }
      }

      if (payload.message || payload.callback_query) {
        lockAcquired = lock.tryLock(25000);
        if (!lockAcquired) {
          console.error("doPost lock busy for update_id:", payload.update_id);
          return ContentService.createTextOutput("OK");
        }
        handleTelegramOpsUpdate_(payload);
      }
      return ContentService.createTextOutput("OK");
    }

    return ContentService.createTextOutput("OK");
  } catch (err) {
    console.error("doPost error:", err && err.stack ? err.stack : err);
    if (isWebOrder) {
      return jsonOutput_({ ok: false, error: String(err && err.message ? err.message : err) });
    }
    return ContentService.createTextOutput("OK");
  } finally {
    if (lockAcquired) {
      try { lock.releaseLock(); } catch (ignore) {}
    }
  }
}

/* ============================================================================
 * 1. SETUP 5 TAB SHEETS (IDEMPOTENT, KHÔNG BAO GIỜ XÓA DỮ LIỆU CŨ)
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
  sh.setRowHeight(1, 34);
  sh.setFrozenRows(1);
  if (colWidths) {
    for (var i = 0; i < colWidths.length; i++) {
      if (colWidths[i]) sh.setColumnWidth(i + 1, colWidths[i]);
    }
  }
}

function setupTrackingDiChoSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.TRACKING);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = [
      "Thời gian", "Ngày đi chợ", "Dành cho ngày giao", "Loại", "Nhóm",
      "Tên chuẩn", "Tiền đã trả (đ)", "Lượng mua thô", "Lượng thực thu (sau lọc)",
      "ĐVT dùng", "Yield % thật", "Đơn giá thực (/đv dùng)", "Ghi chú"
    ];
    styleHeaderRow_(sh, headers, [125, 100, 115, 76, 95, 165, 110, 100, 118, 76, 86, 120, 210]);

    var seedRows = getRealMarketInvoicesSeed_();
    var rowsToWrite = [];
    for (var i = 0; i < seedRows.length; i++) {
      var r = seedRows[i];
      var rn = i + 2;
      rowsToWrite.push([
        r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9],
        "=IF(H" + rn + ">0, I" + rn + "/H" + rn + ", 0)",
        "=IF(I" + rn + ">0, G" + rn + "/I" + rn + ", 0)",
        r[10]
      ]);
    }
    sh.getRange(2, 1, rowsToWrite.length, 13).setValues(rowsToWrite);
    sh.getRange("G2:G2000").setNumberFormat('#,##0"đ"');
    sh.getRange("H2:I2000").setNumberFormat("#,##0.##");
    sh.getRange("K2:K2000").setNumberFormat("0.0%");
    sh.getRange("L2:L2000").setNumberFormat('#,##0.##"đ"');

    // Khối Tổng Hợp Theo Ngày (O:W) — đặt bên cạnh bảng nhật ký chi tiết
    var sumHdr = [
      "Ngày giao", "Tổng chi đi chợ (đ)", "Chi Thịt (đ)", "Chi Rau & GV tươi (đ)",
      "Chi GV khô & Bao bì (đ)", "Tiền hủy hỏng (đ)", "Tổng thu đơn giao (đ)",
      "% Tiền chợ / Thu", "Ghi chú"
    ];
    sh.getRange("O1:W1").setValues([sumHdr])
      .setBackground("#15803D").setFontColor("#FFFFFF").setFontWeight("bold").setFontSize(10).setWrap(true);
    var sumDates = ["2026-12-12", formatDateVN_(new Date()), formatDateVN_(new Date(Date.now() + 86400000))];
    for (var j = 0; j < sumDates.length; j++) {
      writeDailyTrackingSummaryRow_(sh, j + 2, sumDates[j]);
    }
  }
}

function writeDailyTrackingSummaryRow_(sh, rowNum, ymd) {
  sh.getRange(rowNum, 15, 1, 9).setValues([[
    ymd,
    '=SUMIFS(G$2:G$2000, C$2:C$2000, O' + rowNum + ', D$2:D$2000, "Mua")',
    '=SUMIFS(G$2:G$2000, C$2:C$2000, O' + rowNum + ', D$2:D$2000, "Mua", E$2:E$2000, "Thịt")',
    '=SUMIFS(G$2:G$2000, C$2:C$2000, O' + rowNum + ', D$2:D$2000, "Mua", E$2:E$2000, "Rau củ")+SUMIFS(G$2:G$2000, C$2:C$2000, O' + rowNum + ', D$2:D$2000, "Mua", E$2:E$2000, "Gia vị tươi")',
    '=SUMIFS(G$2:G$2000, C$2:C$2000, O' + rowNum + ', D$2:D$2000, "Mua", E$2:E$2000, "Gia vị khô")+SUMIFS(G$2:G$2000, C$2:C$2000, O' + rowNum + ', D$2:D$2000, "Mua", E$2:E$2000, "Bao bì")',
    '=SUMIFS(G$2:G$2000, C$2:C$2000, O' + rowNum + ', D$2:D$2000, "Hủy")',
    '=SUMIFS(\'4_Don_&_COGS\'!$Q:$Q, \'4_Don_&_COGS\'!$V:$V, O' + rowNum + ', \'4_Don_&_COGS\'!$X:$X, "") + 0.5*SUMIFS(\'4_Don_&_COGS\'!$Q:$Q, \'4_Don_&_COGS\'!$V:$V, O' + rowNum + ', \'4_Don_&_COGS\'!$X:$X, "<>") + 0.5*SUMIFS(\'4_Don_&_COGS\'!$Q:$Q, \'4_Don_&_COGS\'!$X:$X, O' + rowNum + ')',
    '=IF(U' + rowNum + '>0, P' + rowNum + '/U' + rowNum + ', 0)',
    '=IF(P' + rowNum + '=0, "Chưa nhập hóa đơn chợ", IF(V' + rowNum + '>0.75, "⚠️ Chi chợ cao (>75% thu)", "✅ Ổn định"))'
  ]]);
  sh.getRange(rowNum, 16, 1, 6).setNumberFormat('#,##0"đ"');
  sh.getRange(rowNum, 22).setNumberFormat("0.0%");
}

function ensureDailyTrackingSummaryDate_(ss, ymd) {
  var sh = ss.getSheetByName(SHEET_NAMES.TRACKING);
  if (!sh || !ymd) return;
  var colO = sh.getRange("O2:O200").getValues();
  var emptyRow = -1;
  for (var i = 0; i < colO.length; i++) {
    var val = String(colO[i][0] || "").trim();
    if (val === ymd) return;
    if (!val && emptyRow === -1) {
      emptyRow = i + 2;
      break;
    }
  }
  if (emptyRow > 0) writeDailyTrackingSummaryRow_(sh, emptyRow, ymd);
}

function setupGiaThucTeSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.PRICES);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = [
      "Tên chuẩn", "Nhóm", "Aliases (nhắn Telegram)", "ĐVT kho/mua", "ĐVT công thức",
      "Hệ số quy đổi (kho/CT)", "Số lần mua thật", "Trạng thái giá", "Yield % TB thật",
      "Đơn giá thực BQ (/ĐVT CT)", "Đơn giá gần nhất (/ĐVT CT)", "Biến động giá %",
      "Tổng nhập thực thu", "Tồn kho hiện tại"
    ];
    styleHeaderRow_(sh, headers, [160, 100, 220, 82, 86, 86, 86, 120, 92, 125, 125, 95, 105, 105]);

    var items = getMasterCatalogSeed_();
    var rows = [];
    var tName = "'" + SHEET_NAMES.TRACKING + "'";
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var r = i + 2;
      rows.push([
        it[0], it[1], it[2], it[3], it[4], it[5],
        "=COUNTIFS(" + tName + "!$F$2:$F$2000, A" + r + ", " + tName + "!$D$2:$D$2000, \"Mua\")",
        "=IF(OR(B" + r + "=\"Nước uống/Lọc\", G" + r + ">=1), \"✅ Giá thật\", \"⏳ Thiếu hóa đơn\")",
        "=IF(G" + r + ">0, AVERAGEIFS(" + tName + "!$K$2:$K$2000, " + tName + "!$F$2:$F$2000, A" + r + ", " + tName + "!$D$2:$D$2000, \"Mua\"), 1)",
        "=IF(B" + r + "=\"Nước uống/Lọc\", 0, IF(SUMIFS(" + tName + "!$I$2:$I$2000, " + tName + "!$F$2:$F$2000, A" + r + ", " + tName + "!$D$2:$D$2000, \"Mua\")>0, (SUMIFS(" + tName + "!$G$2:$G$2000, " + tName + "!$F$2:$F$2000, A" + r + ", " + tName + "!$D$2:$D$2000, \"Mua\")/SUMIFS(" + tName + "!$I$2:$I$2000, " + tName + "!$F$2:$F$2000, A" + r + ", " + tName + "!$D$2:$D$2000, \"Mua\"))*F" + r + ", 0))",
        "=IF(OR(B" + r + "=\"Nước uống/Lọc\", G" + r + "=0), 0, IFERROR(LOOKUP(2, 1/((" + tName + "!$F$2:$F$2000=A" + r + ")*(" + tName + "!$D$2:$D$2000=\"Mua\")), " + tName + "!$L$2:$L$2000)*F" + r + ", 0))",
        "=IF(AND(J" + r + ">0, K" + r + ">0), (K" + r + "-J" + r + ")/J" + r + ", 0)",
        "=SUMIFS(" + tName + "!$I$2:$I$2000, " + tName + "!$F$2:$F$2000, A" + r + ", " + tName + "!$D$2:$D$2000, \"Mua\")",
        "=M" + r + "-SUMIFS(" + tName + "!$I$2:$I$2000, " + tName + "!$F$2:$F$2000, A" + r + ", " + tName + "!$D$2:$D$2000, \"Hủy\")+SUMIFS(" + tName + "!$I$2:$I$2000, " + tName + "!$F$2:$F$2000, A" + r + ", " + tName + "!$D$2:$D$2000, \"Kiểm kê\")"
      ]);
    }
    sh.getRange(2, 1, rows.length, 14).setValues(rows);
    sh.getRange("I2:I200").setNumberFormat("0.0%");
    sh.getRange("J2:K200").setNumberFormat('#,##0.##"đ"');
    sh.getRange("L2:L200").setNumberFormat("+0.0%;-0.0%;0.0%");
    sh.getRange("M2:N200").setNumberFormat("#,##0.##");
  }
}

function setupCongThucSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.RECIPES);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = [
      "Mã món", "Tên món", "Bước", "Loại túi", "Mã túi", "Tên chuẩn",
      "Thịt chính", "ĐVT", "1N", "2N", "3N", "4N",
      "Đơn giá thật (/ĐVT)", "Trạng thái giá", "Vốn 1N", "Vốn 2N", "Vốn 3N", "Vốn 4N"
    ];
    styleHeaderRow_(sh, headers, [72, 235, 62, 145, 195, 140, 74, 58, 56, 56, 56, 56, 110, 120, 95, 95, 95, 95]);

    var dishes = getRealRecipesCatalogSeed_();
    var pRef = "'" + SHEET_NAMES.PRICES + "'";
    var flatRows = [];
    var rowColors = [];
    var rowNum = 2;

    for (var dIdx = 0; dIdx < dishes.length; dIdx++) {
      var dish = dishes[dIdx];
      var bg = (dIdx % 2 === 0) ? "#FFFFFF" : "#FAF6F0";
      for (var rIdx = 0; rIdx < dish.rows.length; rIdx++) {
        var row = dish.rows[rIdx];
        flatRows.push([
          dish.code, dish.name, row.step, row.bagType, row.bagCode, row.item,
          row.isMainMeat ? "X" : "", row.unit, row.q[0], row.q[1], row.q[2], row.q[3],
          "=IFERROR(VLOOKUP(F" + rowNum + ", " + pRef + "!$A:$J, 10, FALSE), 0)",
          "=IFERROR(VLOOKUP(F" + rowNum + ", " + pRef + "!$A:$H, 8, FALSE), \"⏳ Thiếu hóa đơn\")",
          "=I" + rowNum + "*M" + rowNum,
          "=J" + rowNum + "*M" + rowNum,
          "=K" + rowNum + "*M" + rowNum,
          "=L" + rowNum + "*M" + rowNum
        ]);
        var cRow = [];
        for (var k = 0; k < 18; k++) cRow.push(bg);
        rowColors.push(cRow);
        rowNum++;
      }
    }
    sh.getRange(2, 1, flatRows.length, 18).setValues(flatRows);
    sh.getRange(2, 1, flatRows.length, 18).setBackgrounds(rowColors);
    sh.getRange(2, 13, flatRows.length, 1).setNumberFormat('#,##0.##"đ"');
    sh.getRange(2, 15, flatRows.length, 4).setNumberFormat('#,##0"đ"');

    // Bảng Tóm Tắt 6 Món (T1:AD7) bên phải bảng phẳng
    var sumHeaders = [
      "Mã món", "Tên món", "Túi TP", "CK To", "CK Nhỏ", "Giấy báo",
      "COGS NL 1N", "COGS NL 2N", "COGS NL 3N", "COGS NL 4N", "Độ phủ giá thật"
    ];
    sh.getRange("T1:AD1").setValues([sumHeaders])
      .setBackground("#261F1B").setFontColor("#FFFFFF").setFontWeight("bold").setFontSize(10).setWrap(true);

    var summaryRows = [];
    for (var sIdx = 0; sIdx < dishes.length; sIdx++) {
      var sd = dishes[sIdx];
      var sr = sIdx + 2;
      var bagCounts = countDishBagsByType_(sd.rows);
      summaryRows.push([
        sd.code, sd.name, bagCounts.tp, bagCounts.ckTo, bagCounts.ckNho, bagCounts.bao,
        "=SUMIFS(O$2:O$500, A$2:A$500, T" + sr + ")",
        "=SUMIFS(P$2:P$500, A$2:A$500, T" + sr + ")",
        "=SUMIFS(Q$2:Q$500, A$2:A$500, T" + sr + ")",
        "=SUMIFS(R$2:R$500, A$2:A$500, T" + sr + ")",
        "=COUNTIFS(A$2:A$500, T" + sr + ", N$2:N$500, \"✅ Giá thật\") & \"/\" & COUNTIF(A$2:A$500, T" + sr + ") & \" dòng\""
      ]);
    }
    sh.getRange(2, 20, summaryRows.length, 11).setValues(summaryRows);
    sh.getRange(2, 26, summaryRows.length, 4).setNumberFormat('#,##0"đ"');
  }
}

function setupDonCogsSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.ORDERS);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var headers = [
      "Mã đơn", "Ngày TT", "Khách mới?", "Nguồn", "Quận", "Tuyến",
      "Số người", "Số bữa", "Tổng suất", "Số chuyến", "Bữa 200g", "Suất 200g",
      "Tiền gói", "Tiền 200g", "Ship khách trả", "Quà đơn đầu", "Tổng thu",
      "Ship thực trả", "COGS NL thật", "Vật tư & Đá gel", "Lãi đóng góp CM",
      "Ngày Đợt 1", "Giờ Đợt 1", "Ngày Đợt 2", "Giờ Đợt 2", "Thực đơn", "Khách & Ghi chú"
    ];
    styleHeaderRow_(sh, headers, [
      110, 125, 86, 86, 115, 92,
      72, 70, 74, 78, 72, 74,
      100, 95, 100, 95, 108,
      105, 110, 105, 118,
      96, 105, 96, 105, 290, 210
    ]);
    sh.getRange("M2:U2000").setNumberFormat('#,##0"đ"');
  }
}

function setupBaoCaoCfoSheet_(ss) {
  var res = getOrCreateSheet_(ss, SHEET_NAMES.CFO);
  var sh = res.sheet;
  if (res.isNew || sh.getLastRow() === 0) {
    var oRef = "'" + SHEET_NAMES.ORDERS + "'";
    var tRef = "'" + SHEET_NAMES.TRACKING + "'";
    var pRef = "'" + SHEET_NAMES.PRICES + "'";

    sh.getRange("A1:D1").merge()
      .setValue("MÂM CƠM · THÁC P&L THỰC TẾ & 7 CHỈ SỐ CFO (100% SỐ LIỆU THẬT)")
      .setBackground("#261F1B").setFontColor("#FFFFFF").setFontWeight("bold").setFontSize(12);
    sh.setRowHeight(1, 34);

    var rows = [
      ["Lọc tháng (YYYY-MM hoặc ALL)", "ALL", "Đơn & Kho tự lọc theo tháng (hoặc ALL)", ""],
      ["", "", "", ""],
      ["I. QUY MÔ ĐƠN HÀNG", "", "", ""],
      ["Tổng số đơn đã thanh toán", "=COUNTA(" + oRef + "!A2:A2000)", "Đơn", ""],
      ["Số đơn khách mới", "=COUNTIF(" + oRef + "!C2:C2000, \"Khách mới\")", "Đơn", ""],
      ["Tổng suất ăn bán ra", "=SUM(" + oRef + "!I2:I2000)", "Suất", ""],
      ["Tổng chuyến giao hàng", "=SUM(" + oRef + "!J2:J2000)", "Chuyến", ""],
      ["Tỷ lệ nâng cấp 200g thịt", "=IF(B7>0, SUM(" + oRef + "!L2:L2000)/B7, 0)", "%", ""],
      ["", "", "", ""],
      ["II. THÁC P&L 4 TẦNG", "", "", ""],
      ["Tiền gói tiêu chuẩn", "=SUM(" + oRef + "!M2:M2000)", "", ""],
      ["Tiền nâng cấp 200g thịt", "=SUM(" + oRef + "!N2:N2000)", "", ""],
      ["Ship thu của khách", "=SUM(" + oRef + "!O2:O2000)", "", ""],
      ["1. DOANH THU THUẦN", "=B12+B13+B14", "100%", ""],
      ["(-) Tổng tiền đi chợ thực tế (" + SHEET_NAMES.TRACKING + ")", "=SUMIF(" + tRef + "!D2:D2000, \"Mua\", " + tRef + "!G2:G2000)", "", ""],
      ["(-) COGS chuẩn từ hóa đơn thật (" + SHEET_NAMES.ORDERS + ")", "=SUM(" + oRef + "!S2:S2000)", "", ""],
      ["2. LÃI GỘP (THEO TIỀN CHỢ THỰC)", "=B15-B16", "=IF(B15>0, B18/B15, 0)", ""],
      ["(-) Ship thực trả shipper", "=SUM(" + oRef + "!R2:R2000)", "", ""],
      ["(-) Vật tư đóng gói & đá gel", "=SUM(" + oRef + "!T2:T2000)", "", ""],
      ["(-) Tiền hủy đồ hỏng (" + SHEET_NAMES.TRACKING + ")", "=SUMIF(" + tRef + "!D2:D2000, \"Hủy\", " + tRef + "!G2:G2000)", "", ""],
      ["3. LÃI ĐÓNG GÓP (CM)", "=B18-B19-B20-B21", "=IF(B15>0, B22/B15, 0)", ""],
      ["III. 7 CHỈ SỐ & ĐỘ PHỦ SỐ LIỆU THẬT", "", "", ""],
      ["COGS thật / Doanh thu", "=IF(B15>0, B17/B15, 0)", "%", ""],
      ["Biên Lãi Đóng Góp CM%", "=IF(B15>0, B22/B15, 0)", "%", ""],
      ["Trợ giá ship ròng / DT", "=IF(B15>0, (B19-B14)/B15, 0)", "%", ""],
      ["Tỷ lệ hủy hỏng / Chi chợ", "=IF(B16>0, B21/B16, 0)", "%", ""],
      ["Độ phủ hóa đơn nguyên liệu", "=IF(COUNTA(" + pRef + "!A2:A200)>0, COUNTIF(" + pRef + "!H2:H200, \"✅ Giá thật\")/COUNTA(" + pRef + "!A2:A200), 0)", "Số mặt hàng đã có giá thật / Tổng danh mục", ""]
    ];
    sh.getRange(2, 1, rows.length, 4).setValues(rows);
    sh.setColumnWidth(1, 280);
    sh.setColumnWidth(2, 150);
    sh.setColumnWidth(3, 180);
    sh.getRange("B12:B22").setNumberFormat('#,##0"đ"');
    sh.getRange("B9").setNumberFormat("0.0%");
    sh.getRange("C18").setNumberFormat("0.0%");
    sh.getRange("C22").setNumberFormat("0.0%");
    sh.getRange("B24:B28").setNumberFormat("0.0%");
  }
}

/* ============================================================================
 * 2. LIVE SYNC BUILDER (doGet -> /prep & Telegram /chuanbi & /dicho)
 * ============================================================================ */

function countDishBagsByType_(rows) {
  var seen = { tp: {}, ckTo: {}, ckNho: {}, bao: {} };
  for (var i = 0; i < rows.length; i++) {
    var bt = stripDiacritics_(rows[i].bagType).toLowerCase();
    var code = String(rows[i].bagCode || "").trim();
    if (!code) continue;
    if (bt.indexOf("thuc pham") !== -1) seen.tp[code] = true;
    else if (bt.indexOf("chan khong to") !== -1) seen.ckTo[code] = true;
    else if (bt.indexOf("chan khong nho") !== -1 || bt.indexOf("chan khong be") !== -1) seen.ckNho[code] = true;
    else if (bt.indexOf("giay bao") !== -1) seen.bao[code] = true;
  }
  return {
    tp: Object.keys(seen.tp).length,
    ckTo: Object.keys(seen.ckTo).length,
    ckNho: Object.keys(seen.ckNho).length,
    bao: Object.keys(seen.bao).length
  };
}

function readCatalogMapFromSheet_(ss) {
  var sh = ss.getSheetByName(SHEET_NAMES.PRICES);
  var out = {};
  if (!sh || sh.getLastRow() < 2) {
    // Seed fallback only with the 6 real Trang tính11 items
    var seedMap = {
      "Thịt băm": { pricePerRecipeUnit: 50000 / 484, latestPrice: 50000 / 484, yieldPct: 1, hasRealPrice: true, category: "Thịt" },
      "Thịt ba chỉ": { pricePerRecipeUnit: 56000 / 410, latestPrice: 56000 / 410, yieldPct: 1, hasRealPrice: true, category: "Thịt" },
      "Má đùi gà": { pricePerRecipeUnit: 51000 / 446, latestPrice: 51000 / 446, yieldPct: 446 / 536, hasRealPrice: true, category: "Thịt" },
      "Cải cúc ngọt": { pricePerRecipeUnit: 12000 / 420, latestPrice: 12000 / 420, yieldPct: 1, hasRealPrice: true, category: "Rau củ" },
      "Rau muống": { pricePerRecipeUnit: 8000 / 400, latestPrice: 8000 / 400, yieldPct: 1, hasRealPrice: true, category: "Rau củ" },
      "Tỏi": { pricePerRecipeUnit: 5000 / 100, latestPrice: 5000 / 100, yieldPct: 1, hasRealPrice: true, category: "Gia vị tươi" },
      "Nước lọc": { pricePerRecipeUnit: 0, latestPrice: 0, yieldPct: 1, hasRealPrice: true, category: "Nước uống/Lọc" }
    };
    var catSeed = getMasterCatalogSeed_();
    for (var k = 0; k < catSeed.length; k++) {
      var nm = catSeed[k][0];
      var s = seedMap[nm];
      out[nm] = {
        name: nm,
        category: catSeed[k][1],
        aliases: catSeed[k][2],
        stockUnit: catSeed[k][3],
        recipeUnit: catSeed[k][4],
        convFactor: catSeed[k][5],
        buyCount: s ? 1 : 0,
        hasRealPrice: s ? true : false,
        yieldPct: s ? s.yieldPct : 1,
        unitPriceRecipe: s ? s.pricePerRecipeUnit : 0,
        latestPriceRecipe: s ? s.latestPrice : 0,
        priceChangePct: 0,
        stock: 0
      };
    }
    return out;
  }

  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 14).getValues();
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    var name = String(r[0] || "").trim();
    if (!name) continue;
    var cat = String(r[1] || "Khác").trim();
    var buyCnt = Number(r[6]) || 0;
    var statusTxt = String(r[7] || "");
    var hasReal = (cat === "Nước uống/Lọc") || buyCnt > 0 || statusTxt.indexOf("Giá thật") !== -1;
    var yPct = Number(r[8]) || 1;
    if (yPct > 1) yPct = yPct / 100;
    if (yPct <= 0 || yPct > 1) yPct = 1;
    out[name] = {
      name: name,
      category: cat,
      aliases: String(r[2] || ""),
      stockUnit: String(r[3] || "g"),
      recipeUnit: String(r[4] || "g"),
      convFactor: Number(r[5]) || 1,
      buyCount: buyCnt,
      hasRealPrice: hasReal,
      yieldPct: yPct,
      unitPriceRecipe: hasReal ? (Number(r[9]) || 0) : 0,
      latestPriceRecipe: hasReal ? (Number(r[10]) || 0) : 0,
      priceChangePct: Number(r[11]) || 0,
      stock: Number(r[13]) || 0
    };
  }
  return out;
}

function readRecipesFromSheet_(ss) {
  var sh = ss.getSheetByName(SHEET_NAMES.RECIPES);
  if (!sh || sh.getLastRow() < 2) return getRealRecipesCatalogSeed_();

  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 12).getValues();
  var byCode = {};
  var order = [];
  var seedList = getRealRecipesCatalogSeed_();

  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    var code = String(r[0] || "").trim();
    var name = String(r[1] || "").trim();
    var step = String(r[2] || "").trim();
    var bagType = String(r[3] || "").trim().replace(/túi chân không bé/i, "Túi chân không nhỏ");
    var bagCode = String(r[4] || "").trim();
    var item = String(r[5] || "").trim();
    if (!code || !name || !item) continue;

    if (!byCode[code]) {
      var seedMatch = null;
      for (var s = 0; s < seedList.length; s++) {
        if (seedList[s].code === code) { seedMatch = seedList[s]; break; }
      }
      byCode[code] = {
        code: code,
        name: name,
        aliases: seedMatch ? seedMatch.aliases : [],
        rows: []
      };
      order.push(code);
    }
    byCode[code].rows.push({
      step: step === "Tối" ? "Tối" : "Sáng",
      bagType: bagType || "Túi thực phẩm",
      bagCode: bagCode || "Túi chung",
      item: item,
      isMainMeat: String(r[6] || "").trim().toUpperCase() === "X",
      unit: String(r[7] || "g").trim(),
      q: [Number(r[8]) || 0, Number(r[9]) || 0, Number(r[10]) || 0, Number(r[11]) || 0]
    });
  }

  if (!order.length) return seedList;
  var out = [];
  for (var j = 0; j < order.length; j++) out.push(byCode[order[j]]);
  return out;
}

function readDailyTrackingSummary_(ss) {
  var sh = ss.getSheetByName(SHEET_NAMES.TRACKING);
  var byDate = {};
  if (!sh || sh.getLastRow() < 2) return byDate;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 13).getValues();
  for (var i = 0; i < vals.length; i++) {
    var row = vals[i];
    var dType = String(row[3] || "").trim();
    var forDate = normalizeDateStrYmd_(row[2] || row[1]);
    if (!forDate) continue;
    var cat = String(row[4] || "Khác").trim();
    var money = Number(row[6]) || 0;
    if (!byDate[forDate]) {
      byDate[forDate] = { date: forDate, buyTotal: 0, meat: 0, produce: 0, dryPack: 0, waste: 0, entries: 0 };
    }
    if (dType === "Mua") {
      byDate[forDate].buyTotal += money;
      byDate[forDate].entries++;
      if (cat === "Thịt") byDate[forDate].meat += money;
      else if (cat === "Rau củ" || cat === "Gia vị tươi") byDate[forDate].produce += money;
      else byDate[forDate].dryPack += money;
    } else if (dType === "Hủy") {
      byDate[forDate].waste += money;
    }
  }
  return byDate;
}

function buildSyncSnapshotForPrep_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var recipes = readRecipesFromSheet_(ss);
  var catalog = readCatalogMapFromSheet_(ss);
  var dailyTracking = readDailyTrackingSummary_(ss);

  var realCount = 0;
  var totalCount = 0;
  var missingList = [];
  var itemsArr = Object.keys(catalog);
  for (var i = 0; i < itemsArr.length; i++) {
    var c = catalog[itemsArr[i]];
    if (c.category === "Nước uống/Lọc") continue;
    totalCount++;
    if (c.hasRealPrice) realCount++;
    else missingList.push(c.name);
  }

  return {
    updatedAt: Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm:ss"),
    recipes: recipes,
    catalog: catalog,
    dailyTracking: dailyTracking,
    dataCoverage: {
      realCount: realCount,
      totalCount: totalCount,
      pct: totalCount > 0 ? Math.round((realCount / totalCount) * 100) : 0,
      missingItems: missingList
    }
  };
}

/* ============================================================================
 * 3. ĐỒNG BỘ ĐƠN THANH TOÁN WEB -> 4_Don_&_COGS
 * ============================================================================ */

function resolveDistrictRoute_(districtName) {
  var norm = stripDiacritics_(String(districtName || "")).toLowerCase().trim();
  if (!norm) return { code: "Chưa rõ", label: "Chưa phân tuyến" };
  var keys = ["z1", "z2", "z3", "z4"];
  for (var i = 0; i < keys.length; i++) {
    var r = DISTRICT_ROUTES[keys[i]];
    for (var j = 0; j < r.districts.length; j++) {
      if (norm.indexOf(r.districts[j]) !== -1 || r.districts[j].indexOf(norm) !== -1) {
        return { code: r.code, label: r.label };
      }
    }
  }
  return { code: "Tuyến 4", label: "Tuyến 4 (Ngoại/Xa)" };
}

function matchRecipeByDishName_(dishName, recipesList) {
  var clean = stripDiacritics_(String(dishName || "").replace(/\s*\[200g\s*th[ịi]t\]/gi, "").replace(/\s*\([x×]\s*\d+[^)]*\)\s*$/i, "")).toLowerCase().replace(/&/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  var best = null;
  var bestScore = 0;
  for (var i = 0; i < recipesList.length; i++) {
    var rec = recipesList[i];
    var rClean = stripDiacritics_(rec.name).toLowerCase().replace(/&/g, " ").replace(/\s+/g, " ").trim();
    if (rClean === clean) return rec;
    var allNames = [rClean].concat(rec.aliases || []);
    for (var j = 0; j < allNames.length; j++) {
      var cand = stripDiacritics_(allNames[j]).toLowerCase().trim();
      if (!cand) continue;
      if (clean.indexOf(cand) !== -1 || cand.indexOf(clean) !== -1) {
        if (cand.length > bestScore) { bestScore = cand.length; best = rec; }
      }
    }
  }
  return best;
}

function calcRealDishCogsFromCatalog_(dishName, peopleCount, isExtraMeat, recipesList, catalog) {
  var rec = matchRecipeByDishName_(dishName, recipesList);
  if (!rec) return { nlCost: 0, packCost: 0, hasMissing: true };
  var pIdx = Math.min(4, Math.max(1, Number(peopleCount) || 1)) - 1;
  var extraScale = (Number(peopleCount) > 4) ? (Number(peopleCount) / 4) : 1;

  var nlCost = 0;
  var hasMissing = false;
  var bagSeen = {};

  for (var i = 0; i < rec.rows.length; i++) {
    var row = rec.rows[i];
    var baseQty = (Number(row.q[pIdx]) || 0) * extraScale;
    var bonus = (isExtraMeat && row.isMainMeat) ? (50 * (Number(peopleCount) || 1)) : 0;
    var totalQty = baseQty + bonus;
    var catItem = catalog[row.item];
    if (catItem && catItem.hasRealPrice) {
      nlCost += totalQty * (catItem.unitPriceRecipe || 0);
    } else if (row.item !== "Nước lọc") {
      hasMissing = true;
    }
    var bKey = row.bagType + "|" + row.bagCode;
    if (!bagSeen[bKey]) bagSeen[bKey] = row.bagType;
  }

  var packCost = 0;
  var bKeys = Object.keys(bagSeen);
  for (var b = 0; b < bKeys.length; b++) {
    var bType = bagSeen[bKeys[b]];
    var packItem = catalog[bType];
    if (packItem && packItem.hasRealPrice) {
      packCost += (packItem.unitPriceRecipe || 0);
    }
  }
  return { nlCost: Math.round(nlCost), packCost: Math.round(packCost), hasMissing: hasMissing };
}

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
    setupDonCogsSheet_(ss);
    sh = ss.getSheetByName(SHEET_NAMES.ORDERS);
  }

  var lastRow = sh.getLastRow();
  if (lastRow >= 2) {
    var existingIds = sh.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < existingIds.length; i++) {
      if (String(existingIds[i][0] || "").trim().toUpperCase() === orderId) {
        return { ok: true, duplicate: true, order_id: orderId };
      }
    }
  }

  var recipesList = readRecipesFromSheet_(ss);
  var catalog = readCatalogMapFromSheet_(ss);
  var route = resolveDistrictRoute_(o.district);
  var ppl = Number(o.people) || 1;
  var dishesArr = String(o.dishes_summary || "").split(/\s*;\s*|\n+/).filter(Boolean);
  var totalNlCogs = 0;
  var totalBagCost = 0;
  for (var d = 0; d < dishesArr.length; d++) {
    var isEx = /\[200g\s*th[ịi]t\]/i.test(dishesArr[d]);
    var cogs = calcRealDishCogsFromCatalog_(dishesArr[d], ppl, isEx, recipesList, catalog);
    totalNlCogs += cogs.nlCost;
    totalBagCost += cogs.packCost;
  }

  var trips = Number(o.trips) || 1;
  var gelItem = catalog["Túi giữ nhiệt & Đá gel"];
  var labelItem = catalog["Tờ công thức & Tem"];
  if (gelItem && gelItem.hasRealPrice) totalBagCost += trips * (gelItem.unitPriceRecipe || 0);
  if (labelItem && labelItem.hasRealPrice) totalBagCost += trips * (labelItem.unitPriceRecipe || 0);

  var estShip = (Number(o.ship_zone) === 2 ? 55000 : 28000) * trips;
  var newRow = lastRow + 1;
  var d1Ymd = normalizeDateStrYmd_(o.delivery_date || "") || formatDateVN_(new Date());
  var d2Ymd = normalizeDateStrYmd_(o.batch2_date || "");

  var custSummaryParts = [];
  if (o.customer_name) custSummaryParts.push(String(o.customer_name).trim());
  if (o.kitchen_note) custSummaryParts.push("Ghi chú: " + String(o.kitchen_note).trim());
  var custNoteCol = custSummaryParts.join(" · ");

  sh.getRange(newRow, 1, 1, 27).setValues([[
    orderId,
    formatPaidAtVN_(o.paid_at),
    o.is_first_order ? "Khách mới" : "Khách quen",
    String(o.traffic_source || "direct"),
    String(o.district || ""),
    route.code,
    ppl,
    Number(o.meals) || 3,
    Number(o.servings) || 1,
    trips,
    Number(o.extra_meat_meals) || 0,
    Number(o.extra_meat_servings) || 0,
    Number(o.subtotal) || 0,
    Number(o.extra_meat_total) || 0,
    Number(o.customer_ship_fee) || 0,
    Number(o.first_order_discount) || 0,
    Number(o.total_amount) || 0,
    estShip,
    totalNlCogs,
    Math.round(totalBagCost),
    "=Q" + newRow + "-R" + newRow + "-S" + newRow + "-T" + newRow,
    d1Ymd,
    String(o.delivery_time || ""),
    d2Ymd,
    String(o.batch2_time || ""),
    String(o.dishes_summary || ""),
    custNoteCol
  ]]);
  sh.getRange(newRow, 13, 1, 9).setNumberFormat('#,##0"đ"');
  ensureDailyTrackingSummaryDate_(ss, d1Ymd);
  if (d2Ymd) ensureDailyTrackingSummaryDate_(ss, d2Ymd);
  SpreadsheetApp.flush();

  return { ok: true, row: newRow, order_id: orderId, realCogs: totalNlCogs };
}

/* ============================================================================
 * 4. BOT TELEGRAM VẬN HÀNH + TRACKING ĐI CHỢ + TÀI CHÍNH
 * ============================================================================ */

function handleTelegramOpsUpdate_(update) {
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
  if (!msg || !msg.chat) return;
  var chatId = String(msg.chat.id);
  if (chatId !== allowedChatId) {
    sendTelegram_(botToken, chatId, "⛔ Bot Mâm Cơm chỉ phục vụ tài khoản Chủ Bếp đã cấp phép.");
    return;
  }

  // Hỗ trợ Voice Note hoặc Ảnh hóa đơn chợ trực tiếp qua AI
  if (msg.voice || (msg.photo && msg.photo.length)) {
    return handleNaturalInputWithAI_(botToken, chatId, msg);
  }
  if (!msg.text) return;

  var text = String(msg.text || "").trim();
  var lower = stripDiacritics_(text).toLowerCase().replace(/^[^\w\/]+/, "").trim();

  if (lower === "/start" || lower === "/help" || lower === "help") {
    return sendTelegram_(botToken, chatId, buildHelpMessage_());
  }
  if (lower === "chuan bi hom nay" || lower === "chuanbihomnay") {
    return handleAiPrepPlanCommand_(botToken, chatId, formatDateVN_(new Date()));
  }
  if (lower === "chuan bi mai" || lower === "chuanbi mai" || lower === "chuanbimai") {
    return handleAiPrepPlanCommand_(botToken, chatId, formatDateVN_(new Date(Date.now() + 86400000)));
  }
  if (lower === "tien cho tuan nay" || lower === "cho tuan nay") {
    return handleWeeklyMarketSummary_(botToken, chatId);
  }
  if (lower === "lai lo thang nay" || lower === "lai thang nay") {
    return handleMonthlyPnlSummary_(botToken, chatId);
  }

  if (lower.indexOf("/chuanbi") === 0 || lower.indexOf("chuanbi") === 0) {
    return handleChuanBiCommand_(botToken, chatId, text);
  }
  if (lower.indexOf("/dicho") === 0 || lower === "dicho") {
    return handleDiChoReportCommand_(botToken, chatId, text);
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
  // Lệnh mua đơn lẻ đúng cú pháp ngắn -> regex cực nhanh; câu dài / nhiều món / có ship -> đẩy sang AI bóc tách
  if (lower.indexOf("mua ") === 0 && !/[,;|\n]|\bship\b|\bhuy\b|\bva\b/i.test(lower)) {
    return handleMuaCommand_(botToken, chatId, text);
  }
  if (lower.indexOf("ship ") === 0 && !/[,;|\n]|\bmua\b|\bhuy\b/i.test(lower)) {
    return handleShipCommand_(botToken, chatId, text);
  }
  if (lower.indexOf("huy ") === 0 && !/[,;|\n]|\bmua\b|\bship\b/i.test(lower)) {
    return handleHuyCommand_(botToken, chatId, text);
  }

  return handleNaturalInputWithAI_(botToken, chatId, msg);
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
    answerCallback_(botToken, cb.id, "Đã hủy.");
    if (msgId) editTelegram_(botToken, chatId, msgId, "❌ Đã hủy thao tác vừa rồi.");
    return;
  }

  if (!rawDraft) {
    answerCallback_(botToken, cb.id, "Phiếu xác nhận đã hết hạn (>30 phút), vui lòng nhắn lại.");
    return;
  }

  var draft = JSON.parse(rawDraft);
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  if (act === "save_batch") {
    var batchRes = commitAiBatchDraftToSheets_(ss, draft);
    SpreadsheetApp.flush();
    cache.remove(token);
    answerCallback_(botToken, cb.id, "✓ Đã lưu " + batchRes.savedCount + " dòng vào Sheets!");
    if (msgId) editTelegram_(botToken, chatId, msgId, batchRes.summaryHtml);
    return;
  }

  if (act === "save_mua") {
    var sh = ss.getSheetByName(SHEET_NAMES.TRACKING);
    if (!sh) { setupTrackingDiChoSheet_(ss); sh = ss.getSheetByName(SHEET_NAMES.TRACKING); }
    var rNum = Math.max(2, sh.getLastRow() + 1);
    var nowTime = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm");
    var todayYmd = formatDateVN_(new Date());
    var forYmd = draft.forDate || todayYmd;

    sh.getRange(rNum, 1, 1, 13).setValues([[
      nowTime, todayYmd, forYmd, "Mua",
      draft.category || "Khác", draft.standardName,
      draft.cost, draft.buyQty, draft.actualQty, draft.unit,
      "=IF(H" + rNum + ">0, I" + rNum + "/H" + rNum + ", 0)",
      "=IF(I" + rNum + ">0, G" + rNum + "/I" + rNum + ", 0)",
      draft.note || ""
    ]]);
    sh.getRange(rNum, 7).setNumberFormat('#,##0"đ"');
    sh.getRange(rNum, 8, 1, 2).setNumberFormat("#,##0.##");
    sh.getRange(rNum, 11).setNumberFormat("0.0%");
    sh.getRange(rNum, 12).setNumberFormat('#,##0.##"đ"');
    ensureDailyTrackingSummaryDate_(ss, forYmd);
    SpreadsheetApp.flush();
    cache.remove(token);

    answerCallback_(botToken, cb.id, "✓ Đã ghi sổ 3_Tracking_Di_Cho!");
    if (msgId) {
      editTelegram_(botToken, chatId, msgId,
        "✅ <b>ĐÃ GHI SỔ ĐI CHỢ (" + escapeHtml_(forYmd) + ")</b>\n" +
        "• Mặt hàng: <b>" + escapeHtml_(draft.standardName) + "</b> (" + escapeHtml_(draft.category) + ")\n" +
        "• Đã trả: <b>" + fmtVnd_(draft.cost) + "</b> · Thực thu: <b>" + draft.actualQty + draft.unit + "</b> (Yield " + draft.yieldPctStr + "%)\n" +
        "• Đơn giá mới: <b>" + fmtVndPerUnit_(draft.unitPricePerUnit) + "/" + escapeHtml_(draft.unit) + "</b>" +
        (draft.recipePriceText ? (" (" + escapeHtml_(draft.recipePriceText) + ")") : "")
      );
    }
    return;
  }

  if (act === "save_huy") {
    var shT = ss.getSheetByName(SHEET_NAMES.TRACKING);
    if (!shT) { setupTrackingDiChoSheet_(ss); shT = ss.getSheetByName(SHEET_NAMES.TRACKING); }
    var catalog = readCatalogMapFromSheet_(ss);
    var catItem = catalog[draft.standardName];
    var unitVal = catItem && catItem.hasRealPrice ? (catItem.unitPriceRecipe / (catItem.convFactor || 1)) : 0;
    var estMoney = Math.round(unitVal * draft.qty);
    var rW = Math.max(2, shT.getLastRow() + 1);
    var nowT = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm");
    var todayW = formatDateVN_(new Date());

    shT.getRange(rW, 1, 1, 13).setValues([[
      nowT, todayW, todayW, "Hủy",
      (catItem && catItem.category) || "Khác", draft.standardName,
      estMoney, draft.qty, draft.qty, draft.unit,
      1, unitVal, draft.reason || "Hỏng/hủy"
    ]]);
    SpreadsheetApp.flush();
    cache.remove(token);
    answerCallback_(botToken, cb.id, "✓ Đã ghi hủy đồ & trừ tồn!");
    if (msgId) {
      editTelegram_(botToken, chatId, msgId,
        "🗑️ <b>ĐÃ GHI NHẬN HỦY ĐỒ</b>\n" +
        "• Mặt hàng: <b>" + escapeHtml_(draft.standardName) + "</b>\n" +
        "• Lượng hủy: <b>" + draft.qty + draft.unit + "</b> (Ước tính: " + fmtVnd_(estMoney) + ")\n" +
        "• Lý do: " + escapeHtml_(draft.reason || "Hỏng/hủy")
      );
    }
  }
}

/* --- Command: mua <tên> <tiền> <lượng> [loc <thực thu>] [ngaymai|homnay|DD/MM] --- */
function handleMuaCommand_(botToken, chatId, text) {
  var body = text.replace(/^mua\s+/i, "").trim();
  var targetForDate = formatDateVN_(new Date());
  var dateTagMatch = body.match(/\b(ngaymai|ngay\s*mai|homnay|hom\s*nay|\d{1,2}\/\d{1,2})\b/i);
  if (dateTagMatch) {
    targetForDate = resolveTargetDateArg_(dateTagMatch[1]);
    body = body.replace(dateTagMatch[0], " ").replace(/\s+/g, " ").trim();
  }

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

  var nameTokens = [];
  for (var j = 0; j < tokens.length; j++) {
    if (j === moneyIdx) continue;
    if (parseQtyToken_(tokens[j]) !== null) continue;
    nameTokens.push(tokens[j]);
  }
  var rawName = nameTokens.join(" ").trim();
  if (!rawName || cost <= 0 || buyQty <= 0) {
    return sendTelegram_(botToken, chatId,
      "⚠️ Cú pháp: <code>mua &lt;tên&gt; &lt;tiền&gt; &lt;lượng&gt; [loc &lt;lượng thực&gt;] [ngaymai]</code>\n" +
      "VD: <code>mua rau den 10k 300g</code> hoặc <code>mua nuoc mam 45k 500ml ngaymai</code>"
    );
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var matched = matchCatalogItem_(ss, rawName);
  var stdName = matched ? matched.name : capitalizeWords_(rawName);
  var category = matched ? matched.category : "Khác";
  var actualQty = locQtyObj ? locQtyObj.qty : buyQty;
  var yieldPct = buyQty > 0 ? Math.round((actualQty / buyQty) * 1000) / 10 : 100;
  var unitPricePerUnit = actualQty > 0 ? (cost / actualQty) : 0;
  var recipePriceText = (unit === "ml" && matched && matched.convFactor === 5)
    ? (fmtVnd_(Math.round(unitPricePerUnit * 5)) + "/thìa")
    : "";

  var draftToken = "m_" + Utilities.getUuid().slice(0, 12);
  CacheService.getScriptCache().put(draftToken, JSON.stringify({
    standardName: stdName,
    category: category,
    cost: cost,
    buyQty: buyQty,
    unit: unit,
    actualQty: actualQty,
    forDate: targetForDate,
    yieldPctStr: yieldPct.toFixed(1),
    unitPricePerUnit: unitPricePerUnit,
    recipePriceText: recipePriceText,
    note: matched ? "" : ("Mới từ Telegram (" + rawName + ")")
  }), CACHE_TTL_SEC);

  var preview =
    "🛒 <b>XÁC NHẬN GHI SỔ ĐI CHỢ (" + escapeHtml_(targetForDate) + ")</b>\n" +
    "• Mặt hàng chuẩn: <b>" + escapeHtml_(stdName) + "</b> (" + escapeHtml_(category) + ")\n" +
    "• Tiền đã trả: <b>" + fmtVnd_(cost) + "</b>\n" +
    "• Lượng mua: <b>" + buyQty + unit + "</b> → Thực thu: <b>" + actualQty + unit + "</b> (Yield <b>" + yieldPct.toFixed(1) + "%</b>)\n" +
    "• Đơn giá thật: <b>" + fmtVndPerUnit_(unitPricePerUnit) + "/" + escapeHtml_(unit) + "</b>" +
    (recipePriceText ? (" (" + escapeHtml_(recipePriceText) + ")") : "");

  sendTelegram_(botToken, chatId, preview, {
    inline_keyboard: [[
      { text: "✅ Lưu", callback_data: "save_mua:" + draftToken },
      { text: "❌ Hủy", callback_data: "cancel:" + draftToken }
    ]]
  });
}

/* --- Command: /chuanbi [homnay | ngaymai | DD/MM] -> 3 Tin Nhắn Bếp Chuẩn 6 Sheet Riêng --- */
function collectScheduledBatchesForDate_(ss, targetYmd) {
  var sh = ss.getSheetByName(SHEET_NAMES.ORDERS);
  var batches = [];
  if (!sh || sh.getLastRow() < 2) return batches;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 26).getValues();
  var col27 = [];
  try { col27 = sh.getRange(2, 27, sh.getLastRow() - 1, 1).getValues(); } catch (e) {}

  for (var i = 0; i < vals.length; i++) {
    var row = vals[i];
    var orderId = String(row[0] || "").trim();
    if (!orderId) continue;
    var ppl = Number(row[6]) || 1;
    var totalRev = Number(row[16]) || 0;
    var district = String(row[4] || "").trim();
    var route = String(row[5] || resolveDistrictRoute_(district).code);
    var d1Ymd = normalizeDateStrYmd_(row[21]);
    var t1 = String(row[22] || "17:30 - 18:30");
    var d2Ymd = normalizeDateStrYmd_(row[23]);
    var t2 = String(row[24] || t1);
    var dishesRaw = String(row[25] || "").split(/\s*;\s*|\n+/).filter(Boolean);
    var custNote = String((col27[i] && col27[i][0]) || "").trim();
    var isSplit = Boolean(d2Ymd);

    var pushBatch = function(batchNum, bDate, bTime, dishSlice) {
      if (bDate !== targetYmd || !dishSlice.length) return;
      batches.push({
        orderId: orderId,
        batchNum: batchNum,
        batchCount: isSplit ? 2 : 1,
        deliveryDate: bDate,
        deliveryTime: bTime,
        sortMin: parseTimeMinutes_(bTime),
        people: ppl,
        district: district,
        route: route,
        customerSummary: custNote,
        proRatedRev: Math.round(totalRev / (isSplit ? 2 : 1)),
        dishes: dishSlice
      });
    };

    if (isSplit && dishesArrHalfCheck_(dishesArrCount_(dishesRaw))) {
      var half = Math.ceil(dishesRaw.length / 2);
      pushBatch(1, d1Ymd, t1, dishesRaw.slice(0, half));
      pushBatch(2, d2Ymd, t2, dishesRaw.slice(half));
    } else {
      pushBatch(1, d1Ymd, t1, dishesRaw);
    }
  }
  batches.sort(function(a, b) {
    if (a.sortMin !== b.sortMin) return a.sortMin - b.sortMin;
    return String(a.route).localeCompare(String(b.route));
  });
  return batches;
}

function dishesArrCount_(a) { return Array.isArray(a) ? a.length : 0; }
function dishesArrHalfCheck_(len) { return len >= 2; }

function buildChuanBiMessagesForDate_(ss, targetYmd) {
  var recipes = readRecipesFromSheet_(ss);
  var catalog = readCatalogMapFromSheet_(ss);
  var batches = collectScheduledBatchesForDate_(ss, targetYmd);

  if (!batches.length) {
    return ["📋 <b>LỊCH CHUẨN BỊ NGÀY " + escapeHtml_(targetYmd) + "</b>\nChưa có đơn thanh toán nào giao vào ngày này."];
  }

  var eveningMap = {};
  var ckToTotal = 0;
  var ckNhoTotal = 0;
  var marketMap = {};
  var missingCostItems = {};
  var totalEstMarketCost = 0;
  var prepLines = [];
  var totalOrderRev = 0;
  var totalOrderCogs = 0;

  for (var b = 0; b < batches.length; b++) {
    var batch = batches[b];
    totalOrderRev += batch.proRatedRev;
    var batchBagSummary = {};
    var batchDishBlocks = [];

    for (var d = 0; d < batch.dishes.length; d++) {
      var rawDish = batch.dishes[d];
      var isExtra = /\[200g\s*th[ịi]t\]/i.test(rawDish);
      var rec = matchRecipeByDishName_(rawDish, recipes);
      var ppl = batch.people;
      var pIdx = Math.min(4, Math.max(1, ppl)) - 1;
      var cogs = calcRealDishCogsFromCatalog_(rawDish, ppl, isExtra, recipes, catalog);
      totalOrderCogs += cogs.nlCost + cogs.packCost;

      if (!rec) {
        batchDishBlocks.push("  • " + escapeHtml_(rawDish) + " <i>(Chưa khớp công thức)</i>");
        continue;
      }

      var perDishBags = {};
      for (var r = 0; r < rec.rows.length; r++) {
        var row = rec.rows[r];
        var qty = (Number(row.q[pIdx]) || 0) + (isExtra && row.isMainMeat ? 50 * ppl : 0);
        var catItem = catalog[row.item];

        if (row.step === "Tối") {
          var evKey = rec.code + "|" + ppl + "N|" + row.bagCode + "|" + row.bagType;
          if (!eveningMap[evKey]) {
            eveningMap[evKey] = {
              dishName: rec.name, people: ppl, bagType: row.bagType, bagCode: row.bagCode, count: 0, lines: []
            };
            if (stripDiacritics_(row.bagType).toLowerCase().indexOf("to") !== -1) ckToTotal++;
            else ckNhoTotal++;
          }
          if (!eveningMap[evKey]._seenItem) eveningMap[evKey]._seenItem = {};
          if (!eveningMap[evKey]._seenItem[row.item]) {
            eveningMap[evKey]._seenItem[row.item] = true;
            var mlVal = (row.unit === "thìa") ? (qty * SPOON_TO_ML) : qty;
            eveningMap[evKey].lines.push(row.item + ": <b>" + qty + " thìa</b> (" + mlVal + "ml)");
          }
          eveningMap[evKey]._batchTouch = true;
        } else {
          // Sáng -> Đi chợ (raw / yieldPct) & Chia túi
          var yPct = (catItem && catItem.yieldPct > 0 && catItem.yieldPct <= 1) ? catItem.yieldPct : 1;
          var rawMarketQty = qty / yPct;
          var mKey = row.item + "|" + row.unit;
          if (!marketMap[mKey]) {
            marketMap[mKey] = {
              item: row.item,
              category: (catItem && catItem.category) || "Khác",
              unit: row.unit,
              netQty: 0,
              rawQty: 0,
              hasRealPrice: Boolean(catItem && catItem.hasRealPrice),
              unitPriceRecipe: (catItem && catItem.unitPriceRecipe) || 0
            };
          }
          marketMap[mKey].netQty += qty;
          marketMap[mKey].rawQty += rawMarketQty;

          var bagKey = row.bagType + " · " + row.bagCode;
          if (!perDishBags[bagKey]) perDishBags[bagKey] = [];
          var uSep = (row.unit === "g" || row.unit === "ml") ? "" : " ";
          perDishBags[bagKey].push(row.item + " " + qty + uSep + row.unit);
        }

        var sumBagKey = row.bagType;
        batchBagSummary[sumBagKey] = (batchBagSummary[sumBagKey] || 0);
      }

      // Count evening bags cleanly per dish instance
      var dishEvSeen = {};
      for (var er = 0; er < rec.rows.length; er++) {
        var erow = rec.rows[er];
        if (erow.step !== "Tối") continue;
        var ek = rec.code + "|" + ppl + "N|" + erow.bagCode + "|" + erow.bagType;
        if (!dishEvSeen[ek]) {
          dishEvSeen[ek] = true;
          eveningMap[ek].count++;
        }
      }

      var bagLines = Object.keys(perDishBags).map(function(bk) {
        return "    - <i>" + escapeHtml_(bk) + ":</i> " + escapeHtml_(perDishBags[bk].join(", "));
      });
      batchDishBlocks.push(
        "  • <b>" + escapeHtml_(rec.name) + "</b>" +
        (isExtra ? " 🔴 <b>[200g THỊT]</b>" : " (150g)") + "\n" +
        bagLines.join("\n")
      );
    }

    prepLines.push(
      "🕒 <b>" + escapeHtml_(batch.deliveryTime) + "</b> · [" + escapeHtml_(batch.route) +
      (batch.district ? (" - " + escapeHtml_(batch.district)) : "") + "] · <code>#" + escapeHtml_(batch.orderId) + "</code>" +
      (batch.batchCount >= 2 ? (" <i>(Đợt " + batch.batchNum + "/" + batch.batchCount + ")</i>") : "") +
      " — Gói " + batch.people + "N:\n" +
      batchDishBlocks.join("\n")
    );
  }

  // Tin 1: Tối nay đóng gia vị
  var evKeys = Object.keys(eveningMap);
  var evCkToBags = 0;
  var evCkNhoBags = 0;
  var msg1Lines = ["🌙 <b>TỐI NAY ĐÓNG GIA VỊ (" + escapeHtml_(targetYmd) + ")</b>"];
  for (var e = 0; e < evKeys.length; e++) {
    var ev = eveningMap[evKeys[e]];
    if (stripDiacritics_(ev.bagType).toLowerCase().indexOf("to") !== -1) evCkToBags += ev.count;
    else evCkNhoBags += ev.count;
    msg1Lines.push(
      "• <b>" + escapeHtml_(ev.bagCode) + "</b> · " + escapeHtml_(ev.bagType) +
      " · " + ev.people + "N (<b>×" + ev.count + " gói</b>)\n  " +
      "<i>" + escapeHtml_(ev.dishName) + "</i>\n  " +
      ev.lines.join(" | ")
    );
  }
  msg1Lines.push("───────────────\n📦 Tổng túi cần tối nay: <b>" + evCkToBags + " CK To</b> · <b>" + evCkNhoBags + " CK Nhỏ</b>");

  // Tin 2: Sáng mai đi chợ
  var mKeys = Object.keys(marketMap).sort();
  var msg2Lines = ["🛒 <b>SÁNG MAI ĐI CHỢ (" + escapeHtml_(targetYmd) + ")</b>"];
  for (var m = 0; m < mKeys.length; m++) {
    var mk = marketMap[mKeys[m]];
    var roundStr = formatSmartMarketQty_(mk.rawQty, mk.unit);
    var lineCost = mk.hasRealPrice ? Math.round(mk.netQty * mk.unitPriceRecipe) : 0;
    totalEstMarketCost += lineCost;
    if (!mk.hasRealPrice) missingCostItems[mk.item] = true;
    msg2Lines.push(
      "• <b>" + escapeHtml_(mk.item) + "</b>: <b>" + escapeHtml_(roundStr) + "</b>" +
      (mk.hasRealPrice ? (" (~" + fmtVnd_(lineCost) + ")") : " <i>(⏳ Chưa có hóa đơn)</i>")
    );
  }
  var missArr = Object.keys(missingCostItems);
  msg2Lines.push("───────────────\n💵 Dự chi (theo hóa đơn thật đã có): <b>" + fmtVnd_(totalEstMarketCost) + "</b>");
  if (missArr.length) {
    msg2Lines.push("⏳ Chưa có giá: <i>" + escapeHtml_(missArr.join(", ")) + "</i>");
  }

  // Tin 3: Sơ chế, chia túi & sắp xếp đơn
  var msg3 = "📦 <b>SƠ CHẾ, CHIA TÚI &amp; SẮP XẾP ĐƠN (" + escapeHtml_(targetYmd) + ")</b>\n" +
    prepLines.join("\n\n") +
    "\n───────────────\n💰 Thu ngày: <b>" + fmtVnd_(totalOrderRev) + "</b> · COGS thật đã ghi: <b>" + fmtVnd_(totalOrderCogs) + "</b>";

  return [msg1Lines.join("\n"), msg2Lines.join("\n"), msg3];
}

function handleChuanBiCommand_(botToken, chatId, text) {
  var arg = text.replace(/^\/?chuanbi\s*/i, "").trim();
  var targetYmd = arg ? resolveTargetDateArg_(arg) : getDefaultChuanBiDateYmd_();
  var msgs = buildChuanBiMessagesForDate_(SpreadsheetApp.getActiveSpreadsheet(), targetYmd);
  for (var i = 0; i < msgs.length; i++) {
    sendTelegram_(botToken, chatId, msgs[i]);
  }
}

/* --- Command: /dicho [homnay | ngaymai | tuan] --- */
function buildDiChoReportMessage_(ss, arg) {
  var catalog = readCatalogMapFromSheet_(ss);
  var tracking = readDailyTrackingSummary_(ss);
  var targetYmd = resolveTargetDateArg_(arg || "homnay");
  var tRec = tracking[targetYmd] || { buyTotal: 0, meat: 0, produce: 0, dryPack: 0, waste: 0, entries: 0 };

  var shOrd = ss.getSheetByName(SHEET_NAMES.ORDERS);
  var dayRev = 0;
  if (shOrd && shOrd.getLastRow() >= 2) {
    var oVals = shOrd.getRange(2, 1, shOrd.getLastRow() - 1, 25).getValues();
    for (var i = 0; i < oVals.length; i++) {
      var ordRev = Number(oVals[i][16]) || 0;
      var d1 = normalizeDateStrYmd_(oVals[i][21]);
      var d2 = normalizeDateStrYmd_(oVals[i][23]);
      if (d2) {
        if (d1 === targetYmd) dayRev += Math.round(ordRev * 0.5);
        if (d2 === targetYmd) dayRev += Math.round(ordRev * 0.5);
      } else if (d1 === targetYmd) {
        dayRev += ordRev;
      }
    }
  }

  var alerts = [];
  var missing = [];
  var cKeys = Object.keys(catalog);
  for (var k = 0; k < cKeys.length; k++) {
    var c = catalog[cKeys[k]];
    if (c.category === "Nước uống/Lọc") continue;
    if (!c.hasRealPrice) missing.push(c.name);
    else if (c.priceChangePct > 0.08) alerts.push(c.name + " (+" + Math.round(c.priceChangePct * 100) + "%)");
  }

  return [
    "🧾 <b>TRACKING ĐI CHỢ (" + escapeHtml_(targetYmd) + ")</b>",
    "• Tổng chi chợ cho ngày này: <b>" + fmtVnd_(tRec.buyTotal) + "</b> (" + tRec.entries + " hóa đơn)",
    "  - Thịt: " + fmtVnd_(tRec.meat) + " · Rau &amp; GV tươi: " + fmtVnd_(tRec.produce),
    "  - Gia vị khô &amp; Bao bì: " + fmtVnd_(tRec.dryPack) + (tRec.waste > 0 ? (" · Hủy hỏng: " + fmtVnd_(tRec.waste)) : ""),
    "• Thu đơn giao ngày đó: <b>" + fmtVnd_(dayRev) + "</b>" + (dayRev > 0 ? (" (Chi chợ/Thu: <b>" + Math.round((tRec.buyTotal / dayRev) * 100) + "%</b>)") : ""),
    alerts.length ? ("⚠️ <b>Cảnh báo tăng giá:</b> " + escapeHtml_(alerts.join(", "))) : "✅ Giá chợ không biến động bất thường.",
    missing.length ? ("⏳ <b>Còn thiếu hóa đơn (" + missing.length + "):</b> <i>" + escapeHtml_(missing.join(", ")) + "</i>") : "✅ Độ phủ hóa đơn: 100%!"
  ].join("\n");
}

function handleDiChoReportCommand_(botToken, chatId, text) {
  var arg = text.replace(/^\/?dicho\s*/i, "").trim();
  sendTelegram_(botToken, chatId, buildDiChoReportMessage_(SpreadsheetApp.getActiveSpreadsheet(), arg));
}

function handleShipCommand_(botToken, chatId, text) {
  var m = text.match(/^ship\s+([A-Za-z0-9]+)\s+(\S+)/i);
  if (!m) return sendTelegram_(botToken, chatId, "⚠️ Cú pháp: <code>ship 2412 55k</code>");
  var orderQuery = m[1].trim().toUpperCase();
  var shipFee = parseMoneyToken_(m[2].trim());
  if (shipFee === null || shipFee < 0) return sendTelegram_(botToken, chatId, "⚠️ Tiền ship không hợp lệ.");

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAMES.ORDERS);
  if (!sh || sh.getLastRow() < 2) return sendTelegram_(botToken, chatId, "⚠️ Tab 4_Don_&_COGS chưa có đơn.");

  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 21).getValues();
  var hit = null;
  for (var i = vals.length - 1; i >= 0; i--) {
    var oid = String(vals[i][0] || "").trim().toUpperCase();
    if (oid === orderQuery || oid.slice(-orderQuery.length) === orderQuery) {
      hit = { rowNum: i + 2, id: oid, total: Number(vals[i][16]) || 0 };
      if (oid === orderQuery) break;
    }
  }
  if (!hit) return sendTelegram_(botToken, chatId, "⚠️ Không tìm thấy đơn khớp <code>" + escapeHtml_(orderQuery) + "</code>.");

  sh.getRange(hit.rowNum, 18).setValue(shipFee).setNumberFormat('#,##0"đ"');
  SpreadsheetApp.flush();
  var realCm = Number(sh.getRange(hit.rowNum, 21).getValue()) || 0;
  sendTelegram_(botToken, chatId,
    "🚚 <b>ĐÃ CẬP NHẬT SHIP THỰC (" + escapeHtml_(hit.id) + ")</b>\n" +
    "• Ship thực trả: <b>" + fmtVnd_(shipFee) + "</b>\n" +
    "💵 Lãi đóng góp CM: <b>" + (realCm >= 0 ? "+" : "") + fmtVnd_(realCm) + "</b>"
  );
}

function handleHuyCommand_(botToken, chatId, text) {
  var body = text.replace(/^huy\s+/i, "").trim();
  var tokens = body.split(/\s+/);
  var qtyIdx = -1;
  var qtyObj = null;
  for (var i = 0; i < tokens.length; i++) {
    var parsed = parseQtyToken_(tokens[i]);
    if (parsed !== null) { qtyIdx = i; qtyObj = parsed; break; }
  }
  if (!qtyObj || qtyIdx === 0) return sendTelegram_(botToken, chatId, "⚠️ Cú pháp: <code>huy rau muong 200g heo</code>");
  var rawName = tokens.slice(0, qtyIdx).join(" ").trim();
  var reason = tokens.slice(qtyIdx + 1).join(" ").trim() || "Hỏng/dư";
  var matched = matchCatalogItem_(SpreadsheetApp.getActiveSpreadsheet(), rawName);
  var stdName = matched ? matched.name : capitalizeWords_(rawName);

  var draftToken = "h_" + Utilities.getUuid().slice(0, 12);
  CacheService.getScriptCache().put(draftToken, JSON.stringify({
    standardName: stdName, qty: qtyObj.qty, unit: qtyObj.unit, reason: reason
  }), CACHE_TTL_SEC);

  sendTelegram_(botToken, chatId,
    "🗑️ <b>XÁC NHẬN HỦY ĐỒ</b>\n• Mặt hàng: <b>" + escapeHtml_(stdName) + "</b> · <b>" + qtyObj.qty + qtyObj.unit + "</b>\n• Lý do: " + escapeHtml_(reason),
    { inline_keyboard: [[{ text: "✅ Lưu", callback_data: "save_huy:" + draftToken }, { text: "❌ Hủy", callback_data: "cancel:" + draftToken }]] }
  );
}

function buildStockListMessage_() {
  var catalog = readCatalogMapFromSheet_(SpreadsheetApp.getActiveSpreadsheet());
  var lines = [];
  var totalVal = 0;
  var keys = Object.keys(catalog);
  for (var i = 0; i < keys.length; i++) {
    var c = catalog[keys[i]];
    if (c.stock <= 0) continue;
    var val = c.hasRealPrice ? Math.round((c.stock / (c.convFactor || 1)) * c.unitPriceRecipe) : 0;
    totalVal += val;
    lines.push("• " + escapeHtml_(c.name) + ": <b>" + Math.round(c.stock) + escapeHtml_(c.stockUnit) + "</b>" + (val > 0 ? (" (~" + fmtVnd_(val) + ")") : ""));
  }
  if (!lines.length) return "📦 <b>TỒN KHO HIỆN TẠI: 0đ</b>";
  return "📦 <b>TỒN KHO HIỆN TẠI</b>\n" + lines.join("\n") + "\n───────────────\n💰 Giá trị tồn: <b>" + fmtVnd_(totalVal) + "</b>";
}

function buildCfoReportMessage_(forGemini) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cfo = ss.getSheetByName(SHEET_NAMES.CFO);
  if (!cfo) return "⚠️ Chưa chạy initMamComOpsSheets().";
  SpreadsheetApp.flush();
  var d = function(cell) { return String(cfo.getRange(cell).getDisplayValue() || "0"); };
  var catalog = readCatalogMapFromSheet_(ss);
  var surgeLines = [];
  var missing = [];
  Object.keys(catalog).forEach(function(k) {
    var c = catalog[k];
    if (c.category === "Nước uống/Lọc") return;
    if (!c.hasRealPrice) missing.push(c.name);
    else if (c.priceChangePct !== 0) surgeLines.push(c.name + " (" + (c.priceChangePct > 0 ? "+" : "") + Math.round(c.priceChangePct * 100) + "%)");
  });

  if (forGemini) {
    return [
      "```markdown",
      "# MÂM CƠM — BÁO CÁO TÀI CHÍNH THẬT (ZERO-PII)",
      "- Số đơn: " + d("B5") + " (Khách mới: " + d("B6") + ") · Suất: " + d("B7") + " · Chuyến: " + d("B8") + " · 200g: " + d("B9"),
      "- Doanh thu thuần: " + d("B15") + " | Chi chợ thực: " + d("B16") + " | COGS hóa đơn: " + d("B17"),
      "- Lãi Gộp: " + d("B18") + " (" + d("C18") + ") | Lãi CM: " + d("B22") + " (" + d("C22") + ")",
      "- Độ phủ hóa đơn thật: " + d("B28"),
      "- Biến động giá chợ: " + (surgeLines.length ? surgeLines.join(", ") : "Ổn định"),
      "- Thiếu hóa đơn: " + (missing.length ? missing.join(", ") : "Đủ 100%"),
      "```"
    ].join("\n");
  }

  return [
    "📊 <b>BÁO CÁO P&amp;L THẬT MÂM CƠM</b>",
    "• Quy mô: <b>" + escapeHtml_(d("B5")) + " đơn</b> · " + escapeHtml_(d("B7")) + " suất · 200g: <b>" + escapeHtml_(d("B9")) + "</b>",
    "• Doanh thu thuần: <b>" + escapeHtml_(d("B15")) + "</b>",
    "• Chi chợ thực: <b>" + escapeHtml_(d("B16")) + "</b> · Lãi Gộp: <b>" + escapeHtml_(d("B18")) + " (" + escapeHtml_(d("C18")) + ")</b>",
    "• Lãi CM: <b>" + escapeHtml_(d("B22")) + " (" + escapeHtml_(d("C22")) + ")</b>",
    "• Độ phủ hóa đơn thật: <b>" + escapeHtml_(d("B28")) + "</b>"
  ].join("\n");
}

function buildHelpMessage_() {
  return [
    "🧾 <b>TRỢ LÝ BẾP &amp; TÀI CHÍNH MÂM CƠM (AI + SHEETS)</b>",
    "• Bấm nhanh nút bên dưới: <b>📋 Chuẩn bị hôm nay / mai</b> · <b>🛒 Tiền chợ tuần này</b> · <b>📊 Lãi lỗ tháng này</b>",
    "• <b>Nhắn / Ghi âm / Chụp ảnh hóa đơn tự nhiên:</b>",
    "  <i>\"Sáng mua ba chỉ 56k 410g, rau dền 10k 300g, ship đơn chị Lan 45k\"</i>",
    "• <b>Hỏi đáp số liệu thật:</b> <i>\"Tuần này đi chợ hết bao nhiêu?\", \"Món nào chưa có giá?\", \"Hôm nay mấy đơn?\"</i>",
    "• Lệnh cũ vẫn giữ: <code>/chuanbi</code> · <code>/dicho</code> · <code>/baocao</code> · <code>ton</code>"
  ].join("\n");
}

/* ============================================================================
 * 4B. AI OPS CHIEF, MORNING TRIGGER (06:05) & NATURAL VOICE/PHOTO FINANCE LOGGING
 * ============================================================================ */

function getMainReplyKeyboard_() {
  return {
    keyboard: [
      [{ text: "📋 Chuẩn bị hôm nay" }, { text: "📋 Chuẩn bị mai" }],
      [{ text: "🛒 Tiền chợ tuần này" }, { text: "📊 Lãi lỗ tháng này" }]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

function sendTelegramChatAction_(token, chatId, action) {
  try {
    UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/sendChatAction", {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify({ chat_id: chatId, action: action || "typing" }),
      muteHttpExceptions: true
    });
  } catch (e) {}
}

/**
 * Chạy tay 1 lần để đặt lịch tự động gửi Kế hoạch Bếp mỗi sáng 06:05 (giờ Việt Nam UTC+7).
 * Ngày không có đơn -> Bot im lặng (0 spam).
 */
function setupDailyMorningTrigger() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === "sendMorningKitchenBrief_") {
      ScriptApp.deleteTrigger(existing[i]);
    }
  }
  ScriptApp.newTrigger("sendMorningKitchenBrief_")
    .timeBased()
    .everyDays(1)
    .atHour(6)
    .nearMinute(5)
    .inTimezone("Asia/Ho_Chi_Minh")
    .create();
  Logger.log("✓ Đã cài lịch gửi Kế hoạch Bếp hàng ngày lúc 06:05 (Asia/Ho_Chi_Minh).");
}

function sendMorningKitchenBrief_() {
  var props = PropertiesService.getScriptProperties();
  var botToken = props.getProperty("TELEGRAM_BOT_TOKEN");
  var allowedChatId = String(props.getProperty("ALLOWED_CHAT_ID") || "").trim();
  if (!botToken || !allowedChatId) return;

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var todayYmd = formatDateVN_(new Date());
  var ctx = buildDailyPrepContext_(ss, todayYmd);
  if (!ctx.batchCount) {
    Logger.log("06:05 AM: Không có đơn giao hôm nay (" + todayYmd + ") -> Im lặng.");
    return;
  }
  var msgs = generateFastPrepGuideWithAI_(ctx);
  for (var i = 0; i < msgs.length; i++) {
    sendTelegram_(botToken, allowedChatId, msgs[i]);
  }
}

function handleAiPrepPlanCommand_(botToken, chatId, targetYmd) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ctx = buildDailyPrepContext_(ss, targetYmd);
  var msgs = generateFastPrepGuideWithAI_(ctx);
  for (var i = 0; i < msgs.length; i++) {
    sendTelegram_(botToken, chatId, msgs[i]);
  }
}

/**
 * Code tính cứng 100% ngữ cảnh chuẩn bị bếp (KHÔNG để AI tự cộng số liệu).
 */
function buildDailyPrepContext_(ss, targetDateStr) {
  var targetYmd = resolveTargetDateArg_(targetDateStr || formatDateVN_(new Date()));
  var recipes = readRecipesFromSheet_(ss);
  var catalog = readCatalogMapFromSheet_(ss);
  var batches = collectScheduledBatchesForDate_(ss, targetYmd);

  var bagCounts = { tp: 0, ckTo: 0, ckNho: 0, bao: 0 };
  var marketMap = {};
  var eveningMap = {};
  var freshPrepMap = {};
  var meatVariantMap = {};
  var extraMeatOrders = [];
  var kitchenNotes = [];
  var shipGroupBuckets = {};
  var morningBatches = [];
  var eveningBatches = [];
  var totalOrderRev = 0;
  var totalRealCogs = 0;

  for (var b = 0; b < batches.length; b++) {
    var batch = batches[b];
    totalOrderRev += batch.proRatedRev;
    var isMorningShift = batch.sortMin < 14 * 60;
    if (isMorningShift) morningBatches.push(batch);
    else eveningBatches.push(batch);

    var sgKey = batch.deliveryTime + " · " + batch.route;
    if (!shipGroupBuckets[sgKey]) shipGroupBuckets[sgKey] = [];
    shipGroupBuckets[sgKey].push("#" + batch.orderId + (batch.district ? (" (" + batch.district + ")") : ""));

    if (batch.customerSummary) {
      kitchenNotes.push("#" + batch.orderId + " (" + batch.deliveryTime + "): " + batch.customerSummary);
    }

    batch._resolvedDishes = [];
    for (var d = 0; d < batch.dishes.length; d++) {
      var rawDish = batch.dishes[d];
      var isExtra = /\[200g\s*th[ịi]t\]/i.test(rawDish);
      var rec = matchRecipeByDishName_(rawDish, recipes);
      var ppl = batch.people;
      var pIdx = Math.min(4, Math.max(1, ppl)) - 1;
      var extraScale = ppl > 4 ? (ppl / 4) : 1;
      var cogs = calcRealDishCogsFromCatalog_(rawDish, ppl, isExtra, recipes, catalog);
      totalRealCogs += cogs.nlCost + cogs.packCost;

      if (isExtra) {
        extraMeatOrders.push("#" + batch.orderId + " · " + (rec ? rec.name : rawDish) + " (" + ppl + "N)");
      }
      batch._resolvedDishes.push({ name: rec ? rec.name : rawDish, isExtra: isExtra });
      if (!rec) continue;

      var seenBagPerDish = {};
      for (var r = 0; r < rec.rows.length; r++) {
        var row = rec.rows[r];
        var qty = (Number(row.q[pIdx]) || 0) * extraScale + (isExtra && row.isMainMeat ? 50 * ppl : 0);
        var catItem = catalog[row.item];

        var bUid = row.bagType + "|" + row.bagCode;
        if (!seenBagPerDish[bUid]) {
          seenBagPerDish[bUid] = true;
          var lowBt = stripDiacritics_(row.bagType).toLowerCase();
          if (lowBt.indexOf("thuc pham") !== -1) bagCounts.tp++;
          else if (lowBt.indexOf("to") !== -1) bagCounts.ckTo++;
          else if (lowBt.indexOf("nho") !== -1 || lowBt.indexOf("chan khong") !== -1) bagCounts.ckNho++;
          else if (lowBt.indexOf("giay") !== -1) bagCounts.bao++;
        }

        if (row.step === "Tối") {
          var evKey = rec.code + "|" + ppl + "N|" + row.bagCode + "|" + row.bagType;
          if (!eveningMap[evKey]) {
            eveningMap[evKey] = {
              dishName: rec.name,
              people: ppl,
              bagType: row.bagType,
              bagCode: row.bagCode,
              count: 0,
              lines: [],
              _seen: {}
            };
          }
          if (!eveningMap[evKey]._seen[row.item]) {
            eveningMap[evKey]._seen[row.item] = true;
            var mlVal = (row.unit === "thìa") ? (qty * SPOON_TO_ML) : qty;
            eveningMap[evKey].lines.push(row.item + ": " + qty + " thìa (" + mlVal + "ml)");
          }
        } else {
          var yPct = (catItem && catItem.yieldPct > 0 && catItem.yieldPct <= 1) ? catItem.yieldPct : 1;
          var rawMarketQty = qty / yPct;
          var mKey = row.item + "|" + row.unit;
          if (!marketMap[mKey]) {
            marketMap[mKey] = {
              item: row.item,
              category: (catItem && catItem.category) || "Khác",
              unit: row.unit,
              netQty: 0,
              rawQty: 0,
              yieldPct: yPct,
              hasRealPrice: Boolean(catItem && catItem.hasRealPrice),
              unitPriceRecipe: (catItem && catItem.unitPriceRecipe) || 0
            };
          }
          marketMap[mKey].netQty += qty;
          marketMap[mKey].rawQty += rawMarketQty;

          if (row.isMainMeat) {
            var mvKey = row.item + "|" + (isExtra ? "200g" : "150g");
            if (!meatVariantMap[mvKey]) {
              meatVariantMap[mvKey] = { item: row.item, tier: isExtra ? "200g THỊT" : "150g chuẩn", bags: 0, netQty: 0, unit: row.unit };
            }
            meatVariantMap[mvKey].bags++;
            meatVariantMap[mvKey].netQty += qty;
          } else {
            if (!freshPrepMap[mKey]) {
              freshPrepMap[mKey] = { item: row.item, unit: row.unit, totalNetQty: 0, dishCount: 0, _dishes: {} };
            }
            freshPrepMap[mKey].totalNetQty += qty;
            if (!freshPrepMap[mKey]._dishes[rec.code + "|" + d + "|" + b]) {
              freshPrepMap[mKey]._dishes[rec.code + "|" + d + "|" + b] = true;
              freshPrepMap[mKey].dishCount++;
            }
          }
        }
      }

      var evDishSeen = {};
      for (var er = 0; er < rec.rows.length; er++) {
        if (rec.rows[er].step !== "Tối") continue;
        var ek = rec.code + "|" + ppl + "N|" + rec.rows[er].bagCode + "|" + rec.rows[er].bagType;
        if (!evDishSeen[ek]) {
          evDishSeen[ek] = true;
          eveningMap[ek].count++;
        }
      }
    }
  }

  var marketMeat = [];
  var marketProduce = [];
  var estMarketCost = 0;
  var missingCostItems = [];
  Object.keys(marketMap).sort().forEach(function(k) {
    var mk = marketMap[k];
    var lineCost = mk.hasRealPrice ? Math.round(mk.netQty * mk.unitPriceRecipe) : 0;
    estMarketCost += lineCost;
    if (!mk.hasRealPrice) missingCostItems.push(mk.item);
    var entry = {
      item: mk.item,
      category: mk.category,
      qtyText: formatSmartMarketQty_(mk.rawQty, mk.unit),
      netQty: Math.round(mk.netQty * 10) / 10,
      unit: mk.unit,
      estCost: lineCost,
      hasRealPrice: mk.hasRealPrice
    };
    if (mk.category === "Thịt") marketMeat.push(entry);
    else marketProduce.push(entry);
  });

  var sharedProduceBatching = [];
  Object.keys(freshPrepMap).forEach(function(k) {
    var fp = freshPrepMap[k];
    if (fp.dishCount >= 2) {
      sharedProduceBatching.push({ item: fp.item, totalNet: fp.totalNetQty + (fp.unit === "g" ? "g" : " " + fp.unit), appearsInDishes: fp.dishCount });
    }
  });

  var packetGroups = [];
  Object.keys(eveningMap).forEach(function(k) {
    var ev = eveningMap[k];
    packetGroups.push({
      bagCode: ev.bagCode,
      bagType: ev.bagType,
      dishName: ev.dishName,
      people: ev.people,
      count: ev.count,
      lines: ev.lines
    });
  });

  var shipGroups = [];
  Object.keys(shipGroupBuckets).forEach(function(sgk) {
    if (shipGroupBuckets[sgk].length >= 2) {
      shipGroups.push({ slotAndRoute: sgk, orders: shipGroupBuckets[sgk] });
    }
  });

  var meatPrepSummary = Object.keys(meatVariantMap).map(function(k) { return meatVariantMap[k]; });

  return {
    dateYmd: targetYmd,
    batchCount: batches.length,
    morningCount: morningBatches.length,
    eveningCount: eveningBatches.length,
    batches: batches,
    morningBatches: morningBatches,
    eveningBatches: eveningBatches,
    bagCounts: bagCounts,
    marketMeat: marketMeat,
    marketProduce: marketProduce,
    estMarketCost: estMarketCost,
    missingCostItems: missingCostItems,
    packetGroups: packetGroups,
    sharedProduceBatching: sharedProduceBatching,
    meatPrepSummary: meatPrepSummary,
    extraMeatOrders: extraMeatOrders,
    kitchenNotes: kitchenNotes,
    shipGroups: shipGroups,
    totalOrderRev: totalOrderRev,
    totalRealCogs: totalRealCogs
  };
}

function formatPrepOrderListLines_(ctx) {
  var formatSection = function(title, arr) {
    if (!arr.length) return "";
    var out = ["<b>" + title + "</b>"];
    for (var i = 0; i < arr.length; i++) {
      var b = arr[i];
      var dStr = b._resolvedDishes.map(function(d) {
        return escapeHtml_(d.name) + (d.isExtra ? " 🔴<b>[200g]</b>" : "");
      }).join(" + ");
      out.push(
        "• <code>" + escapeHtml_(b.deliveryTime) + "</code> · [" + escapeHtml_(b.route) + "] · <code>#" + escapeHtml_(b.orderId) + "</code> (" + b.people + "N" +
        (b.batchCount >= 2 ? (" · Đ" + b.batchNum + "/" + b.batchCount) : "") + "): " + dStr +
        (b.customerSummary ? ("\n  ↳ <i>" + escapeHtml_(b.customerSummary) + "</i>") : "")
      );
    }
    return out.join("\n");
  };
  var parts = [];
  var sMorning = formatSection("☀️ CA SÁNG (10:30–12:30 — xong túi trước 10:10):", ctx.morningBatches);
  var sEvening = formatSection("🌆 CA CHIỀU (16:30–20:30 — xong túi trước 15:30):", ctx.eveningBatches);
  if (sMorning) parts.push(sMorning);
  if (sEvening) parts.push(sEvening);
  return parts.join("\n\n");
}

function buildHardFallbackPrepChecklist_(ctx) {
  var steps = ["⚡ <b>LỘ TRÌNH ĐỨNG BẾP NHANH NHẤT (" + escapeHtml_(ctx.dateYmd) + ")</b>"];
  steps.push("<b>1. Gia vị:</b> Xếp <b>" + ctx.bagCounts.ckTo + " CK To + " + ctx.bagCounts.ckNho + " CK Nhỏ</b> ra bàn, múc một lèo theo từng loại gia vị (ưu tiên xong Ca sáng trước).");

  if (ctx.sharedProduceBatching.length) {
    var sp = ctx.sharedProduceBatching.map(function(x) { return escapeHtml_(x.item) + " (" + escapeHtml_(x.totalNet) + " cho " + x.appearsInDishes + " món)"; });
    steps.push("<b>2. Rau &amp; hành tỏi (Sạch trước):</b> Rửa/bóc gộp 1 lèo: " + sp.join(", ") + ".");
  } else {
    steps.push("<b>2. Rau &amp; gia vị tươi:</b> Rửa sạch, để ráo và chia hết vào Túi TP2 / CK To trước khi động vào thịt sống.");
  }

  if (ctx.meatPrepSummary.length) {
    var ms = ctx.meatPrepSummary.map(function(m) {
      return escapeHtml_(m.item) + " <b>" + m.netQty + m.unit + "</b> (" + m.bags + " túi " + escapeHtml_(m.tier) + ")";
    });
    steps.push("<b>3. Cân thịt (Sống sau):</b> " + ms.join(" · ") + " — chia hết túi 150g trước, dồn túi 🔴 200g THỊT sau cùng.");
  }

  var alerts = [];
  if (ctx.extraMeatOrders.length) alerts.push("🔴 <b>200g THỊT:</b> " + escapeHtml_(ctx.extraMeatOrders.join(" | ")));
  if (ctx.kitchenNotes.length) alerts.push("📝 <b>Ghi chú khách:</b> " + escapeHtml_(ctx.kitchenNotes.join(" | ")));
  if (ctx.shipGroups.length) {
    var sgTxt = ctx.shipGroups.map(function(g) { return g.slotAndRoute + " → " + g.orders.join(", "); });
    alerts.push("🚚 <b>Ghép chuyến ship:</b> " + escapeHtml_(sgTxt.join(" ; ")));
  }
  if (alerts.length) steps.push("<b>4. Cảnh báo &amp; Ship:</b>\n" + alerts.join("\n"));

  return steps.join("\n");
}

function generateFastPrepGuideWithAI_(ctx) {
  if (!ctx || !ctx.batchCount) {
    return ["📋 <b>KẾ HOẠCH BẾP (" + escapeHtml_(ctx ? ctx.dateYmd : "") + ")</b>\nChưa có đơn thanh toán nào giao vào ngày này."];
  }

  // TIN 1: Số liệu cứng 100% Đi chợ + Túi + Gia vị
  var msg1 = [
    "🛒 <b>ĐI CHỢ &amp; GIA VỊ NGÀY " + escapeHtml_(ctx.dateYmd) + " (" + ctx.batchCount + " đơn" +
    (ctx.morningCount ? (" · " + ctx.morningCount + " Ca sáng") : "") +
    (ctx.eveningCount ? (" · " + ctx.eveningCount + " Ca chiều") : "") + ")</b>"
  ];
  if (ctx.marketMeat.length) {
    msg1.push("🥩 <b>Thịt &amp; Trứng:</b> " + ctx.marketMeat.map(function(m) {
      return "<b>" + escapeHtml_(m.item) + " " + escapeHtml_(m.qtyText) + "</b>" + (m.hasRealPrice ? (" (~" + fmtVnd_(m.estCost) + ")") : " (⏳)");
    }).join(" · "));
  }
  if (ctx.marketProduce.length) {
    msg1.push("🥬 <b>Rau củ &amp; GV tươi:</b> " + ctx.marketProduce.map(function(p) {
      return escapeHtml_(p.item) + " <b>" + escapeHtml_(p.qtyText) + "</b>" + (p.hasRealPrice ? (" (~" + fmtVnd_(p.estCost) + ")") : "");
    }).join(" · "));
  }
  msg1.push("💵 Dự chi chợ thật: <b>" + fmtVnd_(ctx.estMarketCost) + "</b>" +
    (ctx.missingCostItems.length ? (" · ⏳ Chưa có hóa đơn: <i>" + escapeHtml_(ctx.missingCostItems.join(", ")) + "</i>") : ""));
  msg1.push(
    "👜 <b>Rút sẵn túi:</b> <b>" + ctx.bagCounts.tp + " Túi TP</b> · <b>" + ctx.bagCounts.ckTo + " CK To</b> · <b>" +
    ctx.bagCounts.ckNho + " CK Nhỏ</b>" + (ctx.bagCounts.bao > 0 ? (" · <b>" + ctx.bagCounts.bao + " Giấy báo</b>") : "")
  );
  if (ctx.packetGroups.length) {
    msg1.push("🌙 <b>Đóng túi gia vị:</b>");
    for (var i = 0; i < ctx.packetGroups.length; i++) {
      var pg = ctx.packetGroups[i];
      msg1.push("• <b>" + escapeHtml_(pg.bagCode) + "</b> (" + escapeHtml_(pg.bagType) + " · " + pg.people + "N ×" + pg.count + "): " + escapeHtml_(pg.lines.join(" | ")));
    }
  }

  // TIN 2: Kịch bản AI gom mẻ tối đa ~20 dòng + danh sách đơn theo ca
  var aiInput = {
    dateYmd: ctx.dateYmd,
    morningCount: ctx.morningCount,
    eveningCount: ctx.eveningCount,
    bagCounts: ctx.bagCounts,
    sharedProduceBatching: ctx.sharedProduceBatching,
    meatPrepSummary: ctx.meatPrepSummary,
    packetGroups: ctx.packetGroups,
    extraMeatOrders: ctx.extraMeatOrders,
    kitchenNotes: ctx.kitchenNotes,
    shipGroups: ctx.shipGroups
  };

  var prompt = [
    "Bạn là Bếp Trưởng Mâm Cơm. Dựa CHÍNH XÁC vào JSON số liệu cứng bên dưới, hãy viết kịch bản đứng bếp siêu gọn (tối đa 16 dòng) bằng tiếng Việt dùng Telegram HTML (<b>, <i>, <code>).",
    "TUYỆT ĐỐI KHÔNG tự bịa hay sửa bất kỳ con số gram/thìa/đơn nào. Không dùng markdown **.",
    "Trình bày đúng 4 mục ngắn:",
    "1) Đóng gia vị gom mẻ (gom chai sốt/hạt nêm dùng chung).",
    "2) Sơ chế rau & hành tỏi sạch trước (gom các nguyên liệu trùng).",
    "3) Cân & chia thịt sống sau (chia hết túi 150g trước -> đánh dấu đỏ 🔴 200g THỊT sau).",
    "4) Cảnh báo 🔴 200g THỊT, Ghi chú khách, ưu tiên xong Ca sáng trước 10:10 nếu có, và gợi ý ghép chuyến ship nếu shipGroups có.",
    "JSON:",
    JSON.stringify(aiInput)
  ].join("\n");

  var aiGuide = callGeminiApi_(prompt, null, false);
  var routeText = aiGuide
    ? sanitizeTelegramHtml_(aiGuide)
    : buildHardFallbackPrepChecklist_(ctx);

  var msg2 = [
    "⚡ <b>KỊCH BẢN SƠ CHẾ NHANH (" + escapeHtml_(ctx.dateYmd) + ")</b>",
    routeText,
    "───────────────",
    formatPrepOrderListLines_(ctx),
    "───────────────\n💰 Thu ngày: <b>" + fmtVnd_(ctx.totalOrderRev) + "</b> · COGS thật: <b>" + fmtVnd_(ctx.totalRealCogs) + "</b>"
  ].join("\n");

  return [msg1.join("\n"), msg2];
}

/* ============================================================================
 * 4C. GEMINI MULTIMODAL CLIENT & NATURAL LOGGING / QA ROUTER
 * ============================================================================ */

function getGeminiApiKey_() {
  return String(PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY") || "").trim();
}

function hasGeminiAccess_() {
  if (getGeminiApiKey_()) return true;
  return Boolean(String(PropertiesService.getScriptProperties().getProperty("WEBHOOK_SECRET") || "").trim());
}

function callGeminiApi_(promptText, mediaPart, expectJson) {
  var apiKey = getGeminiApiKey_();
  var parts = [{ text: promptText }];
  if (mediaPart && mediaPart.data && mediaPart.mimeType) {
    parts.push({ inline_data: { mime_type: mediaPart.mimeType, data: mediaPart.data } });
  }

  var payload = {
    contents: [{ parts: parts }],
    generationConfig: {
      temperature: expectJson ? 0.1 : 0.2,
      maxOutputTokens: expectJson ? 1000 : 700
    }
  };
  if (expectJson) payload.generationConfig.responseMimeType = "application/json";

  if (apiKey) {
    try {
      var directUrl = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";
      var res = UrlFetchApp.fetch(directUrl, {
        method: "post",
        contentType: "application/json",
        headers: { "x-goog-api-key": apiKey },
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });
      if (res.getResponseCode() >= 200 && res.getResponseCode() < 300) {
        var json = JSON.parse(res.getContentText() || "{}");
        var txt = json && json.candidates && json.candidates[0] && json.candidates[0].content &&
          json.candidates[0].content.parts && json.candidates[0].content.parts[0] && json.candidates[0].content.parts[0].text;
        if (txt) return String(txt).trim();
      }
    } catch (e) {}
  }

  // Fallback tự động qua Vercel ops_gemini relay (đọc GEMINI_API_KEY trên Vercel, bảo mật qua WEBHOOK_SECRET)
  var webhookSecret = String(PropertiesService.getScriptProperties().getProperty("WEBHOOK_SECRET") || "").trim();
  if (!webhookSecret) return null;
  var proxyUrl = String(PropertiesService.getScriptProperties().getProperty("GEMINI_PROXY_URL") || "https://mamcomvn.vercel.app/api/admin?action=ops_gemini").trim();
  try {
    var pRes = UrlFetchApp.fetch(proxyUrl, {
      method: "post",
      contentType: "application/json",
      headers: { "x-mamcom-webhook-secret": webhookSecret },
      payload: JSON.stringify({
        promptText: promptText,
        mediaPart: mediaPart || null,
        expectJson: Boolean(expectJson)
      }),
      muteHttpExceptions: true
    });
    if (pRes.getResponseCode() < 200 || pRes.getResponseCode() >= 300) return null;
    var pJson = JSON.parse(pRes.getContentText() || "{}");
    return (pJson && pJson.ok && pJson.text) ? String(pJson.text).trim() : null;
  } catch (e) {
    return null;
  }
}

function fetchTelegramMediaInlineData_(botToken, fileId, defaultMime) {
  if (!botToken || !fileId) return null;
  try {
    var metaRes = UrlFetchApp.fetch("https://api.telegram.org/bot" + botToken + "/getFile?file_id=" + encodeURIComponent(fileId), {
      muteHttpExceptions: true
    });
    var meta = JSON.parse(metaRes.getContentText() || "{}");
    var fPath = meta && meta.result && meta.result.file_path;
    var fSize = Number(meta && meta.result && meta.result.file_size) || 0;
    if (!fPath || fSize > 3 * 1024 * 1024) return null;

    var dlRes = UrlFetchApp.fetch("https://api.telegram.org/file/bot" + botToken + "/" + fPath, {
      muteHttpExceptions: true
    });
    if (dlRes.getResponseCode() !== 200) return null;
    var blob = dlRes.getBlob();
    var mime = defaultMime || blob.getContentType() || "application/octet-stream";
    if (/\.oga$|\.ogg$/i.test(fPath)) mime = "audio/ogg";
    else if (/\.mp3$/i.test(fPath)) mime = "audio/mp3";
    else if (/\.png$/i.test(fPath)) mime = "image/png";
    else if (/\.jpe?g$/i.test(fPath)) mime = "image/jpeg";
    return { mimeType: mime, data: Utilities.base64Encode(blob.getBytes()) };
  } catch (e) {
    return null;
  }
}

function collectFinanceAnalyticsContext_(ss) {
  var todayYmd = formatDateVN_(new Date());
  var weekStartYmd = formatDateVN_(new Date(Date.now() - 6 * 86400000));
  var monthPrefix = todayYmd.slice(0, 7);

  var catalog = readCatalogMapFromSheet_(ss);
  var recipes = readRecipesFromSheet_(ss);
  var missing = [];
  var surges = [];
  var stockItems = [];
  Object.keys(catalog).forEach(function(k) {
    var c = catalog[k];
    if (c.category === "Nước uống/Lọc") return;
    if (!c.hasRealPrice) missing.push(c.name);
    else if (Math.abs(c.priceChangePct) >= 0.05) {
      surges.push(c.name + " (" + (c.priceChangePct > 0 ? "+" : "") + Math.round(c.priceChangePct * 100) + "%)");
    }
    if (c.stock > 0) stockItems.push(c.name + ": " + Math.round(c.stock) + c.stockUnit);
  });

  var weekMarketSpend = 0;
  var monthMarketSpend = 0;
  var monthWaste = 0;
  var shT = ss.getSheetByName(SHEET_NAMES.TRACKING);
  if (shT && shT.getLastRow() >= 2) {
    var tVals = shT.getRange(2, 1, shT.getLastRow() - 1, 13).getValues();
    for (var i = 0; i < tVals.length; i++) {
      var dStr = normalizeDateStrYmd_(tVals[i][1]) || normalizeDateStrYmd_(tVals[i][2]) || String(tVals[i][0] || "").slice(0, 10);
      var kind = String(tVals[i][3] || "");
      var cost = Number(tVals[i][6]) || 0;
      if (kind === "Mua") {
        if (dStr >= weekStartYmd && dStr <= todayYmd) weekMarketSpend += cost;
        if (dStr.indexOf(monthPrefix) === 0) monthMarketSpend += cost;
      } else if (kind === "Hủy" && dStr.indexOf(monthPrefix) === 0) {
        monthWaste += cost;
      }
    }
  }

  var recentOrders = [];
  var monthRevenue = 0;
  var monthRealShip = 0;
  var monthRealCogs = 0;
  var monthPackCost = 0;
  var monthOrderCount = 0;
  var shO = ss.getSheetByName(SHEET_NAMES.ORDERS);
  if (shO && shO.getLastRow() >= 2) {
    var oVals = shO.getRange(2, 1, shO.getLastRow() - 1, 26).getValues();
    var col27 = [];
    try { col27 = shO.getRange(2, 27, shO.getLastRow() - 1, 1).getValues(); } catch (e) {}
    for (var j = 0; j < oVals.length; j++) {
      var o = oVals[j];
      var oId = String(o[0] || "").trim();
      if (!oId) continue;
      var d1 = normalizeDateStrYmd_(o[21]);
      var rev = Number(o[16]) || 0;
      if (d1.indexOf(monthPrefix) === 0 || normalizeDateStrYmd_(o[1]).indexOf(monthPrefix) === 0) {
        monthOrderCount++;
        monthRevenue += rev;
        monthRealShip += Number(o[17]) || 0;
        monthRealCogs += Number(o[18]) || 0;
        monthPackCost += Number(o[19]) || 0;
      }
      if (j >= Math.max(0, oVals.length - 15)) {
        recentOrders.push({
          rowNum: j + 2,
          orderId: oId,
          district: String(o[4] || ""),
          deliveryDate: d1,
          total: rev,
          customer: String((col27[j] && col27[j][0]) || "")
        });
      }
    }
  }

  var dishCogs2N = recipes.map(function(rec) {
    var c2 = calcRealDishCogsFromCatalog_(rec.name, 2, false, recipes, catalog);
    return { dish: rec.name, cogs2N: c2.nlCost + c2.packCost, incomplete: c2.hasMissing };
  });

  return {
    todayYmd: todayYmd,
    weekStartYmd: weekStartYmd,
    monthPrefix: monthPrefix,
    weekMarketSpend: weekMarketSpend,
    monthOrderCount: monthOrderCount,
    monthRevenue: monthRevenue,
    monthMarketSpend: monthMarketSpend,
    monthRealCogs: monthRealCogs,
    monthRealShip: monthRealShip,
    monthPackCost: monthPackCost,
    monthWaste: monthWaste,
    monthGrossProfitByMarket: monthRevenue - monthMarketSpend,
    monthCmProfit: monthRevenue - monthMarketSpend - monthRealShip - monthPackCost - monthWaste,
    missingPriceCount: missing.length,
    missingPriceItems: missing,
    priceSurges: surges,
    stockItems: stockItems,
    dishCogs2N: dishCogs2N,
    recentOrders: recentOrders
  };
}

function handleWeeklyMarketSummary_(botToken, chatId) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ctx = collectFinanceAnalyticsContext_(ss);
  var lines = [
    "🛒 <b>TIỀN CHỢ 7 NGÀY (" + escapeHtml_(ctx.weekStartYmd) + " → " + escapeHtml_(ctx.todayYmd) + ")</b>",
    "• Tổng tiền đi chợ thực đã ghi: <b>" + fmtVnd_(ctx.weekMarketSpend) + "</b>",
    ctx.priceSurges.length ? ("⚠️ <b>Biến động giá:</b> " + escapeHtml_(ctx.priceSurges.join(", "))) : "✅ Giá chợ không biến động mạnh.",
    ctx.missingPriceCount ? ("⏳ <b>Còn thiếu hóa đơn (" + ctx.missingPriceCount + "):</b> <i>" + escapeHtml_(ctx.missingPriceItems.join(", ")) + "</i>") : "✅ Đủ 100% hóa đơn thật!"
  ];
  sendTelegram_(botToken, chatId, lines.join("\n"));
}

function handleMonthlyPnlSummary_(botToken, chatId) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ctx = collectFinanceAnalyticsContext_(ss);
  var cmPct = ctx.monthRevenue > 0 ? Math.round((ctx.monthCmProfit / ctx.monthRevenue) * 1000) / 10 : 0;
  var lines = [
    "📊 <b>LÃI LỖ THẬT THÁNG " + escapeHtml_(ctx.monthPrefix) + "</b>",
    "• Số đơn: <b>" + ctx.monthOrderCount + " đơn</b> · Doanh thu: <b>" + fmtVnd_(ctx.monthRevenue) + "</b>",
    "• Chi đi chợ thật: <b>" + fmtVnd_(ctx.monthMarketSpend) + "</b> (COGS hóa đơn: " + fmtVnd_(ctx.monthRealCogs) + ")",
    "• Ship thực: <b>" + fmtVnd_(ctx.monthRealShip) + "</b> · Bao bì: " + fmtVnd_(ctx.monthPackCost) + " · Hủy: " + fmtVnd_(ctx.monthWaste),
    "💵 <b>Lãi CM tháng này:</b> <b>" + (ctx.monthCmProfit >= 0 ? "+" : "") + fmtVnd_(ctx.monthCmProfit) + " (" + cmPct + "%)</b>",
    ctx.missingPriceCount ? ("⏳ Còn " + ctx.missingPriceCount + " NL chưa có hóa đơn thật.") : "✅ Đủ 100% hóa đơn."
  ];
  sendTelegram_(botToken, chatId, lines.join("\n"));
}

function matchOrderRowForShip_(ss, queryStr, ordersList) {
  var qRaw = String(queryStr || "").trim();
  if (!qRaw) return null;
  var qNorm = stripDiacritics_(qRaw).toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  qNorm = qNorm.replace(/^(don hang|don|ma don|ma|khach hang|khach)\s+/g, "").trim();
  var digits = qRaw.replace(/\D/g, "");

  var list = ordersList;
  if (!list) {
    var sh = ss.getSheetByName(SHEET_NAMES.ORDERS);
    if (!sh || sh.getLastRow() < 2) return null;
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 22).getValues();
    var col27 = [];
    try { col27 = sh.getRange(2, 27, sh.getLastRow() - 1, 1).getValues(); } catch (e) {}
    list = [];
    for (var i = 0; i < vals.length; i++) {
      list.push({
        rowNum: i + 2,
        orderId: String(vals[i][0] || "").trim().toUpperCase(),
        district: String(vals[i][4] || "").trim(),
        deliveryDate: normalizeDateStrYmd_(vals[i][21]),
        total: Number(vals[i][16]) || 0,
        customer: String((col27[i] && col27[i][0]) || "").trim()
      });
    }
  }

  for (var j = list.length - 1; j >= 0; j--) {
    var o = list[j];
    if (digits.length >= 3 && o.orderId.indexOf(digits) !== -1) return o;
  }
  for (var k = list.length - 1; k >= 0; k--) {
    var o2 = list[k];
    var hay = stripDiacritics_(o2.orderId + " " + o2.customer + " " + o2.district).toLowerCase();
    if (qNorm && hay.indexOf(qNorm) !== -1) return o2;
  }
  var qWords = qNorm.split(/\s+/).filter(function(w) { return w.length >= 2 && w !== "chi" && w !== "anh" && w !== "em"; });
  if (qWords.length) {
    for (var m = list.length - 1; m >= 0; m--) {
      var o3 = list[m];
      var hay3 = stripDiacritics_(o3.orderId + " " + o3.customer + " " + o3.district).toLowerCase();
      var allHit = true;
      for (var w = 0; w < qWords.length; w++) {
        if (hay3.indexOf(qWords[w]) === -1) { allHit = false; break; }
      }
      if (allHit) return o3;
    }
  }
  return null;
}

function buildNormalizedAiBatchDraft_(ss, rawItems, recentOrders) {
  var entries = [];
  var previewLines = [];
  var todayYmd = formatDateVN_(new Date());

  for (var i = 0; i < rawItems.length; i++) {
    var it = rawItems[i] || {};
    var type = String(it.type || "").toLowerCase().trim();

    if (type === "mua") {
      var matched = matchCatalogItem_(ss, it.itemQuery || "");
      var stdName = matched ? matched.name : capitalizeWords_(it.itemQuery || "Mặt hàng");
      var cat = matched ? matched.category : "Khác";
      var cost = Math.round(Number(it.cost) || 0);
      var qObj = normalizeQtyUnit_(it.buyQty || it.actualQty || 1, it.unit || (matched ? matched.stockUnit : "g"));
      var actObj = it.actualQty ? normalizeQtyUnit_(it.actualQty, it.unit || qObj.unit) : qObj;
      var forDate = it.forDate ? resolveTargetDateArg_(it.forDate) : todayYmd;
      var yieldPct = qObj.qty > 0 ? Math.round((actObj.qty / qObj.qty) * 1000) / 10 : 100;
      var uPrice = actObj.qty > 0 ? (cost / actObj.qty) : 0;
      if (cost <= 0 || qObj.qty <= 0) continue;

      entries.push({
        type: "mua",
        standardName: stdName,
        category: cat,
        cost: cost,
        buyQty: qObj.qty,
        actualQty: actObj.qty,
        unit: qObj.unit,
        forDate: forDate,
        note: String(it.note || (matched ? "" : "AI ghi nhận"))
      });
      previewLines.push(
        "• 🛒 <b>Mua " + escapeHtml_(stdName) + "</b> (" + escapeHtml_(forDate) + "): <b>" + fmtVnd_(cost) + "</b> · " +
        qObj.qty + qObj.unit + (actObj.qty !== qObj.qty ? (" → lọc <b>" + actObj.qty + qObj.unit + "</b> (" + yieldPct.toFixed(1) + "%)") : "") +
        " (" + fmtVndPerUnit_(uPrice) + "/" + escapeHtml_(qObj.unit) + ")"
      );
    } else if (type === "ship") {
      var fee = Math.round(Number(it.cost) || 0);
      var ord = matchOrderRowForShip_(ss, it.orderQuery || it.note || "", recentOrders);
      if (fee < 0 || !ord) {
        previewLines.push("• ⚠️ <i>Không khớp được đơn ship cho \"" + escapeHtml_(String(it.orderQuery || "")) + "\" — bỏ qua</i>");
        continue;
      }
      entries.push({
        type: "ship",
        orderId: ord.orderId,
        rowNum: ord.rowNum,
        cost: fee,
        customer: ord.customer || ord.district
      });
      previewLines.push(
        "• 🚚 <b>Ship đơn #" + escapeHtml_(ord.orderId) + "</b>" +
        (ord.customer ? (" (" + escapeHtml_(ord.customer) + ")") : "") + ": <b>" + fmtVnd_(fee) + "</b>"
      );
    } else if (type === "huy") {
      var mHuy = matchCatalogItem_(ss, it.itemQuery || "");
      var stdHuy = mHuy ? mHuy.name : capitalizeWords_(it.itemQuery || "Đồ hỏng");
      var qH = normalizeQtyUnit_(it.buyQty || it.actualQty || 1, it.unit || (mHuy ? mHuy.stockUnit : "g"));
      var unitVal = (mHuy && mHuy.hasRealPrice) ? (mHuy.unitPriceRecipe / (mHuy.convFactor || 1)) : 0;
      var estLoss = Math.round(Number(it.cost) || (unitVal * qH.qty));
      entries.push({
        type: "huy",
        standardName: stdHuy,
        category: (mHuy && mHuy.category) || "Khác",
        cost: estLoss,
        qty: qH.qty,
        unit: qH.unit,
        reason: String(it.note || "Hỏng/hủy")
      });
      previewLines.push("• 🗑️ <b>Hủy " + escapeHtml_(stdHuy) + "</b>: " + qH.qty + qH.unit + " (~" + fmtVnd_(estLoss) + ")");
    } else if (type === "gio") {
      var mins = Math.round(Number(it.minutes) || Number(it.buyQty) || 0);
      if (mins <= 0) continue;
      entries.push({ type: "gio", minutes: mins, note: String(it.note || "Giờ làm bếp") });
      previewLines.push("• ⏱️ <b>Giờ bếp:</b> " + mins + " phút" + (it.note ? (" (" + escapeHtml_(it.note) + ")") : ""));
    }
  }
  return { entries: entries, previewLines: previewLines };
}

function commitAiBatchDraftToSheets_(ss, draft) {
  var entries = (draft && Array.isArray(draft.entries)) ? draft.entries : [];
  var shT = ss.getSheetByName(SHEET_NAMES.TRACKING);
  var shO = ss.getSheetByName(SHEET_NAMES.ORDERS);
  var nowTime = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm");
  var todayYmd = formatDateVN_(new Date());
  var savedLines = [];
  var savedCount = 0;

  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (e.type === "mua" || e.type === "huy" || e.type === "gio") {
      if (!shT) { setupTrackingDiChoSheet_(ss); shT = ss.getSheetByName(SHEET_NAMES.TRACKING); }
      var rNum = Math.max(2, shT.getLastRow() + 1);
      if (e.type === "mua") {
        var forYmd = e.forDate || todayYmd;
        shT.getRange(rNum, 1, 1, 13).setValues([[
          nowTime, todayYmd, forYmd, "Mua",
          e.category || "Khác", e.standardName,
          e.cost, e.buyQty, e.actualQty, e.unit,
          "=IF(H" + rNum + ">0, I" + rNum + "/H" + rNum + ", 0)",
          "=IF(I" + rNum + ">0, G" + rNum + "/I" + rNum + ", 0)",
          e.note || ""
        ]]);
        shT.getRange(rNum, 7).setNumberFormat('#,##0"đ"');
        shT.getRange(rNum, 8, 1, 2).setNumberFormat("#,##0.##");
        shT.getRange(rNum, 11).setNumberFormat("0.0%");
        shT.getRange(rNum, 12).setNumberFormat('#,##0.##"đ"');
        ensureDailyTrackingSummaryDate_(ss, forYmd);
        savedLines.push("• 🛒 Đã lưu mua <b>" + escapeHtml_(e.standardName) + "</b>: " + fmtVnd_(e.cost) + " (" + e.actualQty + e.unit + ")");
        savedCount++;
      } else if (e.type === "huy") {
        shT.getRange(rNum, 1, 1, 13).setValues([[
          nowTime, todayYmd, todayYmd, "Hủy",
          e.category || "Khác", e.standardName,
          e.cost, e.qty, e.qty, e.unit,
          1, (e.qty > 0 ? e.cost / e.qty : 0), e.reason || "Hỏng/hủy"
        ]]);
        savedLines.push("• 🗑️ Đã lưu hủy <b>" + escapeHtml_(e.standardName) + "</b>: " + e.qty + e.unit);
        savedCount++;
      } else if (e.type === "gio") {
        shT.getRange(rNum, 1, 1, 13).setValues([[
          nowTime, todayYmd, todayYmd, "Giờ bếp",
          "Nhân công", "Công sơ chế bếp",
          0, e.minutes, e.minutes, "phút",
          1, 0, e.note || "Giờ làm bếp"
        ]]);
        savedLines.push("• ⏱️ Đã lưu <b>" + e.minutes + " phút</b> làm bếp");
        savedCount++;
      }
    } else if (e.type === "ship" && shO && e.rowNum) {
      shO.getRange(e.rowNum, 18).setValue(e.cost).setNumberFormat('#,##0"đ"');
      savedLines.push("• 🚚 Đã lưu ship <b>#" + escapeHtml_(e.orderId) + "</b>: " + fmtVnd_(e.cost));
      savedCount++;
    }
  }

  return {
    savedCount: savedCount,
    summaryHtml: "✅ <b>ĐÃ GHI SỔ (" + savedCount + " DÒNG)</b>\n" + savedLines.join("\n")
  };
}

function handleNaturalInputWithAI_(botToken, chatId, msg) {
  sendTelegramChatAction_(botToken, chatId, "typing");
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var text = String(msg.text || msg.caption || "").trim();

  var mediaPart = null;
  if (msg.voice && msg.voice.file_id) {
    mediaPart = fetchTelegramMediaInlineData_(botToken, msg.voice.file_id, msg.voice.mime_type || "audio/ogg");
    if (!mediaPart) {
      return sendTelegram_(botToken, chatId, "⚠️ Không tải được file ghi âm (hoặc file > 4MB), bạn nói ngắn hơn hoặc nhắn chữ giúp tôi nhé.");
    }
  } else if (msg.photo && msg.photo.length) {
    var bestPhoto = msg.photo[msg.photo.length - 1];
    mediaPart = fetchTelegramMediaInlineData_(botToken, bestPhoto.file_id, "image/jpeg");
    if (!mediaPart) {
      return sendTelegram_(botToken, chatId, "⚠️ Không tải được ảnh hóa đơn (> 4MB), vui lòng gửi lại ảnh rõ hơn.");
    }
  }

  if (!hasGeminiAccess_()) {
    return sendNoGeminiFallbackAnswer_(botToken, chatId, ss, text);
  }

  var catalog = readCatalogMapFromSheet_(ss);
  var catalogHints = Object.keys(catalog).map(function(k) {
    return catalog[k].name + " (" + catalog[k].stockUnit + (catalog[k].aliases ? (": " + catalog[k].aliases) : "") + ")";
  });
  var finCtx = collectFinanceAnalyticsContext_(ss);

  var sysPrompt = [
    "Bạn là Trợ lý AI Bếp & Kế toán Mâm Cơm. Phân tích tin nhắn (chữ / giọng nói / ảnh hóa đơn đi chợ) và trả về DUY NHẤT JSON chuẩn schema sau:",
    '{ "intent": "LOG_ENTRIES|PREP_PLAN|QA_ANALYTICS|UNKNOWN", "prepDateArg": "homnay|ngaymai|YYYY-MM-DD", "items": [{ "type": "mua|ship|huy|gio", "itemQuery": "...", "cost": 56000, "buyQty": 410, "actualQty": 410, "unit": "g|kg|ml|l|cái|Quả|chai|gói", "forDate": "homnay|ngaymai|YYYY-MM-DD", "orderQuery": "mã đơn hoặc tên khách", "minutes": 0, "note": "" }], "answerHtml": "Telegram HTML ngắn gọn nếu là QA_ANALYTICS" }',
    "QUY TẮC QUAN TRỌNG:",
    "1) Nếu có ghi tiền đi chợ ('mua'), phí ship ('ship đơn chị Lan 45k'), hủy đồ ('huy'), hoặc giờ làm bếp ('hôm nay làm 45 phút') -> intent='LOG_ENTRIES', điền ĐẦY ĐỦ tất cả món vào items[]. VD '56k' -> 56000, '3 lạng' -> 300g, 'nửa cân' -> 500g.",
    "2) itemQuery phải khớp sát nhất với DANH MỤC CHUẨN: " + catalogHints.join("; "),
    "3) Với 'ship', đối chiếu ĐƠN GẦN NHẤT để điền orderQuery chính xác nhất: " + JSON.stringify(finCtx.recentOrders),
    "4) Nếu hỏi kế hoạch chuẩn bị / hôm nay làm gì / mai mấy đơn -> intent='PREP_PLAN', đặt prepDateArg ('homnay'|'ngaymai'|'YYYY-MM-DD').",
    "5) Nếu hỏi tiền chợ tuần, lãi lỗ tháng, COGS món, thiếu hóa đơn, giá biến động -> intent='QA_ANALYTICS'. Dùng DUY NHẤT số liệu thật sau (TUYỆT ĐỐI KHÔNG BỊA SỐ) để viết answerHtml dùng thẻ <b>, <i>, <code> (không dùng markdown **):",
    JSON.stringify({
      todayYmd: finCtx.todayYmd,
      weekMarketSpend: finCtx.weekMarketSpend,
      monthOrderCount: finCtx.monthOrderCount,
      monthRevenue: finCtx.monthRevenue,
      monthMarketSpend: finCtx.monthMarketSpend,
      monthRealCogs: finCtx.monthRealCogs,
      monthRealShip: finCtx.monthRealShip,
      monthPackCost: finCtx.monthPackCost,
      monthWaste: finCtx.monthWaste,
      monthCmProfit: finCtx.monthCmProfit,
      missingPriceCount: finCtx.missingPriceCount,
      missingPriceItems: finCtx.missingPriceItems,
      priceSurges: finCtx.priceSurges,
      stockItems: finCtx.stockItems,
      dishCogs2N: finCtx.dishCogs2N
    }),
    text ? ("Nội dung Chủ Bếp gửi: " + text) : "Phân tích nội dung file giọng nói hoặc ảnh hóa đơn đính kèm."
  ].join("\n");

  var rawOut = callGeminiApi_(sysPrompt, mediaPart, true);
  if (!rawOut) {
    return sendNoGeminiFallbackAnswer_(botToken, chatId, ss, text);
  }

  var parsed = null;
  try {
    parsed = JSON.parse(rawOut.replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim());
  } catch (e) {
    parsed = null;
  }
  if (!parsed || !parsed.intent) {
    return sendNoGeminiFallbackAnswer_(botToken, chatId, ss, text);
  }

  if (parsed.intent === "PREP_PLAN") {
    var targetYmd = resolveTargetDateArg_(parsed.prepDateArg || "homnay");
    return handleAiPrepPlanCommand_(botToken, chatId, targetYmd);
  }

  if (parsed.intent === "QA_ANALYTICS") {
    var htmlAns = parsed.answerHtml ? sanitizeTelegramHtml_(parsed.answerHtml) : buildCfoReportMessage_(false);
    return sendTelegram_(botToken, chatId, htmlAns);
  }

  if (parsed.intent === "LOG_ENTRIES" && Array.isArray(parsed.items) && parsed.items.length) {
    var built = buildNormalizedAiBatchDraft_(ss, parsed.items, finCtx.recentOrders);
    if (!built.entries.length) {
      return sendTelegram_(botToken, chatId, "⚠️ Chưa tách được dòng hợp lệ:\n" + built.previewLines.join("\n"));
    }
    var batchToken = "b_" + Utilities.getUuid().slice(0, 12);
    CacheService.getScriptCache().put(batchToken, JSON.stringify({ entries: built.entries }), 1800);
    var cardHtml =
      "🧾 <b>XÁC NHẬN GHI SỔ (" + built.entries.length + " DÒNG)</b>\n" +
      built.previewLines.join("\n");
    return sendTelegram_(botToken, chatId, cardHtml, {
      inline_keyboard: [[
        { text: "✅ Lưu hết (" + built.entries.length + " dòng)", callback_data: "save_batch:" + batchToken },
        { text: "❌ Hủy", callback_data: "cancel:" + batchToken }
      ]]
    });
  }

  sendTelegram_(botToken, chatId, "❓ Mình chưa rõ ý bạn. Bạn có thể bấm các nút bên dưới, gửi ảnh hóa đơn/ghi âm đi chợ, hoặc nhắn VD: <i>\"Sáng mua ba chỉ 56k 410g, ship đơn chị Lan 45k\"</i>.");
}

function sendNoGeminiFallbackAnswer_(botToken, chatId, ss, text) {
  var low = stripDiacritics_(String(text || "")).toLowerCase();
  if (/tuan|7 ngay/.test(low) && /cho|chi|mua/.test(low)) return handleWeeklyMarketSummary_(botToken, chatId);
  if (/thang|lai|lo|doanh thu/.test(low)) return handleMonthlyPnlSummary_(botToken, chatId);
  if (/chuan bi|hom nay|ngay mai|don/.test(low)) {
    return handleAiPrepPlanCommand_(botToken, chatId, /mai/.test(low) ? formatDateVN_(new Date(Date.now() + 86400000)) : formatDateVN_(new Date()));
  }
  if (/thieu|hoa don|chua co gia/.test(low)) return sendTelegram_(botToken, chatId, buildDiChoReportMessage_(ss, "homnay"));
  return sendTelegram_(botToken, chatId,
    "⚠️ Chưa gắn <code>GEMINI_API_KEY</code> trong Script Properties (hoặc Gemini đang bận) nên tính năng đọc câu tự do / ghi âm / ảnh hóa đơn chưa chạy.\n" +
    "Bạn vẫn dùng bình thường 4 nút tắt bên dưới hoặc cú pháp <code>mua ...</code>, <code>ship ...</code>, <code>/chuanbi</code>, <code>/dicho</code>."
  );
}

function sanitizeTelegramHtml_(s) {
  return String(s || "")
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/^#+\s*/gm, "")
    .trim();
}

/* ============================================================================
 * 5. UTILITIES & MATCHERS
 * ============================================================================ */

function getDefaultChuanBiDateYmd_() {
  var vnHr = Number(Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "H")) || 12;
  var base = new Date();
  if (vnHr >= 14) base = new Date(base.getTime() + 86400000);
  return formatDateVN_(base);
}

function resolveTargetDateArg_(arg) {
  var low = stripDiacritics_(String(arg || "")).toLowerCase().replace(/\s+/g, "");
  if (!low || low === "homnay") return formatDateVN_(new Date());
  if (low === "ngaymai" || low === "mai") return formatDateVN_(new Date(Date.now() + 86400000));
  var ymd = normalizeDateStrYmd_(arg);
  return ymd || formatDateVN_(new Date());
}

function normalizeDateStrYmd_(raw) {
  var s = String(raw || "").trim();
  if (!s) return "";
  var iso = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return iso[0];
  var dm = s.match(/\b(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\b/);
  if (dm) {
    var dd = String(parseInt(dm[1], 10)).padStart(2, "0");
    var mm = String(parseInt(dm[2], 10)).padStart(2, "0");
    var yr = dm[3] ? (dm[3].length === 2 ? "20" + dm[3] : dm[3]) : Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy");
    return yr + "-" + mm + "-" + dd;
  }
  return "";
}

function parseTimeMinutes_(tStr) {
  var m = String(tStr || "").match(/(\d{1,2})[:h](\d{2})/i);
  return m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) : 9999;
}

function formatSmartMarketQty_(qty, unit) {
  var n = Math.max(0, Number(qty) || 0);
  var u = String(unit || "g").trim().toLowerCase();
  if (u === "g" || u === "gr") {
    if (n >= 1000) return Number((Math.ceil((n / 1000) / 0.05) * 0.05).toFixed(2)) + " kg";
    return Math.max(10, Math.ceil(n / 10) * 10) + "g";
  }
  if (u === "ml") {
    if (n >= 1000) return Number((Math.ceil((n / 1000) / 0.05) * 0.05).toFixed(2)) + " lít";
    return Math.max(10, Math.ceil(n / 10) * 10) + " ml";
  }
  return Math.max(1, Math.ceil(n)) + " " + unit;
}

function matchCatalogItem_(ss, rawQuery) {
  var q = stripDiacritics_(rawQuery).toLowerCase().trim();
  if (!q) return null;
  var catalog = readCatalogMapFromSheet_(ss);
  var keys = Object.keys(catalog);
  var best = null;
  var bestScore = 0;

  for (var i = 0; i < keys.length; i++) {
    var c = catalog[keys[i]];
    var cands = [c.name].concat(String(c.aliases || "").split(/[,;]+/));
    for (var j = 0; j < cands.length; j++) {
      var cand = stripDiacritics_(cands[j]).toLowerCase().trim();
      if (!cand) continue;
      if (cand === q) return c;
      if (q.indexOf(cand) !== -1 || cand.indexOf(q) !== -1) {
        if (Math.min(cand.length, q.length) > bestScore) {
          bestScore = Math.min(cand.length, q.length);
          best = c;
        }
      }
    }
  }
  return best;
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
  if (u === "qua") return { qty: num, unit: "Quả" };
  if (u === "bo") return { qty: num, unit: "bộ" };
  return { qty: num, unit: u };
}

function formatDateVN_(d) {
  return Utilities.formatDate(d || new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd");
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

function fmtVndPerUnit_(n) {
  var num = Number(n) || 0;
  return (Math.round(num * 100) / 100).toString().replace(".", ",") + "đ";
}

function escapeHtml_(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sendTelegram_(token, chatId, text, replyMarkup) {
  var body = {
    chat_id: chatId,
    text: text,
    parse_mode: "HTML",
    reply_markup: replyMarkup || getMainReplyKeyboard_()
  };
  UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "post", contentType: "application/json", payload: JSON.stringify(body), muteHttpExceptions: true
  });
}

function editTelegram_(token, chatId, msgId, text) {
  UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/editMessageText", {
    method: "post", contentType: "application/json",
    payload: JSON.stringify({ chat_id: chatId, message_id: msgId, text: text, parse_mode: "HTML" }),
    muteHttpExceptions: true
  });
}

function answerCallback_(token, cbId, text) {
  UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/answerCallbackQuery", {
    method: "post", contentType: "application/json",
    payload: JSON.stringify({ callback_query_id: cbId, text: text }),
    muteHttpExceptions: true
  });
}
