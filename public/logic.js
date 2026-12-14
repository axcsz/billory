// 前端纯逻辑：页面（app.js）和 node 测试共用同一份，避免改一处悄悄弄坏另一处。
// 这里只放不碰 DOM 的函数。

// 币种存代码，显示换符号；日元 JP¥ 与人民币 ¥ 区分，且不显示小数。不做汇率换算，统计按币种分开算。
export const CURRENCY_SYMBOLS = { CNY: "¥", USD: "$", EUR: "€", GBP: "£", JPY: "JP¥", HKD: "HK$", TWD: "NT$" };
export const CURRENCY_ORDER = Object.keys(CURRENCY_SYMBOLS);
export const CURRENCY_NAMES = { CNY: "人民币", USD: "美元", EUR: "欧元", GBP: "英镑", JPY: "日元", HKD: "港币", TWD: "台币" };
const CURRENCY_ALIASES = {
  "¥": "CNY", "￥": "CNY", "元": "CNY", "RMB": "CNY", "人民币": "CNY",
  "$": "USD", "美元": "USD", "€": "EUR", "欧元": "EUR",
  "£": "GBP", "英镑": "GBP", "JP¥": "JPY", "円": "JPY", "日元": "JPY",
  "HK$": "HKD", "港币": "HKD", "NT$": "TWD", "台币": "TWD", "新台币": "TWD",
};
export function isSupportedCurrency(c) {
  const raw = String(c || "").trim();
  return !raw || !!CURRENCY_SYMBOLS[raw.toUpperCase()] || !!CURRENCY_ALIASES[raw];
}

export function normalizeCurrency(c) {
  const raw = String(c || "").trim();
  if (CURRENCY_SYMBOLS[raw.toUpperCase()]) return raw.toUpperCase();
  return CURRENCY_ALIASES[raw] || "CNY";
}

export function money(n, currency) {
  return Number(n || 0).toLocaleString("zh-CN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: normalizeCurrency(currency) === "JPY" ? 0 : 2,
  });
}

export function priceText(amount, currency) {
  const code = normalizeCurrency(currency);
  return CURRENCY_SYMBOLS[code] + money(amount, code);
}

export function cycleLabel(months) {
  return { 1: "月", 3: "季", 6: "半年", 12: "年", 24: "2年", 36: "3年", 48: "4年", 60: "5年" }[months] || `${months}个月`;
}

// anchorDay 是续费锚点日（1–31）：1月31日续到2月28日后下次回3月31日，不漂移
export function addMonths(dateStr, months, anchorDay = 0) {
  const [y, m, d0] = dateStr.split("-").map(Number);
  const d = anchorDay >= 1 && anchorDay <= 31 ? anchorDay : d0;
  const date = new Date(Date.UTC(y, m - 1, 1));
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(d, last));
  return date.toISOString().slice(0, 10);
}

// 概览主数字用哪个币种：优先人民币（月费 > 0 时），否则条数最多的（并列看月费）。
// byCurrency: Map<代码, {monthly, count}>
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

// 编辑回显分类：预置分类直接选；不在预置列表的归「其他」+ 自定义框填原值，不改掉用户的分类。
export function categorySelection(category, categories) {
  const cat = category || "";
  if (!cat || categories.includes(cat)) return { select: cat, custom: "" };
  return { select: "__custom__", custom: cat };
}

// 到期日是不是手改过的：等于开始日+时长的是自动算的（改时长继续联动），否则锁定不覆盖。
export function isExpiryManual(sub) {
  if (!sub || sub.type === "buyout" || !sub.expiry_date) return false;
  // 自动算的到期日等于开始日+时长；月末锚点版（2月28日->3月31日，锚点31大于开始日）
  // 也算自动。只看锚点版会把手改的 11月9日->12月24日误判成整月
  if (sub.expiry_date === addMonths(sub.start_date, sub.cycle_months)) return false;
  const anchor = sub.anchor_day || 0;
  const [y, m, d] = sub.start_date.split("-").map(Number);
  const startIsMonthEnd = d === new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (anchor >= 29 && startIsMonthEnd
      && sub.expiry_date === addMonths(sub.start_date, sub.cycle_months, anchor)) return false;
  return true;
}

// 编辑保存只发改过的字段：和打开弹窗时的原记录逐字段比，避免整表覆盖别处的新改动。
export function changedFields(original, current) {
  const out = {};
  for (const key of Object.keys(current)) {
    if (original[key] !== current[key]) out[key] = current[key];
  }
  return out;
}

// 实际跨度折算成月数：整月整年正好是整数，手改到期日的按天比例折算。
// 时长选择只是定位到期日的快捷方式，月均价按开始日到到期日算 (xiaobai 定)。
export function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function diffDays(fromStr, toStr) {
  return Math.round((Date.parse(toStr) - Date.parse(fromStr)) / 86400000);
}
export function periodMonths(start, expiry) {
  if (!start || !expiry || expiry <= start) return 0;
  const [sy, sm] = start.split("-").map(Number);
  const [ey, em] = expiry.split("-").map(Number);
  let whole = (ey - sy) * 12 + (em - sm);
  let anchor = addMonths(start, whole);
  if (anchor > expiry) { whole -= 1; anchor = addMonths(start, whole); }
  const next = addMonths(start, whole + 1);
  // 有的会员按 31 天算一个月、有的按实际月份，到期日会差几天：
  // 离整月只差 3 天以内按整月算，不因多 1 天摊薄月均 (xiaobai 定)
  // 只容差多出来的天数（31 天制比实际月份长）；短周期如 28 天按实际比例算
  if (whole >= 1 && diffDays(anchor, expiry) <= 3) return whole;
  return whole + diffDays(anchor, expiry) / diffDays(anchor, next);
}
// 价格后缀按实际跨度：正好整周期写 /月 /年，手改过的写 /45天
export function periodLabel(sub) {
  if (!sub || !sub.expiry_date) return cycleLabel(sub?.cycle_months);
  if (!isExpiryManual(sub)) return cycleLabel(sub.cycle_months);
  const months = periodMonths(sub.start_date, sub.expiry_date);
  if (Number.isInteger(months) && months >= 1) return cycleLabel(months);
  const days = diffDays(sub.start_date, sub.expiry_date);
  return days > 0 ? `${days}天` : cycleLabel(sub.cycle_months);
}
// 续费顺延一个实际跨度：整周期按月加（保锚点），手改跨度按天加
export function renewExpiry(sub, today) {
  const base = sub.days_left < 0 ? today : sub.expiry_date;
  if (!isExpiryManual(sub)) {
    return addMonths(base, sub.cycle_months, sub.days_left < 0 ? 0 : (sub.anchor_day || 0));
  }
  return addDays(base, Math.max(1, diffDays(sub.start_date, sub.expiry_date)));
}
