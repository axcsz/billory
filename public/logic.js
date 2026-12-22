// 前端纯逻辑，app.js 与测试共用；不碰 DOM。

// 币种代码对应显示符号；日元用 JP¥ 且无小数；不做汇率换算。
export const CURRENCY_SYMBOLS = { CNY: "¥", USD: "$", EUR: "€", GBP: "£", JPY: "JP¥", HKD: "HK$", TWD: "NT$" };
export const CURRENCY_ORDER = Object.keys(CURRENCY_SYMBOLS);
export const CURRENCY_NAMES = { CNY: "人民币", USD: "美元", EUR: "欧元", GBP: "英镑", JPY: "日元", HKD: "港币", TWD: "台币" };
const CURRENCY_ALIASES = {
  "¥": "CNY", "￥": "CNY", "元": "CNY", "RMB": "CNY", "人民币": "CNY",
  "$": "USD", "美元": "USD", "€": "EUR", "欧元": "EUR",
  "£": "GBP", "英镑": "GBP", "JP¥": "JPY", "円": "JPY", "日元": "JPY",
  "HK$": "HKD", "港币": "HKD", "NT$": "TWD", "台币": "TWD", "新台币": "TWD",
};
function currencyCode(c) {
  const raw = String(c || "").trim();
  if (CURRENCY_SYMBOLS[raw.toUpperCase()]) return raw.toUpperCase();
  return CURRENCY_ALIASES[raw] || null;
}

export function isSupportedCurrency(c) {
  return !String(c || "").trim() || !!currencyCode(c);
}

export function normalizeCurrency(c) {
  return currencyCode(c) || "CNY";
}

function money(n, currency) {
  return Number(n || 0).toLocaleString("zh-CN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: normalizeCurrency(currency) === "JPY" ? 0 : 2,
  });
}

export function priceText(amount, currency) {
  const code = normalizeCurrency(currency);
  return CURRENCY_SYMBOLS[code] + money(amount, code);
}

function cycleLabel(months) {
  return { 1: "月", 3: "季", 6: "半年", 12: "年", 24: "2年", 36: "3年", 48: "4年", 60: "5年" }[months] || `${months}个月`;
}

// anchorDay 保存续费锚点，避免月末日期漂移。
export function addMonths(dateStr, months, anchorDay = 0) {
  const [y, m, d0] = dateStr.split("-").map(Number);
  const d = anchorDay >= 1 && anchorDay <= 31 ? anchorDay : d0;
  const date = new Date(Date.UTC(y, m - 1, 1));
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(d, last));
  return date.toISOString().slice(0, 10);
}

// 主币种优先人民币，否则取条数最多者（并列看月费）。
export function pickPrimaryCurrency(byCurrency) {
  if (byCurrency.get("CNY")?.monthly > 0) return "CNY";
  let primary = "CNY", best = null;
  for (const code of CURRENCY_ORDER) {
    const entry = byCurrency.get(code);
    if (entry && entry.count > 0 && (!best || entry.count > best.count
        || (entry.count === best.count && entry.monthly > best.monthly))) {
      primary = code; best = entry;
    }
  }
  return primary;
}

// 分类回显：预置外分类归入“其他”并保留原值。
export function categorySelection(category, categories) {
  const cat = category || "";
  if (!cat || categories.includes(cat)) return { select: cat, custom: "" };
  return { select: "__custom__", custom: cat };
}

export function isExpiryManual(sub) {
  if (!sub || sub.type === "buyout" || !sub.expiry_date) return false;
  // 开始日加整周期、含月末锚点版，都算自动到期日。
  if (sub.expiry_date === addMonths(sub.start_date, sub.cycle_months)) return false;
  const anchor = sub.anchor_day || 0;
  const [y, m, d] = sub.start_date.split("-").map(Number);
  const startIsMonthEnd = d === new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (anchor >= 29 && startIsMonthEnd
      && sub.expiry_date === addMonths(sub.start_date, sub.cycle_months, anchor)) return false;
  return true;
}

// 只返回改过的字段，避免覆盖别处新改动。
export function changedFields(original, current) {
  const out = {};
  for (const key of Object.keys(current)) {
    if (original[key] !== current[key]) out[key] = current[key];
  }
  return out;
}

export function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function diffDays(fromStr, toStr) {
  return Math.round((Date.parse(toStr) - Date.parse(fromStr)) / 86400000);
}
// 实际跨度折算月数；月均价按开始日到到期日算，时长选择仅定位到期日。
export function periodMonths(start, expiry) {
  if (!start || !expiry || expiry <= start) return 0;
  const [sy, sm] = start.split("-").map(Number);
  const [ey, em] = expiry.split("-").map(Number);
  let whole = (ey - sy) * 12 + (em - sm);
  let anchor = addMonths(start, whole);
  if (anchor > expiry) { whole -= 1; anchor = addMonths(start, whole); }
  const next = addMonths(start, whole + 1);
  // 超出整月 3 天内按整月算；短周期按实际天数比例算。
  if (whole >= 1 && diffDays(anchor, expiry) <= 3) return whole;
  return whole + diffDays(anchor, expiry) / diffDays(anchor, next);
}
export function periodLabel(sub) {
  if (!sub || !sub.expiry_date) return cycleLabel(sub?.cycle_months);
  if (!isExpiryManual(sub)) return cycleLabel(sub.cycle_months);
  const months = periodMonths(sub.start_date, sub.expiry_date);
  if (Number.isInteger(months) && months >= 1) return cycleLabel(months);
  const days = diffDays(sub.start_date, sub.expiry_date);
  return days > 0 ? `${days}天` : cycleLabel(sub.cycle_months);
}
// 续费顺延一个实际跨度：整周期按月，手改跨度按天。
export function renewExpiry(sub, today) {
  const base = sub.days_left < 0 ? today : sub.expiry_date;
  if (!isExpiryManual(sub)) {
    return addMonths(base, sub.cycle_months, sub.days_left < 0 ? 0 : (sub.anchor_day || 0));
  }
  return addDays(base, Math.max(1, diffDays(sub.start_date, sub.expiry_date)));
}

// 列表筛选：关键词、分类、状态三者叠加（都满足才显示），与 app.js 现行语义一致。
export function matchesFilters(sub, { filter = "all", categoryFilter = "", keyword = "" } = {}) {
  const kw = String(keyword || "").trim().toLowerCase();
  if (kw && ![sub.name, sub.category, sub.notes, sub.payment_method]
    .some((v) => (v || "").toLowerCase().includes(kw))) return false;
  // 分类精确筛，未分类对应空分类，不走搜索框的包含匹配。
  if (categoryFilter && (sub.category || "未分类") !== categoryFilter) return false;
  const buyout = sub.type === "buyout";
  if (filter === "soon") return !buyout && sub.status === "active" && sub.days_left >= 0 && sub.days_left <= 30;
  if (filter === "expired") return !buyout && sub.status === "active" && sub.days_left < 0;
  if (filter === "cancelled") return sub.status === "cancelled";
  if (filter === "buyout") return buyout;
  return true;
}
