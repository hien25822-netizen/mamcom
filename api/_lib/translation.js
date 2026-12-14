// Bilingual VI <-> EN detection & resilient translation helper for Mâm Cơm unified reviews
// Priority 1: Gemini (gemini-3.5-flash-lite via process.env.GEMINI_API_KEY)
// Fallback 1: Google Translate GTX endpoint (with Vietnamese slang pre-normalization)
// Fallback 2: MyMemory public translation API

const VN_DIACRITIC_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
const VN_UNACCENTED_RE = /\b(tui|nma|rcm|ngon|khong|hok|shop|mon|canh|thit|rau|bap|cam\s+on|phet|luon|chuan|chua|nhat|com|thay|nau|an)\b/gi;
const EN_COMMON_RE = /\b(the|is|are|was|were|good|pretty|great|nice|fresh|tasty|delicious|amazing|love|loved|fast|delivery|food|pork|chicken|soup|meal|meals|box|portion|clean|recommend|easy|cook|really|very|with|and)\b/gi;

export function detectReviewLang(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return "vi";
  if (VN_DIACRITIC_RE.test(text)) return "vi";

  const vnMatches = text.match(VN_UNACCENTED_RE) || [];
  const enMatches = text.match(EN_COMMON_RE) || [];

  if (vnMatches.length > 0 && vnMatches.length >= enMatches.length) {
    return "vi";
  }
  if (enMatches.length > 0) {
    return "en";
  }
  return "vi";
}

export function normalizeVnSlangForMt(rawText) {
  let out = String(rawText || "");
  if (!out) return out;
  const rules = [
    [/(^|[\s,.!?;:()]+)tui(?=$|[\s,.!?;:()]+)/gi, "$1tôi"],
    [/(^|[\s,.!?;:()]+)nma(?=$|[\s,.!?;:()]+)/gi, "$1nhưng mà"],
    [/(^|[\s,.!?;:()]+)rcm(?=$|[\s,.!?;:()]+)/gi, "$1khuyên"],
    [/(^|[\s,.!?;:()]+)th(?=[.,!?]+(?:\s|$)|\s*$)/gi, "$1thôi"],
    [/(^|[\s,.!?;:()]+)rì(?=$|[\s,.!?;:()]+)/gi, "$1gì"],
    [/(^|[\s,.!?;:()]+)(?:ko|hok)(?=$|[\s,.!?;:()]+)/gi, "$1không"],
    [/(^|[\s,.!?;:()]+)(?:dc|đc)(?=$|[\s,.!?;:()]+)/gi, "$1được"],
    [/(^|[\s,.!?;:()]+)kk+(?=$|[\s,.!?;:()]+)/gi, "$1haha"],
    [/(^|[\s,.!?;:()]+)peak(?=$|[\s,.!?;:()]+)/gi, "$1xuất sắc"],
    [/(^|[\s,.!?;:()]+)time(?=$|[\s,.!?;:()]+)/gi, "$1thời gian"],
    [/(^|[\s,.!?;:()]+)shop(?=$|[\s,.!?;:()]+)/gi, "$1cửa hàng"],
    [/(^|[\s,.!?;:()]+)sp(?=$|[\s,.!?;:()]+)/gi, "$1cửa hàng"]
  ];
  for (const [pattern, replacement] of rules) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function stripOuterQuotesIfAdded(origText, translatedText) {
  let s = String(translatedText || "").trim();
  const o = String(origText || "").trim();
  if (!s) return "";
  if (
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("“") && s.endsWith("”"))) &&
    !(o.startsWith('"') || o.startsWith("“"))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

async function callGeminiTranslate(text, sourceLang, targetLang, apiKey) {
  const prompt = targetLang === "en"
    ? (
      "Translate this authentic Vietnamese customer meal-kit / home-cooked food review into natural, warm, concise English. " +
      "Accurately translate Vietnamese Gen Z slang and abbreviations if present " +
      "(e.g. 'tui' = I/me, 'nma' = but, 'rcm' = recommend, 'th' = that's it / just, 'rì' = anything / such, " +
      "'kk' = haha, 'peak' = amazing / top-tier, 'đưa cơm' = goes great with rice, 'shop' = the store / kitchen, " +
      "'đậm đà' = flavorful / slightly rich, 'nhàn' = effortless). " +
      "Output ONLY the translated English text without quotes, notes, or markdown.\n\n" +
      `Source (${sourceLang}):\n${text}`
    )
    : (
      "Dịch đánh giá ẩm thực sau sang tiếng Việt tự nhiên, gần gũi như lời nhận xét của khách hàng ăn cơm nhà tại Việt Nam. " +
      "Chỉ xuất nội dung tiếng Việt đã dịch, không thêm dấu ngoặc kép hay ghi chú.\n\n" +
      `Nội dung gốc (${sourceLang}):\n${text}`
    );

  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    signal: AbortSignal.timeout(4000),
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 320
      }
    })
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const rawOut = data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || "").join("").trim() || "";
  const cleaned = stripOuterQuotesIfAdded(text, rawOut);
  return cleaned || null;
}

async function callGtxTranslate(text, sourceLang, targetLang) {
  const prepText = sourceLang === "vi" ? normalizeVnSlangForMt(text) : text;
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(prepText)}`;
  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(3500)
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
  const joined = data[0].map((chunk) => (Array.isArray(chunk) && typeof chunk[0] === "string" ? chunk[0] : "")).join("").trim();
  return joined || null;
}

async function callMyMemoryTranslate(text, sourceLang, targetLang) {
  const prepText = sourceLang === "vi" ? normalizeVnSlangForMt(text) : text;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(prepText)}&langpair=${encodeURIComponent(sourceLang)}|${encodeURIComponent(targetLang)}`;
  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(3500)
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const candidate = String(data?.responseData?.translatedText || "").trim();
  if (!candidate || /MYMEMORY WARNING/i.test(candidate)) return null;
  return candidate;
}

export async function translateReviewText(rawText, rawSourceLang, rawTargetLang) {
  const text = String(rawText || "").trim();
  const targetLang = rawTargetLang === "vi" ? "vi" : "en";
  const sourceLang = rawSourceLang === "en" || rawSourceLang === "vi" ? rawSourceLang : detectReviewLang(text);

  if (!text) return null;
  if (sourceLang === targetLang) {
    return { text, engine: "identity", sourceLang, targetLang };
  }

  const geminiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (geminiKey) {
    try {
      const gemOut = await callGeminiTranslate(text, sourceLang, targetLang, geminiKey);
      if (gemOut) {
        return { text: gemOut, engine: "gemini", sourceLang, targetLang };
      }
    } catch {}
  }

  try {
    const gtxOut = await callGtxTranslate(text, sourceLang, targetLang);
    if (gtxOut) {
      return { text: gtxOut, engine: "gtx", sourceLang, targetLang };
    }
  } catch {}

  try {
    const mmOut = await callMyMemoryTranslate(text, sourceLang, targetLang);
    if (mmOut) {
      return { text: mmOut, engine: "mymemory", sourceLang, targetLang };
    }
  } catch {}

  return null;
}
