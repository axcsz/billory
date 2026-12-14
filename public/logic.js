// 前端纯逻辑：页面（app.js）和 node 测试共用同一份，避免改一处悄悄弄坏另一处。
// 这里只放不碰 DOM 的函数。

// 币种存代码，显示换符号；日元 JP¥ 与人民币 ¥ 区分，且不显示小数。不做汇率换算，统计按币种分开算。
export const CURRENCY_SYMBOLS = { CNY: "¥", USD: "$", EUR: "€", GBP: "£", JPY: "JP¥", HKD: "HK$", TWD: "NT$" };
export const CURRENCY_ORDER = Object.keys(CURRENCY_SYMBOLS);

export function normalizeCurrency(c) {
  const raw = String(c || "").trim().toUpperCase();
  if (CURRENCY_SYMBOLS[raw]) return raw;
  return { "¥": "CNY", "￥": "CNY", "$": "USD", "€": "EUR", "£": "GBP", "JP¥": "JPY", "HK$": "HKD", "NT$": "TWD" }[String(c || "").trim()] || "CNY";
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
    if (entry && entry.monthly > 0 && (!best || entry.count > best.count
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
  return sub.expiry_date !== addMonths(sub.start_date, sub.cycle_months, sub.anchor_day || 0);
}

// 编辑保存只发改过的字段：和打开弹窗时的原记录逐字段比，避免整表覆盖别处的新改动。
export function changedFields(original, current) {
  const out = {};
  for (const key of Object.keys(current)) {
    if (original[key] !== current[key]) out[key] = current[key];
  }
  return out;
}
