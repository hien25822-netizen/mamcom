// Vercel Serverless Function: PIN-protected Session Funnel & Order Analytics (/api/admin/analytics)
import {
  getSupabaseConfig,
  sbHeaders,
  parseJsonBody,
  extractAdminPin,
  verifyAdminPinServer,
  getVietnamNowParts
} from "../_shared.js";

const PAID_STATUSES = new Set(["confirmed", "preparing", "prepping", "done", "completed"]);

const CHANNEL_ORDER = ["tiktok", "instagram", "threads", "facebook", "zalo", "google", "direct"];
const CHANNEL_LABELS = {
  tiktok: "TikTok",
  instagram: "Instagram",
  threads: "Threads",
  facebook: "Facebook",
  zalo: "Zalo",
  google: "Google",
  direct: "Direct / Khác"
};

function computeSinceIso(range) {
  const r = String(range || "all").toLowerCase();
  if (r === "today") {
    const vn = getVietnamNowParts(Date.now());
    return `${vn.ymd}T00:00:00+07:00`;
  }
  if (r === "7d") {
    return new Date(Date.now() - 7 * 86400000).toISOString();
  }
  if (r === "30d") {
    return new Date(Date.now() - 30 * 86400000).toISOString();
  }
  return null;
}

function pct1(num, den) {
  if (!den || den <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((num / den) * 1000) / 10));
}

function detectOrderLang(order) {
  const note = String(order?.note || "");
  return /\[EN\]/i.test(note) ? "en" : "vi";
}

function normalizePeopleKey(rawPeople) {
  const n = parseInt(String(rawPeople || "").replace(/\D/g, ""), 10);
  if (n === 1) return "1";
  if (n === 2) return "2";
  if (n === 3 || n === 4) return String(n);
  return "other";
}

function normalizeMealsKeyFromOrder(order) {
  let list = order?.products || order?.schedule || [];
  if (typeof list === "string") {
    try { list = JSON.parse(list); } catch { list = []; }
  }
  if (!Array.isArray(list)) return "other";
  let count = 0;
  for (const entry of list) {
    if (entry && Array.isArray(entry.dishes)) count += entry.dishes.length;
    else if (entry && entry.dishes) count += 1;
    else if (entry && entry.day) count += 1;
  }
  return (count === 2 || count === 3 || count === 4) ? String(count) : "other";
}

function buildDiagnosis({ stepsMap, sessionsList, paidCount, byChannel }) {
  const pv = stepsMap.page_view || 0;
  const s1i = stepsMap.step1_interact || 0;
  const s1 = stepsMap.step1_done || 0;
  const s2 = stepsMap.step2_done || 0;
  const qr = stepsMap.qr_opened || 0;
  const qa = stepsMap.qr_action || 0;
  const pd = paidCount || 0;
  const overallCvr = pct1(pd, pv);

  if (pv < 30) {
    return {
      severity: "insufficient",
      headline: `Chưa đủ mẫu thống kê (${pv}/30 phiên)`,
      detail: `Cần kéo thêm traffic từ TikTok/IG/Threads trước khi kết luận vấn đề nằm ở giá hay giao diện.`
    };
  }

  const dropB1 = pv > 0 ? ((pv - s1) / pv) * 100 : 0;
  const dropB2 = s1 > 0 ? ((s1 - s2) / s1) * 100 : 0;
  const dropB3 = s2 > 0 ? ((s2 - qr) / s2) * 100 : 0;
  const dropPay = qr > 0 ? ((qr - pd) / qr) * 100 : 0;

  // Pick the most critical triggered bottleneck
  const candidates = [];
  if (pv >= 10 && dropB1 > 65) {
    let soloDropped = 0;
    let groupDropped = 0;
    let soloStarted = 0;
    let groupStarted = 0;
    for (const s of sessionsList) {
      if (s.events.has("step1_interact") || s.events.has("step1_done")) {
        if (s.people === 1) {
          soloStarted++;
          if (!s.events.has("step1_done")) soloDropped++;
        } else if (s.people >= 2) {
          groupStarted++;
          if (!s.events.has("step1_done")) groupDropped++;
        }
      }
    }
    const soloTxt = soloStarted > 0 ? `nhóm 1 người (${soloDropped}/${soloStarted} dừng ở B1)` : "nhóm 1 người (0 phiên)";
    const grpTxt = groupStarted > 0 ? `nhóm 2–4 người (${groupDropped}/${groupStarted} dừng ở B1)` : "nhóm 2–4 người (0 phiên)";
    candidates.push({
      score: dropB1 - 65 + 20,
      severity: "critical",
      headline: `Đang kẹt ở Bước 1 — rớt ${dropB1.toFixed(1)}% (Ấn tượng đầu / Rào cản giá & gói tối thiểu 2 bữa)`,
      detail: `Trong ${s1i} phiên có tương tác B1: ${soloTxt} và ${grpTxt}. Gợi ý rà lại hero & câu giá trên màn hình đầu.`
    });
  }

  if (s1 >= 5 && dropB2 > 45) {
    candidates.push({
      score: dropB2 - 45 + 15,
      severity: "warn",
      headline: `Đang kẹt ở Bước 2 — rớt ${dropB2.toFixed(1)}% (Thực đơn / Hình ảnh / Định lượng món chưa đủ thuyết phục)`,
      detail: `${s1} phiên đã chọn gói nhưng chỉ ${s2} phiên chọn đủ món để sang Bước 3.`
    });
  }

  if (s2 >= 5 && dropB3 > 45) {
    candidates.push({
      score: dropB3 - 45 + 15,
      severity: "warn",
      headline: `Đang kẹt ở Bước 3 — rớt ${dropB3.toFixed(1)}% (Ma sát điền Form / Lịch giao hàng / Khung giờ không phù hợp)`,
      detail: `${s2} phiên đã chọn xong món nhưng chỉ ${qr} phiên bấm tạo mã VietQR.`
    });
  }

  if (qr >= 5 && dropPay > 50) {
    let actedCnt = 0;
    for (const s of sessionsList) {
      if (s.events.has("qr_opened") && (s.events.has("qr_action") || s.qrActions.size > 0)) {
        actedCnt++;
      }
    }
    const noActionCnt = Math.max(0, qr - actedCnt);
    const actedRate = pct1(actedCnt, qr);
    candidates.push({
      score: dropPay - 50 + 18,
      severity: "critical",
      headline: `Đang kẹt ở bước Thanh toán — rớt ${dropPay.toFixed(1)}% (Ngại chuyển khoản trước 100% hoặc vướng thao tác quét QR)`,
      detail: `Có ${actedCnt}/${qr} phiên (${actedRate}%) bấm Lưu QR hoặc Chép STK; ${noActionCnt} phiên thoát ngay khi vừa mở mã QR.`
    });
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    const top = candidates[0];
    return { severity: top.severity, headline: top.headline, detail: top.detail };
  }

  const bestChannel = [...byChannel]
    .filter((c) => c.page_view >= 3)
    .sort((a, b) => b.cvrPct - a.cvrPct || b.paid - a.paid)[0];
  const topSourceLabel = bestChannel ? `${bestChannel.label} (${bestChannel.cvrPct}% CVR)` : "kênh có tương tác cao nhất";

  if (overallCvr >= 3) {
    return {
      severity: "good",
      headline: `Phễu đang chuyển đổi tốt (${overallCvr}% tổng thể)`,
      detail: `Ưu tiên mở rộng lưu lượng truy cập (Marketing) từ kênh có CVR cao nhất: ${topSourceLabel}.`
    };
  }

  return {
    severity: "info",
    headline: `Các bước đang ổn định (Overall CVR ${overallCvr}%)`,
    detail: `Tiếp tục theo dõi điểm chuyển đổi từ Lưu QR/Chép STK (${qa}) sang Thanh toán (${pd}) và tối ưu nội dung kéo traffic từ ${topSourceLabel}.`
  };
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const pin = extractAdminPin(req);
  const auth = await verifyAdminPinServer(pin, req);
  if (!auth.ok) {
    return res.status(auth.status || 401).json({ ok: false, error: auth.error });
  }

  try {
    const body = parseJsonBody(req);
    const range = String(req.query?.range || body.range || "all").toLowerCase();
    const filterSource = String(req.query?.source || body.source || "all").toLowerCase();
    const filterLang = String(req.query?.lang || body.lang || "all").toLowerCase();
    const sinceIso = computeSinceIso(range);

    const sb = getSupabaseConfig();

    // 1. Fetch Orders & Funnel Events (preferring SERVICE_ROLE_KEY)
    let rawOrders = [];
    let rawFunnelRows = [];
    let funnelAvailable = true;
    let missingReason = "";

    if (sb.hasServiceKey) {
      let ordUrl = `${sb.url}/rest/v1/orders?select=id,status,people,note,total,created_at,products,schedule,visitor_id,district,ship_zone,ship_fee,traffic_source&order=created_at.desc&limit=2000`;
      if (sinceIso) ordUrl += `&created_at=gte.${encodeURIComponent(sinceIso)}`;

      let evtUrl = `${sb.url}/rest/v1/funnel_events?select=session_id,visitor_id,event_name,source,device,lang,is_returning,people,meals,amount,meta,created_at&order=created_at.desc&limit=10000`;
      if (sinceIso) evtUrl += `&created_at=gte.${encodeURIComponent(sinceIso)}`;

      const [ordRes, evtRes] = await Promise.all([
        fetch(ordUrl, { headers: sbHeaders(sb.serviceKey) }),
        fetch(evtUrl, { headers: sbHeaders(sb.serviceKey) })
      ]);

      if (ordRes.ok) {
        const d = await ordRes.json().catch(() => []);
        if (Array.isArray(d)) rawOrders = d;
      }

      if (evtRes.ok) {
        const e = await evtRes.json().catch(() => []);
        if (Array.isArray(e)) rawFunnelRows = e;
      } else {
        const txt = await evtRes.text().catch(() => "");
        funnelAvailable = false;
        missingReason = (evtRes.status === 404 || txt.includes("42P01") || txt.includes("PGRST205"))
          ? "Chưa chạy SQL tạo bảng funnel_events trên Supabase."
          : `Lỗi đọc funnel_events (${evtRes.status})`;
      }
    } else {
      funnelAvailable = false;
      missingReason = "Chưa cấu hình SUPABASE_SERVICE_ROLE_KEY trên Vercel Environment Variables.";
      // Fallback: still load order KPIs via PIN-authenticated RPC so Tab 4 order stats stay accurate
      try {
        const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_get_orders`, {
          method: "POST",
          headers: sbHeaders(sb.key),
          body: JSON.stringify({ p_pin: pin })
        });
        if (rpcRes.ok) {
          const d = await rpcRes.json().catch(() => []);
          if (Array.isArray(d)) {
            const sinceMs = sinceIso ? new Date(sinceIso).getTime() : 0;
            rawOrders = d.filter((o) => !sinceMs || (new Date(o.created_at).getTime() >= sinceMs));
          }
        }
      } catch {}
    }

    // 2. Group funnel events cleanly by session_id
    const sessionsById = new Map();
    const orderIdToSessionId = new Map();

    // Events ordered chronologically so progression state overrides cleanly
    const chronoEvents = [...rawFunnelRows].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );

    for (const ev of chronoEvents) {
      const sid = String(ev?.session_id || "").trim();
      if (!sid) continue;
      let sess = sessionsById.get(sid);
      if (!sess) {
        sess = {
          sessionId: sid,
          events: new Set(),
          qrActions: new Set(),
          source: String(ev.source || "direct").toLowerCase(),
          device: String(ev.device || "mobile").toLowerCase(),
          lang: String(ev.lang || "vi").toLowerCase(),
          isReturning: Boolean(ev.is_returning),
          people: null,
          meals: null,
          amount: null,
          orderId: ""
        };
        sessionsById.set(sid, sess);
      }
      sess.events.add(ev.event_name);
      if (ev.event_name === "page_view") {
        if (ev.source) sess.source = String(ev.source).toLowerCase();
        if (ev.device) sess.device = String(ev.device).toLowerCase();
        if (ev.is_returning === true) sess.isReturning = true;
      } else {
        if (ev.lang) sess.lang = String(ev.lang).toLowerCase();
        if (ev.is_returning === true) sess.isReturning = true;
      }
      if (ev.people) sess.people = parseInt(ev.people, 10) || sess.people;
      if (ev.meals) sess.meals = parseInt(ev.meals, 10) || sess.meals;
      if (ev.amount != null) sess.amount = Number(ev.amount);
      if (ev.meta && typeof ev.meta === "object") {
        if (ev.meta.action) sess.qrActions.add(String(ev.meta.action));
        if (ev.meta.order_id) {
          const oid = String(ev.meta.order_id).trim().toUpperCase();
          sess.orderId = oid;
          orderIdToSessionId.set(oid, sid);
        }
      }
    }

    // Reconcile paid status directly from orders table in case customer closed browser before returning from banking app
    const validDbOrders = (rawOrders || []).filter((o) => {
      if (!o || !o.id) return false;
      const st = String(o.status || "").toLowerCase();
      return st !== "cancelled";
    });

    const dbPaidOrdersAll = validDbOrders.filter((o) => PAID_STATUSES.has(String(o.status || "").toLowerCase()));
    for (const po of dbPaidOrdersAll) {
      const sid = orderIdToSessionId.get(String(po.id).toUpperCase());
      if (sid && sessionsById.has(sid)) {
        sessionsById.get(sid).events.add("paid");
        sessionsById.get(sid).events.add("qr_opened");
      }
    }

    // 3. Apply secondary filters (source, lang) to sessions and orders
    const allSessions = Array.from(sessionsById.values());
    const filteredSessions = allSessions.filter((s) => {
      if (filterSource !== "all" && s.source !== filterSource) return false;
      if (filterLang !== "all" && s.lang !== filterLang) return false;
      return true;
    });

    const filteredPaidDbOrders = dbPaidOrdersAll.filter((o) => {
      if (filterLang !== "all" && detectOrderLang(o) !== filterLang) return false;
      if (filterSource !== "all") {
        const sid = orderIdToSessionId.get(String(o.id).toUpperCase());
        const sess = sid ? sessionsById.get(sid) : null;
        if (!sess || sess.source !== filterSource) return false;
      }
      return true;
    });

    const filteredValidDbOrders = validDbOrders.filter((o) => {
      if (filterLang !== "all" && detectOrderLang(o) !== filterLang) return false;
      if (filterSource !== "all") {
        const sid = orderIdToSessionId.get(String(o.id).toUpperCase());
        const sess = sid ? sessionsById.get(sid) : null;
        if (!sess || sess.source !== filterSource) return false;
      }
      return true;
    });

    // 4. Count 9 Waterfall Steps
    const eventKeys = [
      { key: "page_view", label: "1. Vào trang", color: "#1F1A17" },
      { key: "step1_interact", label: "2. Tương tác Bước 1", color: "#78350F" },
      { key: "step1_done", label: "3. Qua Bước 1 (Chọn gói)", color: "#B45309" },
      { key: "step2_interact", label: "4. Tương tác Thực đơn", color: "#D97706" },
      { key: "step2_done", label: "5. Qua Bước 2 (Chọn món)", color: "#EA580C" },
      { key: "step3_form_start", label: "6. Điền Form Bước 3", color: "#7C3AED" },
      { key: "qr_opened", label: "7. Mở mã VietQR", color: "#4F46E5" },
      { key: "qr_action", label: "8. Lưu QR / Chép STK", color: "#0284C7" },
      { key: "paid", label: "9. Thanh toán thành công", color: "#15803D" }
    ];

    const stepsMap = {};
    for (const ek of eventKeys) {
      stepsMap[ek.key] = filteredSessions.filter((s) => s.events.has(ek.key)).length;
    }
    const funnelPaidCount = stepsMap.paid || 0;
    const paidOrdersTotalCount = Math.max(funnelPaidCount, filteredPaidDbOrders.length);
    stepsMap.paid = paidOrdersTotalCount;

    const pvTotal = stepsMap.page_view || 0;
    const returningCount = filteredSessions.filter((s) => s.events.has("page_view") && s.isReturning).length;
    const returningPct = pct1(returningCount, pvTotal);

    const qrOpenedCount = stepsMap.qr_opened || 0;
    const overallCvrPct = pct1(paidOrdersTotalCount, pvTotal);
    const qrToPaidCvrPct = pct1(paidOrdersTotalCount, qrOpenedCount);

    const totalRevenue = filteredPaidDbOrders.reduce((acc, o) => acc + (Number(o.total) || 0), 0);
    const aov = filteredPaidDbOrders.length ? Math.round(totalRevenue / filteredPaidDbOrders.length) : 0;

    // Build waterfall with step CVR & drop rate + detect worst drop
    const waterfall = eventKeys.map((ek, idx) => {
      const val = stepsMap[ek.key] || 0;
      const prevVal = idx === 0 ? val : (stepsMap[eventKeys[idx - 1].key] || 0);
      const stepCvrPct = idx === 0 ? 100 : pct1(val, prevVal);
      const dropCount = idx === 0 ? 0 : Math.max(0, prevVal - val);
      const dropPct = idx === 0 ? 0 : (prevVal > 0 ? Math.max(0, Math.round((dropCount / prevVal) * 1000) / 10) : 0);
      return {
        key: ek.key,
        label: ek.label,
        color: ek.color,
        count: val,
        prevCount: prevVal,
        stepCvrPct,
        dropCount,
        dropPct,
        overallPct: pvTotal > 0 ? pct1(val, pvTotal) : 0,
        isWorstDrop: false
      };
    });

    let worstIdx = -1;
    let worstDropPct = -1;
    let worstDropCount = -1;
    for (let i = 1; i < waterfall.length; i++) {
      // Evaluate transitions with meaningful sample (>= 5 sessions entering step)
      if (waterfall[i].prevCount >= 5) {
        if (
          waterfall[i].dropPct > worstDropPct ||
          (waterfall[i].dropPct === worstDropPct && waterfall[i].dropCount > worstDropCount)
        ) {
          worstDropPct = waterfall[i].dropPct;
          worstDropCount = waterfall[i].dropCount;
          worstIdx = i;
        }
      }
    }
    if (worstIdx >= 0 && worstDropPct > 0) {
      waterfall[worstIdx].isWorstDrop = true;
    }

    // 5. Channel Breakdown (respects range + filterLang)
    const sessionsForChannel = allSessions.filter((s) => filterLang === "all" || s.lang === filterLang);
    const byChannelMap = new Map();
    for (const k of CHANNEL_ORDER) {
      byChannelMap.set(k, { source: k, label: CHANNEL_LABELS[k] || k, page_view: 0, step1_done: 0, qr_opened: 0, paid: 0 });
    }
    for (const s of sessionsForChannel) {
      const src = byChannelMap.has(s.source) ? s.source : "direct";
      const row = byChannelMap.get(src);
      if (s.events.has("page_view")) row.page_view += 1;
      if (s.events.has("step1_done")) row.step1_done += 1;
      if (s.events.has("qr_opened")) row.qr_opened += 1;
      if (s.events.has("paid")) row.paid += 1;
    }
    for (const po of dbPaidOrdersAll) {
      if (filterLang !== "all" && detectOrderLang(po) !== filterLang) continue;
      const oid = String(po.id || "").toUpperCase();
      if (!orderIdToSessionId.has(oid) && po.traffic_source) {
        const src = String(po.traffic_source).toLowerCase();
        const row = byChannelMap.get(byChannelMap.has(src) ? src : "direct");
        if (row) row.paid += 1;
      }
    }
    const byChannel = CHANNEL_ORDER.map((k) => {
      const r = byChannelMap.get(k);
      return { ...r, cvrPct: pct1(r.paid, r.page_view) };
    }).filter((r) => r.page_view > 0 || r.paid > 0 || filterSource === r.source);

    // 6. Package Demand (step1_done vs paid)
    const pplIntent = { "1": 0, "2": 0, "3": 0, "4": 0 };
    const pplPaid = { "1": 0, "2": 0, "3": 0, "4": 0 };
    const mealsIntent = { "2": 0, "3": 0, "4": 0 };
    const mealsPaid = { "2": 0, "3": 0, "4": 0 };

    for (const s of filteredSessions) {
      const pk = (s.people >= 1 && s.people <= 4) ? String(s.people) : null;
      const mk = (s.meals >= 2 && s.meals <= 4) ? String(s.meals) : null;
      if (s.events.has("step1_done")) {
        if (pk) pplIntent[pk] += 1;
        if (mk) mealsIntent[mk] += 1;
      }
      if (s.events.has("paid")) {
        if (pk) pplPaid[pk] += 1;
        if (mk) mealsPaid[mk] += 1;
      }
    }
    // Augment paid package demand with real DB orders when larger than tracked funnel count
    if (filteredPaidDbOrders.length > funnelPaidCount) {
      const dbPpl = { "1": 0, "2": 0, "3": 0, "4": 0 };
      const dbMeals = { "2": 0, "3": 0, "4": 0 };
      for (const o of filteredPaidDbOrders) {
        const pk = normalizePeopleKey(o.people);
        const mk = normalizeMealsKeyFromOrder(o);
        if (dbPpl[pk] !== undefined) dbPpl[pk] += 1;
        if (dbMeals[mk] !== undefined) dbMeals[mk] += 1;
      }
      for (const k of ["1", "2", "3", "4"]) pplPaid[k] = Math.max(pplPaid[k], dbPpl[k]);
      for (const k of ["2", "3", "4"]) mealsPaid[k] = Math.max(mealsPaid[k], dbMeals[k]);
    }

    const packageDemand = {
      people: ["1", "2", "3", "4"].map((k) => ({
        key: k,
        label: `${k} người`,
        step1_done: pplIntent[k],
        paid: pplPaid[k],
        cvrPct: pct1(pplPaid[k], pplIntent[k])
      })),
      meals: ["2", "3", "4"].map((k) => ({
        key: k,
        label: `${k} bữa`,
        step1_done: mealsIntent[k],
        paid: mealsPaid[k],
        cvrPct: pct1(mealsPaid[k], mealsIntent[k])
      }))
    };

    // 7. Device & Language Breakdown
    const makeSegmentAgg = (keys, labelMap, getter) => keys.map((k) => {
      const sub = filteredSessions.filter((s) => getter(s) === k);
      const pv = sub.filter((s) => s.events.has("page_view")).length;
      const qr = sub.filter((s) => s.events.has("qr_opened")).length;
      const pd = sub.filter((s) => s.events.has("paid")).length;
      return { key: k, label: labelMap[k], page_view: pv, qr_opened: qr, paid: pd, cvrPct: pct1(pd, pv) };
    });

    const byDevice = makeSegmentAgg(["mobile", "desktop", "tablet"], {
      mobile: "Mobile",
      desktop: "Desktop",
      tablet: "Tablet"
    }, (s) => s.device).filter((r) => r.page_view > 0 || r.paid > 0);

    const byLang = makeSegmentAgg(["vi", "en"], {
      vi: "🇻🇳 Tiếng Việt",
      en: "🇬🇧 English"
    }, (s) => s.lang).map((row) => {
      if (filterSource === "all") {
        const dbLangPaid = dbPaidOrdersAll.filter((o) => detectOrderLang(o) === row.key).length;
        row.paid = Math.max(row.paid, dbLangPaid);
        row.cvrPct = pct1(row.paid, row.page_view);
      }
      return row;
    });

    const diagnosis = buildDiagnosis({
      stepsMap,
      sessionsList: filteredSessions,
      paidCount: paidOrdersTotalCount,
      byChannel
    });

    return res.status(200).json({
      ok: true,
      range,
      filters: { source: filterSource, lang: filterLang },
      funnelAvailable,
      missingReason,
      kpis: {
        realVisitors: pvTotal,
        returningCount,
        returningPct,
        overallCvrPct,
        qrOpenedCount,
        qrToPaidCvrPct,
        paidOrdersCount: paidOrdersTotalCount,
        dbPaidOrdersCount: filteredPaidDbOrders.length,
        totalOrdersNonCancelled: filteredValidDbOrders.length,
        revenueConfirmed: totalRevenue,
        aov
      },
      waterfall,
      diagnosis,
      byChannel,
      packageDemand,
      byDevice,
      byLang
    });
  } catch (err) {
    console.error("[/api/admin/analytics Error]:", err);
    return res.status(500).json({ ok: false, error: err?.message || "Analytics error" });
  }
}
