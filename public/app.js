import {
  CURRENCY_ORDER, CURRENCY_NAMES, normalizeCurrency, priceText, addMonths,
  pickPrimaryCurrency, categorySelection, isExpiryManual, changedFields,
  periodLabel, renewExpiry, diffDays, matchesFilters,
} from "./logic.js";
import { createApi } from "./api.js";

const $ = (id) => document.getElementById(id);
let subscriptions = [];
let selectedCurrency = "";
let today = "";
let filter = "all";
let categoryFilter = "";
let viewMode = "card";
let catExpanded = false;
try {
  if (localStorage.getItem("sm-view-mode") === "table") viewMode = "table";
} catch { /* 隐私模式读不到就用卡片 */ }
let initialized = true;
// 会话代次：每次回到登录页递增，在途请求回来时发现代次变了就丢弃，防止登出后界面复活。
let authGeneration = 0;

function setBusy(btn, busy, busyText) {
  if (!btn) return;
  if (busy) {
    btn.dataset.label = btn.textContent;
    btn.textContent = busyText;
    btn.disabled = true;
  } else {
    btn.textContent = btn.dataset.label || btn.textContent;
    btn.disabled = false;
  }
}

// toast 排队显示：带撤销的不会被后面的普通提示顶掉；悬停/聚焦时暂停计时，键盘来得及点撤销。
const toastQueue = [];
let toastShowing = false;
let toastTimer = null;
let toastRemaining = 0;
let toastStartedAt = 0;
function toast(msg, undo) {
  if (!$("authCard").hidden) return; // 已登出时不弹旧会话的提示
  toastQueue.push({ msg, undo });
  showNextToast();
}
function showNextToast() {
  if (toastShowing || !toastQueue.length) return;
  toastShowing = true;
  const { msg, undo } = toastQueue.shift();
  const el = $("toast");
  el.textContent = msg;
  if (undo) {
    const btn = document.createElement("button");
    btn.type = "button"; btn.textContent = "撤销";
    btn.addEventListener("click", async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      finishToast();
      await undo();
    });
    el.appendChild(btn);
  }
  el.hidden = false;
  toastRemaining = undo ? 8000 : 2600;
  resumeToastTimer();
}
function resumeToastTimer() {
  if (!toastShowing || toastTimer) return;
  toastStartedAt = Date.now();
  toastTimer = setTimeout(finishToast, toastRemaining);
}
function pauseToastTimer() {
  if (!toastTimer) return;
  clearTimeout(toastTimer);
  toastTimer = null;
  toastRemaining = Math.max(0, toastRemaining - (Date.now() - toastStartedAt));
}
function finishToast() {
  clearTimeout(toastTimer);
  toastTimer = null;
  toastShowing = false;
  $("toast").hidden = true;
  showNextToast();
}
function clearToasts() {
  toastQueue.length = 0;
  clearTimeout(toastTimer);
  toastTimer = null;
  toastShowing = false;
  $("toast").hidden = true;
  $("toast").textContent = "";
}
for (const ev of ["mouseenter", "focusin"]) $("toast").addEventListener(ev, pauseToastTimer);
for (const ev of ["mouseleave", "focusout"]) $("toast").addEventListener(ev, resumeToastTimer);

const api = createApi({ getGeneration: () => authGeneration, onUnauthorized: () => showAuth() });

function shortDate(dateStr) {
  const [y, m, d] = dateStr.split("-");
  return `${y}/${m}/${d}`;
}

function localDateStr(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

const AVATAR_COLORS = [
  ["#f6ddcf", "#9a4a2f"], ["#d9e8d2", "#3f6b45"], ["#f3e3b8", "#8a6d1f"],
  ["#d3e0ee", "#3d5a7a"], ["#f0d9c8", "#7d4a38"], ["#e3ddc8", "#5c5a3e"],
  ["#f4d2cc", "#96504a"], ["#cfe6da", "#2f6b5e"],
];

// 常见应用名对应官网域名，供自动取图标；识别不到用首字头像。
const ICON_DOMAINS = {
  "爱奇艺": "iqiyi.com", "腾讯视频": "v.qq.com", "优酷": "youku.com", "哔哩哔哩": "bilibili.com",
  "bilibili": "bilibili.com", "b站": "bilibili.com", "芒果tv": "mgtv.com", "芒果": "mgtv.com",
  "网易云音乐": "music.163.com", "qq音乐": "y.qq.com", "酷狗": "kugou.com", "酷我": "kuwo.cn",
  "喜马拉雅": "ximalaya.com", "百度网盘": "baidu.com", "阿里云盘": "aliyundrive.com",
  "夸克": "quark.cn", "迅雷": "xunlei.com", "115": "115.com", "天翼云盘": "cloud.189.cn",
  "icloud": "icloud.com", "apple": "apple.com", "苹果": "apple.com", "netflix": "netflix.com",
  "spotify": "spotify.com", "youtube": "youtube.com", "disney": "disneyplus.com",
  "chatgpt": "chatgpt.com", "claude": "claude.ai", "微信": "weixin.qq.com", "支付宝": "alipay.com",
  "淘宝": "taobao.com", "京东": "jd.com", "拼多多": "pinduoduo.com", "知乎": "zhihu.com",
  "微博": "weibo.com", "小红书": "xiaohongshu.com", "抖音": "douyin.com", "wps": "wps.cn",
  "office": "microsoft.com", "微软": "microsoft.com", "notion": "notion.so",
  "得到": "dedao.cn", "帆书": "fanshu.com", "樊登": "fanshu.com", "keep": "gotokeep.com",
  "饿了么": "ele.me", "美团": "meituan.com", "高德": "amap.com", "滴滴": "didiglobal.com",
  "12306": "12306.cn", "学习强国": "xuexi.cn",
  "1password": "1password.com", "bitwarden": "bitwarden.com", "surge": "nssurge.com",
  "shadowrocket": "shadowrocket.app", "小火箭": "shadowrocket.app", "quantumult": "quantumult.app",
  "telegram": "telegram.org", "whatsapp": "whatsapp.com", "discord": "discord.com",
  "slack": "slack.com", "zoom": "zoom.us", "github": "github.com", "gitlab": "gitlab.com",
  "google": "google.com", "谷歌": "google.com", "gmail": "mail.google.com",
  "adobe": "adobe.com", "canva": "canva.com", "figma": "figma.com",
  "steam": "store.steampowered.com", "xbox": "xbox.com", "playstation": "playstation.com",
  "nintendo": "nintendo.com", "任天堂": "nintendo.com", "twitch": "twitch.tv",
  "hulu": "hulu.com", "max": "max.com", "hbo": "max.com", "prime": "primevideo.com",
  "patreon": "patreon.com", "substack": "substack.com", "medium": "medium.com",
  "dropbox": "dropbox.com", "onedrive": "onedrive.live.com", "evernote": "evernote.com",
  "印象笔记": "yinxiang.com", "语雀": "yuque.com", "飞书": "feishu.cn", "钉钉": "dingtalk.com",
  "企业微信": "work.weixin.qq.com", "腾讯会议": "meeting.tencent.com",
  "百度": "baidu.com", "搜狗": "sogou.com", "豆瓣": "douban.com", "豆包": "doubao.com",
  "kimi": "kimi.com", "deepseek": "deepseek.com", "通义": "tongyi.aliyun.com",
  "文心": "yiyan.baidu.com", "讯飞": "xfyun.cn", "剪映": "capcut.cn", "醒图": "xintu.cn",
  "美图": "meitu.com", "黄油相机": "huangyouxiangji.com", "vsco": "vsco.co",
  "lightroom": "adobe.com", "photoshop": "adobe.com", "剪辑": "capcut.cn",
  "樱桃": "cherry.com", "网易": "163.com", "有道": "youdao.com", "扇贝": "shanbay.com",
  "多邻国": "duolingo.com", "duolingo": "duolingo.com", "薄荷": "boohee.com",
  "咕咚": "codoon.com", "悦跑圈": "joyrun.com",
  "墨迹天气": "moji.com", "彩云天气": "caiyunapp.com", "航旅纵横": "umetrip.com",
  "携程": "ctrip.com", "飞猪": "fliggy.com", "去哪儿": "qunar.com", "马蜂窝": "mafengwo.cn",
  "大众点评": "dianping.com", "闲鱼": "goofish.com", "转转": "zhuanzhuan.com",
  "同花顺": "10jqka.com.cn", "东方财富": "eastmoney.com", "雪球": "xueqiu.com",
  "虎牙": "huya.com", "斗鱼": "douyu.com", "快手": "kuaishou.com", "西瓜视频": "ixigua.com",
  "咪咕": "miguvideo.com", "央视频": "yangshipin.cn",
};

const iconDomainCache = new Map();
function iconDomainFor(sub) {
  if (sub.icon_domain) return sub.icon_domain;
  const name = sub.name.toLowerCase().replace(/\s+/g, "");
  if (iconDomainCache.has(name)) return iconDomainCache.get(name);
  let domain = "";
  for (const [key, value] of Object.entries(ICON_DOMAINS)) {
    if (name.includes(key)) { domain = value; break; }
  }
  iconDomainCache.set(name, domain);
  return domain;
}

function avatar(sub) {
  let hash = 0;
  for (const ch of sub.name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const [bg, fg] = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  const initial = esc(sub.name.match(/[\p{L}\p{N}]/u)?.[0] || "?");
  const domain = iconDomainFor(sub);
  const img = `<img class="avatar-img" src="/api/icon?v=4&name=${encodeURIComponent(sub.name)}&domain=${encodeURIComponent(domain)}" alt="" width="46" height="46" loading="lazy" decoding="async">`;
  return `<div class="avatar" style="--avatar-bg:${bg};--avatar-fg:${fg}" aria-hidden="true"><span>${initial}</span>${img}</div>`;
}


// 分类以 index.html 的下拉选项为准，这里派生。
const CATEGORIES = [...$("fCategory").options].map((o) => o.value).filter((v) => v && v !== "__custom__");
const isBuyout = (s) => s.type === "buyout";
// 图标加载后淡入，失败时显示首字头像。
document.addEventListener("load", (e) => {
  if (e.target.classList?.contains("avatar-img")) e.target.classList.add("loaded");
}, true);
document.addEventListener("error", (e) => {
  if (e.target.classList?.contains("avatar-img")) e.target.remove();
}, true);

function daysBadge(sub) {
  if (isBuyout(sub)) return `<span class="badge ok">买断</span>`;
  if (sub.status === "cancelled") return `<span class="badge grey">已停订</span>`;
  if (sub.days_left < 0) return `<span class="badge danger">已过期 ${-sub.days_left} 天</span>`;
  if (sub.days_left === 0) return `<span class="badge danger">今天到期</span>`;
  if (sub.days_left <= 7) return `<span class="badge warn">剩 ${sub.days_left} 天</span>`;
  return `<span class="badge ok">剩 ${sub.days_left} 天</span>`;
}

function cycleProgress(sub) {
  const total = diffDays(sub.start_date, sub.expiry_date);
  if (total <= 0) return today >= sub.expiry_date ? 100 : 0;
  return Math.min(100, Math.max(0, Math.round((diffDays(sub.start_date, today) / total) * 100)));
}

let chartSignature = "";
// 重绘会换掉按钮节点，键盘焦点会掉回 body；重绘前记下焦点控件的标识，重绘后找回同标识控件。
function focusSelector(el) {
  if (!el || el === document.body) return "";
  const d = el.dataset || {};
  if (d.calDay) return `[data-cal-day="${d.calDay}"]`;
  if (d.catJump) return `[data-cat-jump="${CSS.escape(d.catJump)}"]`;
  if (d.catExpand !== undefined) return "[data-cat-expand]";
  if (d.currency) return `[data-currency="${d.currency}"]`;
  if (d.calAction && d.id) return `[data-cal-action="${d.calAction}"][data-id="${d.id}"]`;
  if (d.action && d.id) return `[data-action="${d.action}"][data-id="${d.id}"]`;
  if (d.emptyAction) return `[data-empty-action="${d.emptyAction}"]`;
  if (d.clearCategory !== undefined) return "[data-clear-category]";
  return el.id ? `#${CSS.escape(el.id)}` : "";
}
function captureFocus() {
  const el = document.activeElement;
  return el && !el.closest("dialog") ? focusSelector(el) : "";
}
function restoreFocus(selector) {
  if (!selector) return;
  const el = document.querySelector(selector);
  if (el && document.activeElement !== el) el.focus({ preventScroll: true });
}
// 只绘当前可见页，切页时 showPage 补绘，保证数据新又不白绘另外两页。
function render() {
  if (!$("settingsDialog").hidden || !$("authCard").hidden) return;
  if (currentPage === "subs") renderList();
  else if (currentPage === "calendar") renderCalendar();
  else renderStats();
}
function renderStats() {
  const focus = captureFocus();
  $("summaryCard").setAttribute("aria-busy", "false");
  const active = subscriptions.filter((s) => s.status === "active" && !isBuyout(s));
  $("statActive").textContent = active.length;
  const soonCount = active.filter((s) => s.days_left >= 0 && s.days_left <= 7).length;
  const expiredCount = active.filter((s) => s.days_left < 0).length;
  $("statSoon").textContent = soonCount;
  $("statExpired").textContent = expiredCount;
  $("statBuyout").textContent = subscriptions.filter(isBuyout).length;
  // 有过期订阅时，概览卡上方先出红色横幅，点整条去已过期筛选。
  const bannerEl = $("attentionBanner");
  if (bannerEl) {
    const oldest = active.filter((s) => s.days_left < 0).sort((x, y) => x.days_left - y.days_left)[0];
    bannerEl.hidden = !oldest;
    if (oldest) {
      $("attentionText").textContent = `${oldest.name} 等 ${expiredCount} 项订阅已过期`;
    }
  }
  $("statSoon").closest(".mini-stat").classList.toggle("zero", soonCount === 0);
  $("statExpired").closest(".mini-stat").classList.toggle("zero", expiredCount === 0);
  // 按币种分别统计，不混加；主币种优先人民币。
  const byCurrency = new Map();
  for (const s of active) {
    const code = normalizeCurrency(s.currency);
    const entry = byCurrency.get(code) || { monthly: 0, count: 0 };
    entry.monthly += s.monthly_cost || 0;
    entry.count += 1;
    byCurrency.set(code, entry);
  }
  const primary = pickPrimaryCurrency(byCurrency);
  const allCurrencies = CURRENCY_ORDER.filter((code) => byCurrency.get(code)?.monthly > 0);
  if (!allCurrencies.includes(selectedCurrency)) selectedCurrency = primary;
  const shownMonthly = byCurrency.get(selectedCurrency)?.monthly || 0;
  // 多币种时币种名已在下拉按钮上，标签不再重复一遍。
  $("statLabel").textContent = allCurrencies.length >= 2
    ? "每月支出"
    : `每月支出（${CURRENCY_NAMES[selectedCurrency] || selectedCurrency}）`;
  const heroText = priceText(shownMonthly, selectedCurrency);
  const heroParts = heroText.match(/^([^\d]+)([\d,]+)(\.[\d]+)?$/);
  if (heroParts) {
    $("statMonthly").innerHTML = `<span class="hero-sym">${esc(heroParts[1])}</span><span class="hero-int">${esc(heroParts[2])}</span>${heroParts[3] ? `<span class="hero-frac">${esc(heroParts[3])}</span>` : ""}`;
  } else {
    $("statMonthly").textContent = heroText;
  }
  const zeroEl = $("zeroNote");
  const hasAny = subscriptions.length > 0;
  zeroEl.hidden = !(hasAny && active.length === 0);
  if (!zeroEl.hidden) zeroEl.textContent = "没有计入每月支出的订阅（买断和停订不计）。";
  $("statYearly").textContent = `一年约 ${priceText(Math.round(shownMonthly * 12), selectedCurrency)}`;
  $("currencyPicker").hidden = allCurrencies.length < 2;
  $("currencyTriggerCode").textContent = selectedCurrency;
  $("currencyTriggerName").textContent = CURRENCY_NAMES[selectedCurrency] || selectedCurrency;
  $("currencyMenu").innerHTML = allCurrencies.map((code) => {
    const entry = byCurrency.get(code);
    const isActive = code === selectedCurrency;
    return `<button type="button" role="menuitemradio" aria-checked="${isActive}" class="currency-option${isActive ? " active" : ""}" data-currency="${code}"><span class="currency-option-meta"><span class="currency-option-code">${esc(CURRENCY_NAMES[code] || code)} · ${code}</span><span class="currency-option-count">${entry.count} 项订阅</span></span><span class="currency-option-amt">${esc(priceText(entry.monthly, code))}/月</span></button>`;
  }).join("");
  const autoWrap = $("autoTrackWrap");
  if (autoWrap) {
    let autoM = 0, manualM = 0;
    for (const s of active) {
      if (normalizeCurrency(s.currency) !== selectedCurrency || !s.monthly_cost) continue;
      if (s.auto_renew) autoM += s.monthly_cost; else manualM += s.monthly_cost;
    }
    const totM = autoM + manualM;
    const pctAuto = totM > 0 ? Math.round((autoM / totM) * 100) : 0;
    autoWrap.hidden = totM <= 0;
    if (!autoWrap.hidden) {
      autoWrap.innerHTML = `<div class="auto-track"><span style="width:${pctAuto}%"></span></div><div class="auto-track-meta"><span>自动续费 <strong>${esc(priceText(autoM, selectedCurrency))}</strong>/月（${pctAuto}%）</span><span>手动 <strong>${esc(priceText(manualM, selectedCurrency))}</strong>/月</span></div>`;
    }
  }
  const cadenceWrap = $("cadenceWrap");
  if (cadenceWrap) {
    const nowC = new Date();
    const bars12 = [];
    for (let i = 0; i < 12; i++) {
      const dd = new Date(nowC.getFullYear(), nowC.getMonth() + i, 1);
      bars12.push({ m: dd.getMonth() + 1, label: `${dd.getFullYear()}年${dd.getMonth() + 1}月`, total: 0, count: 0 });
    }
    for (const s of active) {
      if (normalizeCurrency(s.currency) !== selectedCurrency || !s.expiry_date || !s.price) continue;
      const [ey, em] = s.expiry_date.split("-").map(Number);
      const step = Math.max(1, s.cycle_months || 1);
      const startIdx = (ey - nowC.getFullYear()) * 12 + (em - 1 - nowC.getMonth());
      for (let k = startIdx; k < 12; k += step) {
        if (k >= 0 && k < 12) { bars12[k].total += s.price; bars12[k].count += 1; }
      }
    }
    const max12 = Math.max(...bars12.map((b) => b.total), 1);
    const has12 = bars12.some((b) => b.total > 0);
    cadenceWrap.hidden = !has12;
    if (has12) {
      cadenceWrap.innerHTML = `<div class="cadence-head"><span>未来 12 个月扣费节奏</span></div><div class="cadence-strip" role="img" aria-label="未来 12 个月预计扣费：${esc(bars12.filter((b) => b.total > 0).map((b) => `${b.label} ${priceText(b.total, selectedCurrency)}，${b.count} 笔`).join("；") || "无")}">${bars12.map((b, i) => `<div class="cadence-col${i === 0 ? " current" : ""}" title="${esc(b.label)}：${b.count ? esc(priceText(b.total, selectedCurrency)) + "（" + b.count + " 笔）" : "无待续扣费"}"><div class="cadence-bar-track"><div class="cadence-bar${b.total <= 0 ? " is-empty" : ""}${i === 0 ? " current" : ""}" style="height:${b.total > 0 ? Math.max(18, Math.round((b.total / max12) * 100)) : 8}%"></div></div><span class="cadence-label">${b.m}</span></div>`).join("")}</div><div class="cadence-foot">本月预计 ${esc(priceText(bars12[0].total, selectedCurrency))} · 下月预计 ${esc(priceText(bars12[1].total, selectedCurrency))}</div>`;
    }
  }
  const upCard = $("upcomingCard");
  const upList = $("upcomingList");
  if (upCard && upList) {
    const soonest = [...active].sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999)).slice(0, 5);
    upCard.hidden = soonest.length === 0;
    upList.innerHTML = soonest.map((s) => `<div class="upcoming-row"><div class="upcoming-left">${avatar(s)}<div class="shrink"><div class="upcoming-title">${esc(s.name)}</div><div class="upcoming-sub">${esc(shortDate(s.expiry_date))} · ${daysBadge(s)}${s.payment_method ? " · " + esc(s.payment_method) : ""}</div></div></div><div class="upcoming-right"><div class="upcoming-price">${s.price ? esc(priceText(s.price, s.currency)) + `<span class="muted price-suffix">/${esc(periodLabel(s))}</span>` : "免费"}</div><button type="button" class="btn btn-sm ${s.days_left <= 7 ? "primary" : "renew"}" data-action="renew" data-id="${Number(s.id)}">续费</button></div></div>`).join("");
  }

  const catMap = new Map();
  for (const s of active) {
    if (normalizeCurrency(s.currency) !== selectedCurrency || !s.monthly_cost) continue;
    const key = s.category || "未分类";
    catMap.set(key, (catMap.get(key) || 0) + s.monthly_cost);
  }
  const allCats = [...catMap.entries()].sort((x, y) => y[1] - x[1]);
  // 分类多了先看前 5 个，其余合并成「其他」，点开在卡内滚动看全部，卡不越撑越高。
  const cats = catExpanded ? allCats : allCats.slice(0, 5);
  const restCats = catExpanded ? [] : allCats.slice(5);
  const showTrend = active.some((s) => normalizeCurrency(s.currency) === selectedCurrency && s.monthly_cost);
  $("categoryWrap").hidden = !showTrend;
  $("categoryCard").hidden = cats.length < 1;
  $("trendCard").hidden = !showTrend;
  $("categoryWrap").classList.toggle("single", cats.length < 1 || !showTrend);
  const selectedLabel = CURRENCY_NAMES[selectedCurrency] || selectedCurrency;
  $("trendSub").textContent = `近 6 个月每月支出（${selectedLabel}）`;
  $("categorySub").textContent = allCats.length > 5 && !catExpanded
    ? `各分类每月支出（${selectedLabel}，共 ${allCats.length} 个）`
    : `各分类每月支出（${selectedLabel}）`;
  // 数据未变时不重建图表。
  const signature = JSON.stringify([selectedCurrency, shownMonthly, cats, catExpanded, allCats.length,
    active.map((s) => [s.id, s.start_date, s.created_at, s.monthly_cost, s.currency])]);
  if (showTrend && signature !== chartSignature) {
    chartSignature = signature;
    const CAT_COLORS = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `var(--chart-${i})`);
    const isWideSym = selectedCurrency === "JPY" || selectedCurrency === "HKD" || selectedCurrency === "TWD";
    const W = 540, H = 188, padL = isWideSym ? 68 : 54, padT = 18, plotH = 132, plotW = W - padL - 18;
    const grid = (max) => [0, 1, 2, 3].map((i) => {
      const y = padT + plotH - (plotH / 3) * i;
      return `<line x1="${padL}" y1="${y}" x2="${W - 8}" y2="${y}" class="chart-grid"/><text x="${padL - 6}" y="${y + 4}" text-anchor="end" class="chart-axis">${max < 10 ? +((max / 3) * i).toFixed(1) : Math.round((max / 3) * i)}</text>`;
    }).join("");
    const now = new Date();
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      const endStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
      let sum = 0;
      for (const sub of active) {
        if (normalizeCurrency(sub.currency) !== selectedCurrency || !sub.monthly_cost) continue;
        // 存续按录入时间算，续费改 start_date 不影响历史月份。
        const sinceStr = sub.created_at ? localDateStr(new Date(sub.created_at)) : sub.start_date;
        if (sinceStr && sinceStr > endStr) continue;
        sum += sub.monthly_cost;
      }
      months.push({ label: `${d.getMonth() + 1}月`, value: i === 0 ? shownMonthly : sum });
    }
    const tMax = Math.max(...months.map((m) => m.value), 1) * 1.15;
    const pts = months.map((m, i) => [padL + (plotW / 5) * i, padT + plotH - (m.value / tMax) * plotH]);
    const line = pts.map((pt) => pt.join(",")).join(" ");
    $("trendChart").innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="近6个月支出趋势，本月 ${esc(priceText(shownMonthly, selectedCurrency))}">${grid(tMax)}<polygon points="${padL},${padT + plotH} ${line} ${padL + plotW},${padT + plotH}" class="trend-area"/><polyline points="${line}" class="trend-line"/>${pts.map((pt, i) => `<circle cx="${pt[0]}" cy="${pt[1]}" r="3.5" class="trend-dot"><title>${months[i].label} ${esc(priceText(months[i].value, selectedCurrency))}/月</title></circle>${months[i].value ? `<text x="${pt[0]}" y="${pt[1] - 9}" text-anchor="${i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle"}" class="chart-value">${esc(priceText(months[i].value, selectedCurrency))}</text>` : ""}<text x="${pt[0]}" y="${H - 8}" text-anchor="middle" class="chart-axis">${months[i].label}</text>`).join("")}</svg>`;
    const total = allCats.reduce((sum, [, val]) => sum + val, 0);
    const topCatVal = Math.max(...cats.map(([, val]) => val), 1);
    const catRow = (name, val, color, attrs) => {
      const pct = total > 0 ? Math.round((val / total) * 100) : 0;
      const wPct = Math.max(5, Math.round((val / topCatVal) * 100));
      return `<button type="button" class="cat-row-btn" ${attrs}><span class="cat-row-head"><span><span class="cat-name">${esc(name)}</span><span class="cat-meta">${pct}%</span></span><span class="cat-amt">${esc(priceText(val, selectedCurrency))}<span class="muted price-suffix">/月</span></span></span><span class="cat-track"><span class="cat-fill" style="width:${wPct}%;background:${color}"></span></span></button>`;
    };
    const otherVal = restCats.reduce((sum, [, val]) => sum + val, 0);
    $("categoryBars").innerHTML = `<div class="cat-list${catExpanded ? " expanded" : ""}">${cats.map(([name, val], i) =>
      catRow(name, val, CAT_COLORS[i % CAT_COLORS.length], `data-cat-jump="${esc(name)}"`)
    ).join("")}${restCats.length
      ? catRow(`其他 ${restCats.length} 个分类 · 展开`, otherVal, "var(--muted)", "data-cat-expand")
      : catExpanded && allCats.length > 5
        ? `<button type="button" class="cat-collapse" data-cat-expand>收起，只看前 5 个</button>`
        : ""}</div>`;
  }
  restoreFocus(focus);
}
function subActions(s) {
  if (isBuyout(s)) {
    return `<button class="btn ghost" data-action="edit" data-id="${Number(s.id)}">编辑</button>
          <button class="btn ghost danger-text" data-action="delete" data-id="${Number(s.id)}">删除</button>`;
  }
  return `${s.status === "active"
      ? `<button class="btn ${s.days_left <= 7 ? "urgent" : "renew"}" data-action="renew" data-id="${Number(s.id)}">续费</button>`
      : `<button class="btn primary" data-action="resume" data-id="${Number(s.id)}">恢复</button>`}
          <button class="btn ghost" data-action="edit" data-id="${Number(s.id)}">编辑</button>
          ${s.status === "active" ? `<button class="btn ghost" data-action="cancel" data-id="${Number(s.id)}">停订</button>` : ""}
          <button class="btn ghost danger-text" data-action="delete" data-id="${Number(s.id)}">删除</button>`;
}

function reminderText(s) {
  if (isBuyout(s)) return "买断，无提醒";
  const days = String(s.reminder_days || "").split(/[,，\s]+/).filter(Boolean).map(Number);
  const parts = days.map(reminderDayLabel);
  return `${s.auto_renew ? "自动续费" : "手动续费"}${parts.length ? ` · ${parts.join("/")}` : ""}`;
}

function renderTable(list) {
  const rows = list.map((s) => `<tr>
      <td><div class="cell-name">${avatar(s)}<div class="shrink"><div class="cell-title">${esc(s.name)}</div><div class="cell-sub">${esc(s.category || "未分类")}</div></div></div></td>
      <td>${daysBadge(s)}<div class="cell-sub">${isBuyout(s) ? `购买 ${esc(shortDate(s.start_date))}` : `到期 ${esc(shortDate(s.expiry_date))}`}</div></td>
      <td><div>${esc(s.payment_method || "—")}</div><div class="cell-sub">${esc(reminderText(s))}</div></td>
      <td class="num">${s.price ? `${esc(priceText(s.price, s.currency))}<div class="cell-sub">${isBuyout(s) ? "买断" : `/${esc(periodLabel(s))}`}</div>` : "免费"}</td>
      <td class="num">${!isBuyout(s) && s.monthly_cost ? `${esc(priceText(s.monthly_cost, s.currency))}<div class="cell-sub">/月</div>` : "—"}</td>
      <td><div class="cell-actions">${subActions(s)}</div></td>
    </tr>`).join("");
  return `<div class="table-wrap"><table class="subs-table"><colgroup><col style="width:22%"><col style="width:15%"><col style="width:18%"><col style="width:11%"><col style="width:10%"><col style="width:24%"></colgroup>
    <thead><tr><th>名称与分类</th><th>状态与日期</th><th>支付与提醒</th><th class="num">周期原价</th><th class="num">折算月均</th><th class="num">操作</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function renderList() {
  const focus = captureFocus();
  const keyword = $("searchInput").value.trim().toLowerCase();
  // 排序：订阅中、买断、已停订。
  const group = (s) => s.status === "cancelled" ? 2 : isBuyout(s) ? 1 : 0;
  const sortBase = subscriptions.some(isBuyout)
    ? "按到期日排，快到期的在前，买断在后"
    : "按到期日排，快到期的在前";
  $("sortNote").innerHTML = categoryFilter
    ? `${esc(sortBase)} · 只看分类「${esc(categoryFilter)}」 <button type="button" class="sort-clear" data-clear-category>清除</button>`
    : esc(sortBase);
  let list = [...subscriptions]
    .sort((a, b) => group(a) - group(b)
      || (group(a) === 1 ? b.start_date.localeCompare(a.start_date) : (a.days_left ?? 0) - (b.days_left ?? 0)))
    .filter((s) => matchesFilters(s, { filter, categoryFilter, keyword }));

  $("searchStatus").textContent = keyword ? `找到 ${list.length} 条订阅` : "";
  $("emptyHint").hidden = list.length > 0;
  if (!list.length) {
    const msg = !subscriptions.length
      ? "还没有订阅，点「添加订阅」加第一个。"
      : keyword
        ? `没找到包含「${$("searchInput").value.trim()}」的订阅。`
        : categoryFilter
          ? `分类「${categoryFilter}」下没有符合当前筛选的订阅。`
          : { soon: "未来 30 天没有要到期的。", expired: "没有已过期的订阅。", cancelled: "没有已停订的订阅。", buyout: "还没有买断的软件。" }[filter]
          || "这里没有订阅。";
    const action = !subscriptions.length
      ? `<button class="btn primary" type="button" data-empty-action="add">添加订阅</button>`
      : keyword && filter === "all" && !categoryFilter
        ? `<button class="btn" type="button" data-empty-action="clear-search">清除搜索</button>`
        : `<button class="btn" type="button" data-empty-action="show-all">恢复全部</button>`;
    $("emptyHint").innerHTML = `<p>${esc(msg)}</p>${action}`;
  }
  $("searchClear").hidden = !$("searchInput").value;

  const mode = effectiveViewMode();
  $("list").classList.toggle("table-mode", mode === "table");
  if (mode === "table") {
    $("list").innerHTML = list.length ? renderTable(list) : "";
    restoreFocus(focus);
    return;
  }

  $("list").innerHTML = list.map((s) => {
    if (isBuyout(s)) {
      const meta = [
        `<span class="expiry">购买日期：${esc(shortDate(s.start_date))}</span>`,
        s.category ? esc(s.category) : "",
        s.payment_method ? esc(s.payment_method) : "",
        s.notes ? esc(s.notes) : "",
      ].filter(Boolean).join('<span class="sep">·</span>');
      return `
      <article class="item buyout">
        <div class="item-top">
          ${avatar(s)}
          <div class="item-main">
            <h3 class="item-name">${esc(s.name)} ${daysBadge(s)}</h3>
          </div>
          ${s.price ? `<div class="item-price">${esc(priceText(s.price, s.currency))}<small>买断</small></div>` : ""}
        </div>
        <div class="item-meta">${meta}</div>
        <div class="item-actions">${subActions(s)}</div>
      </article>`;
    }
    const cls = s.status === "cancelled" ? "cancelled"
      : s.days_left < 0 ? "expired"
      : s.days_left <= 7 ? "soon" : "";
    const meta = [
      `<span class="expiry">到期日期：${esc(shortDate(s.expiry_date))}</span>`,
      s.category ? esc(s.category) : "",
      s.auto_renew ? '<span class="auto-renew">自动续费中</span>' : "",
      s.payment_method ? esc(s.payment_method) : "",
      s.notes ? esc(s.notes) : "",
    ].filter(Boolean).join('<span class="sep">·</span>');
    const pct = cycleProgress(s);
    return `
      <article class="item ${cls}">
        <div class="item-top">
          ${avatar(s)}
          <div class="item-main">
            <h3 class="item-name">${esc(s.name)} ${daysBadge(s)}</h3>
          </div>
          ${s.price ? `<div class="item-price">${esc(priceText(s.price, s.currency))}<small>/${esc(periodLabel(s))}</small></div>` : ""}
        </div>
        <div class="item-meta">${meta}</div>
        <div class="progress-row">
          <div class="progress" role="progressbar" aria-label="本周期已用 ${pct}%" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="transform:scaleX(${pct / 100})"></span></div>
        </div>
        <div class="item-actions">${subActions(s)}</div>
      </article>`;
  }).join("");
  restoreFocus(focus);
}

let loadSeq = 0;
function upsertLocal(sub) {
  loadSeq += 1; // 本地已更新，在途的旧列表响应回来也不能覆盖
  const i = subscriptions.findIndex((s) => s.id === sub.id);
  if (i >= 0) subscriptions[i] = sub; else subscriptions.push(sub);
  render();
}

async function loadSubscriptions() {
  const seq = ++loadSeq;
  try {
    const data = await api("/api/subscriptions");
    if (seq !== loadSeq) return; // 已有更新的加载或本地改动，旧响应丢弃
    subscriptions = data.subscriptions;
    today = data.today;
    $("loadingHint").hidden = true;
    render();
  } catch (err) {
    if (seq !== loadSeq || err.stale) return;
    $("loadingHint").hidden = true;
    // 刷新失败时保留现有列表。
    if (subscriptions.length) { toast("刷新失败：" + err.message); return; }
    $("list").innerHTML = "";
    $("emptyHint").hidden = false;
    $("emptyHint").innerHTML = `<p>加载失败（${esc(err.message)}），检查网络后重试。</p><button class="btn primary" type="button" data-empty-action="retry">重新加载</button>`;
  }
}

function refreshIfDayChanged() {
  if ($("appSection").hidden && $("settingsDialog").hidden) return;
  if (today && localDateStr(new Date()) !== today) loadSubscriptions();
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshIfDayChanged();
});
window.addEventListener("focus", refreshIfDayChanged);
// 页面前台挂过零点也要刷新剩余天数和日历的「今天」。
function scheduleMidnightRefresh() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
  setTimeout(() => { refreshIfDayChanged(); scheduleMidnightRefresh(); }, next - now);
}
scheduleMidnightRefresh();

// 到期日历：只放订阅中的周期订阅，买断和已停订不进日历。
let calCursor = null; // {year, month} month 0 起
let calSelectedDay = "";
function renderCalendar() {
  const focus = captureFocus();
  const todayStr = today || localDateStr(new Date());
  if (!calCursor) {
    const [y, m] = todayStr.split("-").map(Number);
    calCursor = { year: y, month: m - 1 };
    calSelectedDay = todayStr;
  }
  const { year, month } = calCursor;
  const monthKey = `${year}-${String(month + 1).padStart(2, "0")}`;
  const active = subscriptions.filter((s) => s.status === "active" && !isBuyout(s) && s.expiry_date);
  const byDate = new Map();
  for (const s of active) {
    const arr = byDate.get(s.expiry_date) || [];
    arr.push(s);
    byDate.set(s.expiry_date, arr);
  }
  const monthItems = active
    .filter((s) => s.expiry_date.startsWith(monthKey))
    .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
  const totals = new Map();
  for (const s of monthItems) {
    const code = normalizeCurrency(s.currency);
    totals.set(code, (totals.get(code) || 0) + (s.price || 0));
  }
  $("calTitle").textContent = `${year} 年 ${month + 1} 月`;
  $("calSub").textContent = monthItems.length
    ? `本月到期 ${monthItems.length} 项 · 待续合计 ${[...totals.entries()].map(([code, sum]) => priceText(sum, code)).join(" + ")}`
    : "本月没有到期的周期订阅";

  const first = new Date(year, month, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = [];
  for (let i = startOffset; i > 0; i -= 1) {
    const d = new Date(year, month, 1 - i);
    cells.push({ dateStr: localDateStr(d), day: d.getDate(), inMonth: false });
  }
  for (let d = 1; d <= daysInMonth; d += 1) {
    cells.push({ dateStr: `${monthKey}-${String(d).padStart(2, "0")}`, day: d, inMonth: true });
  }
  while (cells.length % 7) {
    const d = new Date(year, month + 1, cells.length % 7 ? (cells.length - startOffset - daysInMonth + 1) : 1);
    cells.push({ dateStr: localDateStr(d), day: d.getDate(), inMonth: false });
  }
  $("calGrid").classList.toggle("is-empty-month", !monthItems.length);
  $("calGrid").innerHTML = cells.map((cell, i) => {
    const items = byDate.get(cell.dateStr) || [];
    const cls = [
      "cal-cell",
      cell.inMonth ? "" : "outside",
      i % 7 >= 5 ? "weekend" : "",
      cell.dateStr === todayStr ? "today" : "",
      cell.dateStr === calSelectedDay ? "selected" : "",
    ].filter(Boolean).join(" ");
    const chips = items.slice(0, 2).map((s) => {
      const tone = s.days_left < 0 ? "danger" : s.days_left <= 7 ? "warn" : "";
      return `<span class="cal-chip ${tone}"><span class="cal-chip-name">${esc(s.name)}</span>${s.price ? `<span class="cal-chip-price">${esc(priceText(s.price, s.currency))}</span>` : ""}</span>`;
    }).join("");
    const more = items.length > 2 ? `<span class="cal-more">+${items.length - 2} 项</span>` : "";
    const [cy, cm, cd] = cell.dateStr.split("-").map(Number);
    const dayLabel = `${cy}年${cm}月${cd}日${cell.dateStr === todayStr ? "，今天" : ""}${items.length ? `，${items.length} 项到期` : ""}`;
    return `<button type="button" class="${cls}" data-cal-day="${cell.dateStr}" aria-pressed="${cell.dateStr === calSelectedDay}" aria-label="${dayLabel}">
      <span class="cal-cell-head"><span class="cal-day-num">${cell.day}</span>${items.length ? `<span class="cal-count">${items.length}项</span>` : ""}</span>
      ${chips}${more}
    </button>`;
  }).join("");

  const dayItems = byDate.get(calSelectedDay) || [];
  $("calDayDetail").innerHTML = `
    <h3>${esc(shortDate(calSelectedDay))}</h3>
    <p class="cal-detail-sub">${dayItems.length ? `${dayItems.length} 项到期` : "当日无到期订阅"}</p>
    ${dayItems.length ? dayItems.map((s) => `
      <div class="cal-day-item">
        <div class="cal-day-top">
          <div class="cal-day-name">${avatar(s)}<div class="shrink">
            <div class="cal-month-name">${esc(s.name)}</div>
            <div class="cal-month-sub">${s.auto_renew ? "自动续费" : "手动续费"} · ${esc(s.payment_method || s.category || "未分类")}</div>
          </div></div>
          <span class="cal-month-price">${s.price ? esc(priceText(s.price, s.currency)) : "免费"}</span>
        </div>
        <div class="cal-day-actions">
          <button type="button" class="btn ${s.days_left <= 7 ? "primary" : "renew"}" data-cal-action="renew" data-id="${Number(s.id)}">续费</button>
          <button type="button" class="btn ghost" data-cal-action="edit" data-id="${Number(s.id)}">编辑详情</button>
        </div>
      </div>`).join("")
    : `<p class="cal-empty-note">点一个有标记的日期看详情。</p>`}`;

  $("calMonthList").innerHTML = `
    <h3>本月到期清单</h3>
    ${monthItems.length ? monthItems.map((s) => `
      <button type="button" class="cal-month-row" data-cal-day="${esc(s.expiry_date)}">
        <span class="shrink">
          <span class="cal-month-name">${esc(s.name)}</span>
          <span class="cal-month-sub">${Number(s.expiry_date.slice(5, 7))}月${Number(s.expiry_date.slice(8, 10))}日 · ${esc(CURRENCY_NAMES[normalizeCurrency(s.currency)] || s.currency)}</span>
        </span>
        <span class="cal-month-price">${s.price ? esc(priceText(s.price, s.currency)) : "免费"}</span>
      </button>`).join("")
    : `<p class="cal-empty-note">本月没有到期的订阅。</p>`}`;
  restoreFocus(focus);
}

$("calendarView").addEventListener("click", async (e) => {
  const actionBtn = e.target.closest("button[data-cal-action]");
  if (actionBtn) {
    const sub = subscriptions.find((s) => String(s.id) === actionBtn.dataset.id);
    if (!sub || actionBtn.disabled) return;
    if (actionBtn.dataset.calAction === "edit") { openEdit(sub); return; }
    actionBtn.disabled = true;
    try {
      await renewSub(sub);
    } catch (err) {
      toast(err.message);
      if (err.message.includes("刚在别处被改过")) await loadSubscriptions();
    } finally {
      actionBtn.disabled = false;
    }
    return;
  }
  const dayBtn = e.target.closest("[data-cal-day]");
  if (dayBtn) {
    calSelectedDay = dayBtn.dataset.calDay;
    renderCalendar();
  }
});
$("calPrevBtn").addEventListener("click", () => {
  const d = new Date(calCursor.year, calCursor.month - 1, 1);
  calCursor = { year: d.getFullYear(), month: d.getMonth() };
  renderCalendar();
});
$("calNextBtn").addEventListener("click", () => {
  const d = new Date(calCursor.year, calCursor.month + 1, 1);
  calCursor = { year: d.getFullYear(), month: d.getMonth() };
  renderCalendar();
});
$("calTodayBtn").addEventListener("click", () => {
  calCursor = null;
  renderCalendar();
});

let currentPage = "home";
function showPage(page, push = true) {
  if (page !== "settings") currentPage = page;
  $("homeView").hidden = page !== "home";
  $("subsView").hidden = page !== "subs";
  $("calendarView").hidden = page !== "calendar";
  if (page === "calendar") renderCalendar();
  else if (page === "subs") renderList();
  else if (page === "home") renderStats();
  syncPressed(document.querySelectorAll("[data-page]"), (b) => b.dataset.page === page);
  if (push) {
    const hash = page === "subs" ? "#subs" : page === "calendar" ? "#calendar" : "";
    if (location.hash !== hash) history.pushState(null, "", location.pathname + location.search + hash);
  }
  window.scrollTo(0, 0);
}
document.querySelectorAll("[data-page]").forEach((b) => {
  b.addEventListener("click", async () => {
    if (b.dataset.page === "settings") {
      if (!$("settingsDialog").hidden) {
        if (settingsFormSnapshot() === settingsSnapshot) return;
        if (!(await askConfirm("设置有修改没保存，放弃吗？", "放弃修改", true))) return;
      }
      openSettings();
      return;
    }
    if (!$("settingsDialog").hidden) {
      if (settingsFormSnapshot() !== settingsSnapshot
          && !(await askConfirm("设置有修改没保存，放弃吗？", "放弃修改", true))) return;
      $("settingsDialog").hidden = true;
      $("appSection").hidden = false;
    }
    showPage(b.dataset.page);
  });
});

function showApp() {
  document.body.classList.add("has-app");
  document.body.classList.remove("has-auth");
  $("loadingHint").hidden = subscriptions.length > 0;
  $("authCard").hidden = true;
  $("appSection").hidden = false;
  $("topActions").hidden = false;
  $("pageNav").hidden = false;
  showPage(location.hash === "#subs" ? "subs" : location.hash === "#calendar" ? "calendar" : "home", false);
}

function showAuth() {
  authGeneration += 1; // 在途请求回来时凭代次丢弃，不复活界面
  loadSeq += 1;
  document.body.classList.remove("has-app");
  document.body.classList.add("has-auth");
  // 统一清状态与渲染区：旧条目、密钥、toast、等待中的确认框都不留。
  settleConfirm(false);
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  clearToasts();
  subscriptions = [];
  selectedCurrency = "";
  categoryFilter = "";
  catExpanded = false;
  chartSignature = "";
  calCursor = null;
  calSelectedDay = "";
  savedBotToken = "";
  settingsSnapshot = "";
  $("searchInput").value = "";
  $("searchStatus").textContent = "";
  for (const id of ["list", "upcomingList", "categoryBars", "trendChart", "calGrid",
    "calDayDetail", "calMonthList", "currencyMenu", "autoTrackWrap", "cadenceWrap"]) {
    $(id).innerHTML = "";
  }
  for (const id of ["statActive", "statSoon", "statExpired", "statBuyout"]) $(id).textContent = "—";
  $("statMonthly").textContent = "—";
  $("statYearly").textContent = "一年约 —";
  for (const id of ["attentionBanner", "zeroNote", "categoryWrap", "upcomingCard",
    "autoTrackWrap", "cadenceWrap", "emptyHint", "settingsNotice"]) {
    $(id).hidden = true;
  }
  $("channelHint").textContent = "";
  for (const id of [...Object.keys(SECRET_FIELDS),
    "authPassword", "authPasswordConfirm", "sCurrentPassword", "sNewPassword", "sNewPasswordConfirm"]) {
    $(id).value = "";
  }
  document.querySelectorAll("[data-toggle]").forEach((btn) => {
    btn.textContent = "显示";
    btn.dataset.shown = "false";
    btn.setAttribute("aria-pressed", "false");
  });
  $("loadingHint").hidden = true;
  $("authCard").hidden = false;
  $("settingsDialog").hidden = true;
  $("appSection").hidden = true;
  $("pageNav").hidden = true;
  $("topActions").hidden = true;
  $("authTitle").textContent = initialized ? "登录" : "第一次使用，设置密码";
  $("authHint").textContent = initialized
    ? "输入密码。"
    : "设置登录密码，以后打开都要输入。";
  $("authSubmit").textContent = initialized ? "登录" : "设置密码并进入";
  $("authPassword").autocomplete = initialized ? "current-password" : "new-password";
  // 首次设密码需二次确认，防输错锁死。
  $("authConfirmLabel").hidden = initialized;
  $("authPasswordConfirm").required = !initialized;
  // 8 位要求只管新设密码，登录不拦旧短密码。
  $("authPassword").minLength = initialized ? 0 : 8;
  $("authPassword").placeholder = initialized ? "输入密码…" : "至少 8 位…";
}

async function init() {
  const params = new URLSearchParams(location.search);
  if (["soon", "expired", "cancelled", "buyout"].includes(params.get("filter"))) setFilter(params.get("filter"));
  if (params.get("q")) $("searchInput").value = params.get("q");
  if (params.get("category")) categoryFilter = params.get("category");
  // 复用页面打开时并行发出的列表请求。
  const boot = window.__bootSubs ? await window.__bootSubs : null;
  if (boot && boot.status === 200 && boot.data.ok) {
    initialized = true;
    subscriptions = boot.data.subscriptions;
    today = boot.data.today;
    showApp();
    render();
    return;
  }
  const status = await api("/api/status");
  initialized = status.initialized;
  today = status.today;
  if (status.authed) {
    showApp();
    await loadSubscriptions();
  } else {
    showAuth();
  }
}

let authInFlight = false;
$("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (authInFlight) return;
  authInFlight = true;
  $("authError").hidden = true;
  if (!initialized && $("authPassword").value !== $("authPasswordConfirm").value) {
    $("authError").textContent = "两次密码不一样。";
    $("authError").hidden = false;
    $("authPasswordConfirm").focus();
    authInFlight = false;
    return;
  }
  setBusy($("authSubmit"), true, initialized ? "登录中…" : "设置中…");
  try {
    await api(initialized ? "/api/login" : "/api/setup", {
      method: "POST",
      body: JSON.stringify({ password: $("authPassword").value }),
    });
    initialized = true;
    $("authPassword").value = "";
    $("authPasswordConfirm").value = "";
    showApp();
    await loadSubscriptions();
  } catch (err) {
    $("authError").textContent = err.message;
    $("authError").hidden = false;
    $("authPassword").focus();
  } finally {
    authInFlight = false;
    setBusy($("authSubmit"), false);
  }
});

$("logoutBtn").addEventListener("click", async () => {
  const generation = authGeneration;
  authGeneration += 1; // 先让其他在途请求失效，再发退出请求
  loadSeq += 1;
  await fetch("/api/logout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
  if (authGeneration === generation + 1) showAuth();
});

function syncUrl() {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("filter", filter);
  const q = $("searchInput").value.trim();
  if (q) params.set("q", q);
  if (categoryFilter) params.set("category", categoryFilter);
  const qs = params.toString();
  history.replaceState(null, "", (qs ? `?${qs}` : location.pathname) + location.hash);
}

function syncPressed(elements, isOn) {
  elements.forEach((el) => {
    const on = isOn(el);
    el.classList.toggle("active", on);
    el.setAttribute("aria-pressed", String(on));
  });
}

function setFilter(next) {
  filter = next;
  syncPressed(document.querySelectorAll("#filterTabs button"), (b) => b.dataset.filter === next);
  syncPressed(document.querySelectorAll("[data-stat-filter]:not(#attentionBanner)"), (b) => b.dataset.statFilter === next);
}
function applyListChange() { renderList(); syncUrl(); }

document.querySelectorAll("[data-stat-filter]").forEach((b) => {
  b.addEventListener("click", () => {
    categoryFilter = "";
    $("searchInput").value = "";
    setFilter(b.dataset.statFilter); renderList(); showPage("subs"); syncUrl();
  });
});

let searchTimer = null;
$("searchInput").addEventListener("input", (e) => {
  if (e.isComposing) return; // 拼音组词中不搜，选完词再搜
  // 搜索与分类、状态筛选叠加，不清分类。
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyListChange, 120);
});
$("searchInput").addEventListener("compositionend", applyListChange);
$("searchClear").addEventListener("click", () => {
  $("searchInput").value = "";
  applyListChange();
  $("searchInput").focus();
});
$("sortNote").addEventListener("click", (e) => {
  if (!e.target.closest("[data-clear-category]")) return;
  categoryFilter = "";
  applyListChange();
});
// 手机只保留卡片，表格只在宽屏提供；存的偏好不丢，回到宽屏恢复。
function effectiveViewMode() {
  return innerWidth < 640 ? "card" : viewMode;
}
matchMedia("(max-width: 639px)").addEventListener("change", () => {
  if (!$("appSection").hidden) renderList();
});
function syncViewToggle() {
  syncPressed(document.querySelectorAll("#viewToggle button"), (b) => b.dataset.viewMode === viewMode);
}
$("viewToggle").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-view-mode]");
  if (!btn || btn.dataset.viewMode === viewMode) return;
  viewMode = btn.dataset.viewMode;
  try { localStorage.setItem("sm-view-mode", viewMode); } catch { /* 存不了就只管这次 */ }
  syncViewToggle();
  renderList();
});
syncViewToggle();

$("filterTabs").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-filter]");
  if (!btn) return;
  setFilter(btn.dataset.filter);
  applyListChange();
});
$("emptyHint").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-empty-action]");
  if (!btn) return;
  if (btn.dataset.emptyAction === "retry") loadSubscriptions();
  else if (btn.dataset.emptyAction === "add") openEdit();
  else if (btn.dataset.emptyAction === "clear-search") $("searchClear").click();
  else { $("searchInput").value = ""; setFilter("all"); categoryFilter = ""; applyListChange(); }
});


let expiryManual = false;
function syncExpiry() {
  if (expiryManual) return;
  const start = $("fStart").value;
  if (start) $("fExpiry").value = addMonths(start, parseInt($("fCycle").value, 10));
}
$("fStart").addEventListener("change", syncExpiry);
$("fCycle").addEventListener("change", syncExpiry);
$("fExpiry").addEventListener("change", () => { expiryManual = true; });

function formType() {
  return document.querySelector('input[name="fType"]:checked').value;
}
function syncTypeFields() {
  const buyout = formType() === "buyout";
  for (const id of ["cycleLabel", "expiryLabel", "reminderLabel", "autoRenewLabel"]) $(id).hidden = buyout;
  $("startLabel").textContent = buyout ? "购买日期 *" : "订阅开始日 *";
  $("cycleGroupTitle").textContent = buyout ? "购买信息" : "订阅周期";
  const editing = !!$("fId").value;
  $("editTitle").textContent = (editing ? "编辑" : "添加") + (buyout ? "买断" : "订阅");
}
let prevFormType = "subscription";
document.querySelectorAll('input[name="fType"]').forEach((r) => r.addEventListener("change", () => {
  // 买断切回订阅时补到期日并恢复默认提醒。
  if (formType() === "subscription" && prevFormType === "buyout") {
    if ($("fStart").value) $("fExpiry").value = addMonths($("fStart").value, parseInt($("fCycle").value, 10));
    expiryManual = false;
    if (!$("fReminder").value.trim()) { $("fReminder").value = "7,3,1,0"; syncReminderSelect(); }
  }
  prevFormType = formType();
  syncTypeFields();
}));

function syncPriceLimits() {
  const jpy = $("fCurrency").value === "JPY";
  $("fPrice").max = jpy ? "100000000" : "1000000";
  $("fPrice").step = jpy ? "1" : "0.01";
}
$("fCurrency").addEventListener("change", syncPriceLimits);

function syncCategoryCustom() {
  $("customCategoryLabel").hidden = $("fCategory").value !== "__custom__";
}
$("fCategory").addEventListener("change", () => {
  syncCategoryCustom();
  if ($("fCategory").value === "__custom__") $("fCategoryCustom").focus();
});

function categoryValue() {
  return $("fCategory").value === "__custom__"
    ? ($("fCategoryCustom").value.trim() || "其他")
    : $("fCategory").value;
}

// 提醒多选值同步到隐藏输入框（逗号分隔）。
const REMINDER_PRESETS = [30, 14, 7, 3, 1, 0];
const reminderDayLabel = (d) => d === 0 ? "当天" : `提前 ${d} 天`;
function syncReminderSelect() {
  const selected = new Set($("fReminder").value.split(",").map((v) => parseInt(v, 10)).filter((v) => Number.isInteger(v) && v >= 0));
  const options = [...new Set([...REMINDER_PRESETS, ...selected])].sort((a, b) => b - a);
  $("fReminderPanel").innerHTML = options.map((d) =>
    `<label class="reminder-option"><input type="checkbox" value="${d}"${selected.has(d) ? " checked" : ""}>${reminderDayLabel(d)}</label>`).join("");
  const chosen = options.filter((d) => selected.has(d));
  const days = chosen.filter((d) => d > 0);
  $("fReminderBtn").textContent = !chosen.length ? "不提醒"
    : days.length && chosen.includes(0) ? `提前 ${days.join("、")} 天和当天`
    : days.length ? `提前 ${days.join("、")} 天` : "当天";
  $("fReminderBtn").classList.toggle("muted-text", !chosen.length);
}
$("fReminderBtn").addEventListener("click", () => {
  const panel = $("fReminderPanel");
  panel.hidden = !panel.hidden;
  $("fReminderBtn").setAttribute("aria-expanded", String(!panel.hidden));
});
$("fReminderPanel").addEventListener("change", () => {
  const values = [...$("fReminderPanel").querySelectorAll("input:checked")].map((el) => el.value);
  $("fReminder").value = values.join(",");
  syncReminderSelect();
});
function closeReminderPanel(focusButton = false) {
  $("fReminderPanel").hidden = true;
  $("fReminderBtn").setAttribute("aria-expanded", "false");
  if (focusButton) $("fReminderBtn").focus();
}
document.addEventListener("click", (e) => {
  if (!e.target.closest(".reminder-select") && !$("fReminderPanel").hidden) closeReminderPanel();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("fReminderPanel").hidden) {
    e.preventDefault();
    closeReminderPanel(true);
  }
});

let editReturnFocus = "";
function openEdit(sub = null) {
  editReturnFocus = captureFocus();
  document.querySelector(`input[name="fType"][value="${sub && isBuyout(sub) ? "buyout" : "subscription"}"]`).checked = true;
  $("editError").hidden = true;
  for (const [input, error] of [["fName", "nameError"], ["fPrice", "priceError"],
    ["fReminder", "reminderError"], ["fExpiry", "expiryError"], ["fStart", "startError"]]) {
    fieldError(input, error, "");
  }
  // 自动到期日随开始日和时长联动，手改值不覆盖。
  expiryManual = isExpiryManual(sub);
  fieldError("fIconDomain", "iconDomainError", "");
  $("fId").value = sub ? sub.id : "";
  $("fName").value = sub ? sub.name : "";
  const catSel = categorySelection(sub ? sub.category : "", CATEGORIES);
  $("fCategory").value = catSel.select;
  $("fCategoryCustom").value = catSel.custom;
  syncCategoryCustom();
  $("fPrice").value = sub ? sub.price : "";
  $("fCurrency").value = sub ? normalizeCurrency(sub.currency) : "CNY";
  $("fStart").value = sub ? sub.start_date : today;
  document.querySelectorAll('#fCycle option[data-temp]').forEach((o) => o.remove());
  const cycleValue = sub ? String(sub.cycle_months) : "1";
  if (![...$("fCycle").options].some((o) => o.value === cycleValue)) {
    const opt = document.createElement("option");
    opt.value = cycleValue;
    opt.textContent = `${cycleValue} 个月`;
    opt.dataset.temp = "1";
    $("fCycle").appendChild(opt);
  }
  $("fCycle").value = cycleValue;
  $("fExpiry").value = sub && !isBuyout(sub) ? sub.expiry_date : sub ? "" : addMonths(today, 1);
  $("fReminder").value = sub ? sub.reminder_days : "7,3,1,0";
  $("fReminderPanel").hidden = true;
  syncReminderSelect();
  $("fPayment").value = sub ? sub.payment_method : "";
  $("fAutoRenew").checked = sub ? !!sub.auto_renew : false;
  $("fIconDomain").value = sub ? (sub.icon_domain || "") : "";
  $("fNotes").value = sub ? sub.notes : "";
  prevFormType = formType();
  syncPriceLimits();
  syncTypeFields();
  // 保存时只提交改动字段，避免覆盖其他设备的新改动。
  editOriginal = sub ? {
    name: sub.name, category: sub.category || "", type: sub.type,
    price: sub.price, start_date: sub.start_date, cycle_months: sub.cycle_months,
    expiry_date: isBuyout(sub) ? "" : sub.expiry_date,
    reminder_days: sub.reminder_days || "", payment_method: sub.payment_method || "",
    auto_renew: !!sub.auto_renew, icon_domain: sub.icon_domain || "",
    notes: sub.notes || "", status: sub.status, currency: normalizeCurrency(sub.currency),
    updated_at: sub.updated_at,
  } : null;
  $("editDialog").showModal();
  editSnapshot = editFormSnapshot();
  if (matchMedia("(pointer: fine)").matches) $("fName").focus();
}


let confirmResolve = null;
function askConfirm(message, okText = "确定", danger = false) {
  $("confirmText").textContent = message;
  const ok = $("confirmOk");
  ok.textContent = okText;
  ok.className = danger ? "btn urgent" : "btn primary";
  $("confirmDialog").showModal();
  $("confirmCancel").focus();
  return new Promise((resolve) => { confirmResolve = resolve; });
}
function settleConfirm(value) {
  if ($("confirmDialog").open) $("confirmDialog").close();
  if (confirmResolve) { confirmResolve(value); confirmResolve = null; }
}
$("confirmOk").addEventListener("click", () => settleConfirm(true));
$("confirmCancel").addEventListener("click", () => settleConfirm(false));
$("confirmDialog").addEventListener("cancel", (e) => { e.preventDefault(); settleConfirm(false); });

let editSnapshot = "";
let editOriginal = null;
function editFormSnapshot() {
  return ["fName","fCategory","fCategoryCustom","fCurrency","fPrice","fStart","fCycle","fExpiry","fReminder","fPayment","fIconDomain","fNotes"]
    .map((id) => $(id).value).join("\u0001") + "|" + $("fAutoRenew").checked + "|" + formType();
}
async function closeEdit() {
  if (editFormSnapshot() !== editSnapshot
      && !(await askConfirm("有修改没保存，放弃吗？", "放弃修改", true))) return;
  $("editDialog").close();
}
$("editDialog").addEventListener("cancel", async (e) => {
  if (editFormSnapshot() === editSnapshot) return;
  e.preventDefault();
  if (await askConfirm("有修改没保存，放弃吗？", "放弃修改", true)) $("editDialog").close();
});

$("authShow").addEventListener("click", () => {
  const input = $("authPassword");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("authShow").textContent = show ? "隐藏" : "显示";
});
for (const id of ["addBtn", "homeAddBtn"]) $(id).addEventListener("click", () => openEdit());
$("editCancel").addEventListener("click", closeEdit);

function fieldError(inputId, errorId, msg) {
  const input = $(inputId), err = $(errorId);
  if (msg) {
    err.textContent = msg; err.hidden = false;
    input.setAttribute("aria-invalid", "true");
    // 隐藏输入框（如提醒天数）聚焦不到，改聚焦它的选择按钮。
    const target = input.type === "hidden" ? ($(inputId + "Btn") || input) : input;
    target.focus();
    return false;
  }
  err.hidden = true;
  input.removeAttribute("aria-invalid");
  return true;
}

let editInFlight = false;
$("editForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (editInFlight) return; // 保存中按回车不能重复提交建两条
  if (!fieldError("fStart", "startError", $("fStart").value ? "" : "开始日不能为空。")) return;
  if (!fieldError("fName", "nameError", $("fName").value.trim() ? "" : "软件名字不能为空。")) return;
  const priceValue = $("fPrice").value.trim();
  const priceNum = priceValue ? Number(priceValue) : 0;
  const priceMax = $("fCurrency").value === "JPY" ? 100000000 : 1000000;
  if (!fieldError("fPrice", "priceError",
      !Number.isFinite(priceNum) ? "价格填错了，填数字。"
        : priceNum < 0 ? "价格不能是负数。"
        : priceNum > priceMax ? "价格太大了。" : "")) return;
  const buyout = formType() === "buyout";
  const reminderValue = $("fReminder").value.trim();
  if (!fieldError("fReminder", "reminderError",
      !buyout && reminderValue && reminderValue.split(/[,，\s]+/).filter(Boolean)
        .some((t) => !/^\d+$/.test(t) || +t > 365)
        ? "提醒天数不对。" : "")) return;
  if (!fieldError("fExpiry", "expiryError",
      buyout ? ""
        : !$("fStart").value || !$("fExpiry").value
          ? "开始日和到期日都要填。"
          : $("fExpiry").value < $("fStart").value
            ? "到期日不能比开始日早。" : "")) return;
  const id = $("fId").value;
  const existing = subscriptions.find((s) => String(s.id) === id);
  const payload = {
    name: $("fName").value.trim(),
    category: categoryValue(),
    type: formType(),
    price: Number($("fPrice").value) || 0,
    start_date: $("fStart").value,
    cycle_months: parseInt($("fCycle").value, 10),
    expiry_date: $("fExpiry").value,
    reminder_days: $("fReminder").value,
    payment_method: $("fPayment").value,
    auto_renew: $("fAutoRenew").checked,
    icon_domain: $("fIconDomain").value,
    notes: $("fNotes").value,
    status: existing ? existing.status : "active",
    currency: $("fCurrency").value,
  };
  const toSend = id && editOriginal ? changedFields(editOriginal, payload) : payload;
  if (id && !Object.keys(toSend).length) {
    editSnapshot = editFormSnapshot();
    $("editDialog").close();
    toast("没有改动");
    return;
  }
  if (id && editOriginal) toSend.expected_updated_at = editOriginal.updated_at;
  editInFlight = true;
  setBusy($("editSave"), true, "保存中…");
  try {
    const data = await api(id ? `/api/subscriptions/${id}` : "/api/subscriptions", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(toSend),
    });
    editSnapshot = editFormSnapshot();
    $("editDialog").close();
    toast(id ? "已保存" : "已添加");
    upsertLocal(data.subscription);
    restoreFocus(editReturnFocus);
  } catch (err) {
    if (err.message.includes("刚在别处被改过")) {
      $("editDialog").close();
      toast(err.message);
      await loadSubscriptions();
    } else if (err.message.includes("官网域名")) {
      fieldError("fIconDomain", "iconDomainError", err.message);
    } else if (err.message.includes("价格")) {
      fieldError("fPrice", "priceError", err.message);
    } else if (err.message.includes("提前提醒")) {
      fieldError("fReminder", "reminderError", err.message);
    } else {
      $("editError").textContent = err.message;
      $("editError").hidden = false;
    }
  } finally {
    editInFlight = false;
    setBusy($("editSave"), false);
  }
});

function restoreActionFocus(id, action) {
  document.querySelector(`#list button[data-id="${Number(id)}"][data-action="${action}"]`)?.focus();
}

// 续费：列表卡片和首页近期到期共用，不依赖列表当前筛选结果。
async function renewSub(sub) {
  const next = renewExpiry(sub, today);
  if (!(await askConfirm(`续费「${sub.name}」？${sub.price ? `价格 ${priceText(sub.price, sub.currency)}/${periodLabel(sub)}，` : ""}到期日将延到 ${shortDate(next)}。`, "续费"))) return false;
  const data = await api(`/api/subscriptions/${sub.id}/renew`, {
    method: "POST",
    body: JSON.stringify({ expected_updated_at: sub.updated_at }),
  });
  const renewed = data.subscription;
  toast(`${sub.name} 已续费，到期日延到 ${shortDate(renewed.expiry_date)}`, async () => {
    try {
      const back = await api(`/api/subscriptions/${sub.id}`, { method: "PUT", body: JSON.stringify({
        start_date: sub.start_date, expiry_date: sub.expiry_date, anchor_day: sub.anchor_day, expected_updated_at: renewed.updated_at }) });
      upsertLocal(back.subscription); toast("已撤销续费");
    } catch (err) { toast(err.message); }
  });
  upsertLocal(renewed);
  return true;
}

$("list").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn || btn.disabled) return;
  const sub = subscriptions.find((s) => String(s.id) === btn.dataset.id);
  if (!sub) return;
  btn.disabled = true;
  try {
    if (btn.dataset.action === "edit") {
      openEdit(sub);
    } else if (btn.dataset.action === "renew") {
      if (await renewSub(sub)) restoreActionFocus(sub.id, "renew");
    } else if (btn.dataset.action === "cancel" || btn.dataset.action === "resume") {
      const data = await api(`/api/subscriptions/${sub.id}`, {
        method: "PUT",
        body: JSON.stringify({
          status: btn.dataset.action === "cancel" ? "cancelled" : "active",
          expected_updated_at: sub.updated_at,
        }),
      });
      toast(btn.dataset.action === "cancel" ? "已停订，本工具不再提醒（平台自动续费不受影响）" : "已恢复订阅");
      upsertLocal(data.subscription);
      restoreActionFocus(sub.id, btn.dataset.action === "cancel" ? "resume" : "renew");
    } else if (btn.dataset.action === "delete") {
      if (!(await askConfirm(`确定删除「${sub.name}」吗？删错了可以在提示里撤销。`, "删除", true))) return;
      await api(`/api/subscriptions/${sub.id}`, {
        method: "DELETE",
        body: JSON.stringify({ expected_updated_at: sub.updated_at }),
      });
      toast(`已删除「${sub.name}」`, async () => {
        try {
          const back = await api(`/api/subscriptions/${sub.id}/restore`, { method: "POST", body: "{}" });
          upsertLocal(back.subscription); toast("已恢复");
        } catch (err) { toast(err.message); }
      });
      loadSeq += 1;
      subscriptions = subscriptions.filter((s) => s.id !== sub.id);
      render();
      $("addBtn").focus();
    }
  } catch (err) {
    toast(err.message);
    if (err.message.includes("刚在别处被改过")) await loadSubscriptions();
  } finally {
    btn.disabled = false;
  }
});


const CHANNEL_HINTS = {
  none: "不推送，只在页面里看到期。",
  serverchan: "在 Server酱 官网复制 SendKey 填进来，提醒推到微信。",
  pushplus: "在 pushplus.plus 复制 Token 填进来，提醒推到微信。",
  wecom: "企业微信群里添加群机器人，把它的 Webhook 地址填进来。",
  telegram: "用 BotFather 建机器人拿到 Bot Token，再填接收消息的 Chat ID。",
  bark: "打开 Bark app 复制 Key 填进来；服务器留空用官方的。",
  webhook: "到期时向这个地址 POST 一条 JSON，里面有 title 和 body。",
};
function syncChannelFields() {
  const channel = $("sChannel").value;
  document.querySelectorAll("[data-channel-field]").forEach((el) => {
    el.hidden = !el.dataset.channelField.split(" ").includes(channel);
  });
  $("channelHint").textContent = CHANNEL_HINTS[channel] || "";
}
$("sChannel").addEventListener("change", syncChannelFields);

function settingsNotice(msg, isError = false) {
  const el = $("settingsNotice");
  el.textContent = msg;
  el.className = isError ? "error" : "notice";
  el.hidden = false;
  el.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

async function saveSettings() {
  const botValue = $("sBotToken").value;
  if (savedBotToken && botValue.includes("*") && botValue !== maskBotToken(savedBotToken)) {
    throw new Error("Bot Token 是打码显示，被改动了。填完整的新 Token，或恢复打码值再保存。");
  }
  const notifyTime = $("sNotifyTime").value;
  if (notifyTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(notifyTime)) {
    throw new Error("推送时间格式不对，如 09:00");
  }
  if (notifyTime && Number(notifyTime.slice(3)) % 5 !== 0) {
    throw new Error("推送时间请填整 5 分钟，如 09:00、20:30");
  }
  await api("/api/settings", {
    method: "POST",
    body: JSON.stringify({
      channel: $("sChannel").value,
      notify_time: $("sNotifyTime").value,
      sendkey: $("sSendkey").value,
      token: $("sToken").value,
      wecom_webhook: $("sWecomWebhook").value,
      webhook: $("sWebhook").value,
      bot_token: $("sBotToken").value === savedBotToken || $("sBotToken").value === maskBotToken(savedBotToken) ? "" : $("sBotToken").value,
      chat_id: $("sChatId").value,
      bark_key: $("sBarkKey").value,
      bark_server: $("sBarkServer").value,
    }),
  });
  const data = await api("/api/settings");
  refreshSecretHints(data.notify);
  settingsSnapshot = settingsFormSnapshot();
}

const SECRET_FIELDS = { sSendkey: "sendkey", sToken: "token", sWecomWebhook: "wecom_webhook", sWebhook: "webhook", sBotToken: "bot_token", sChatId: "chat_id", sBarkKey: "bark_key", sBarkServer: "bark_server" };
const SECRET_PLACEHOLDERS = {
  sSendkey: "SCT 开头的一串…", sToken: "在 pushplus.plus 复制…",
  sWecomWebhook: "https://qyapi.weixin.qq.com/…", sWebhook: "https://…",
  sBarkKey: "Bark app 里复制的 Key…", sBarkServer: "留空用官方 api.day.app…",
};

let savedBotToken = "";
function maskBotToken(token) {
  return token ? token.slice(0, 8) + "*".repeat(Math.max(6, token.length - 8)) : "";
}
function refreshSecretHints(notify) {
  for (const [id, key] of Object.entries(SECRET_FIELDS)) {
    $(id).placeholder = notify[`has_${key}`] ? "已保存，留空不修改…" : (SECRET_PLACEHOLDERS[id] || "");
  }
  // Bot Token 默认打码；Chat ID 直接显示。
  savedBotToken = notify.bot_token || "";
  const bot = $("sBotToken");
  bot.type = "text";
  bot.value = maskBotToken(savedBotToken);
  bot.placeholder = savedBotToken ? "" : "123456:ABC-DEF…";
  $("sChatId").value = notify.chat_id || "";
  const toggle = document.querySelector('[data-toggle="sBotToken"]');
  toggle.textContent = "显示";
  toggle.dataset.shown = "false";
}

async function openSettings() {
  if (settingsBusy) return;
  let data;
  try {
    data = await api("/api/settings");
  } catch (err) {
    if (!err.stale) toast("设置没打开：" + err.message);
    return;
  }
  $("sChannel").value = data.notify.channel || "none";
  $("sNotifyTime").value = data.notify.notify_time || "09:00";
  for (const id of [...Object.keys(SECRET_FIELDS), "sCurrentPassword", "sNewPassword", "sNewPasswordConfirm"]) {
    $(id).value = "";
    if (id !== "sChatId") $(id).type = "password";
  }
  document.querySelectorAll("[data-toggle]").forEach((btn) => {
    btn.textContent = "显示";
    btn.setAttribute("aria-pressed", "false");
  });
  refreshSecretHints(data.notify);
  $("settingsNotice").hidden = true;
  syncChannelFields();
  markActive();
  $("appSection").hidden = true;
  $("settingsDialog").hidden = false;
  syncPressed(document.querySelectorAll("[data-page]"), (b) => b.dataset.page === "settings");
  if (location.hash !== "#settings") history.pushState(null, "", "#settings");
  window.scrollTo(0, 0);
  settingsSnapshot = settingsFormSnapshot();
}

let settingsSnapshot = "";
function settingsFormSnapshot() {
  return ["sChannel", "sNotifyTime", ...Object.keys(SECRET_FIELDS),
    "sCurrentPassword", "sNewPassword", "sNewPasswordConfirm"].map((id) => $(id).value).join("\u0001");
}
function hideSettingsView() {
  if (!$("authCard").hidden) return; // 已登出，不把应用界面显示回来
  $("settingsDialog").hidden = true;
  $("appSection").hidden = false;
  showPage(currentPage);
}
window.addEventListener("popstate", async () => {
  if (!$("settingsDialog").hidden && location.hash !== "#settings") {
    if (settingsFormSnapshot() !== settingsSnapshot
        && !(await askConfirm("设置有修改没保存，放弃吗？", "放弃修改", true))) {
      history.pushState(null, "", "#settings");
      return;
    }
    $("settingsDialog").hidden = true;
    $("appSection").hidden = false;
    showPage(location.hash === "#subs" ? "subs" : location.hash === "#calendar" ? "calendar" : "home", false);
    return;
  }
  if ($("settingsDialog").hidden && !$("appSection").hidden) {
    showPage(location.hash === "#subs" ? "subs" : location.hash === "#calendar" ? "calendar" : "home", false);
  }
});

document.querySelectorAll("[data-toggle]").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    const input = $(btn.dataset.toggle);
    if (btn.dataset.toggle === "sBotToken" && savedBotToken) {
      const show = btn.dataset.shown !== "true";
      input.type = "text";
      input.value = show ? savedBotToken : maskBotToken(savedBotToken);
      btn.dataset.shown = String(show);
      btn.textContent = show ? "隐藏" : "显示";
      btn.setAttribute("aria-pressed", String(show));
      return;
    }
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? "隐藏" : "显示";
    btn.setAttribute("aria-pressed", String(show));
  });
});


// 设置区单一 busy 锁：保存/测试/检查/改密码/导入导出共用，整组按钮一起禁用防并发竞态。
let settingsBusy = false;
const SETTINGS_BUTTONS = ["settingsSave", "testNotifyBtn", "runRemindersBtn", "changePasswordBtn", "exportBtn"];
function setSettingsBusy(busy, btnId, busyText) {
  settingsBusy = busy;
  for (const id of SETTINGS_BUTTONS) $(id).disabled = busy;
  $("importFile").disabled = busy;
  if (btnId) setBusy($(btnId), busy, busyText);
  if (busy && btnId) $(btnId).disabled = true;
}
$("settingsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (settingsBusy) return;
  setSettingsBusy(true, "settingsSave", "保存中…");
  try {
    await saveSettings();
    toast("设置已保存");
    hideSettingsView();
  } catch (err) {
    if (!err.stale) settingsNotice(err.message, true);
  } finally {
    setSettingsBusy(false, "settingsSave");
  }
});

async function runSettingsAction(btnId, busyText, path, message) {
  if (settingsBusy) return;
  setSettingsBusy(true, btnId, busyText);
  try {
    await saveSettings();
    const data = await api(path, { method: "POST", body: "{}", timeout: 60000 });
    settingsNotice(message(data));
  } catch (err) {
    if (!err.stale) settingsNotice(err.message, true);
  } finally {
    setSettingsBusy(false, btnId);
  }
}
$("testNotifyBtn").addEventListener("click", () =>
  runSettingsAction("testNotifyBtn", "发送中…", "/api/settings/test-notify",
    (data) => data.message + "，看看手机收到没有。"));
$("runRemindersBtn").addEventListener("click", () =>
  runSettingsAction("runRemindersBtn", "检查中…", "/api/reminders/run", (data) => data.message));

for (const id of ["sCurrentPassword", "sNewPassword", "sNewPasswordConfirm"]) {
  $(id).addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("changePasswordBtn").click(); }
  });
}
for (const id of ["sNewPassword", "sNewPasswordConfirm"]) {
  $(id).addEventListener("input", () => fieldError("sNewPasswordConfirm", "confirmPasswordError", ""));
}
$("changePasswordBtn").addEventListener("click", async () => {
  if (settingsBusy) return;
  if (!$("sCurrentPassword").value) {
    toast("请输入当前密码");
    $("sCurrentPassword").focus();
    return;
  }
  if ($("sNewPassword").value.length < 8) {
    toast("新密码至少 8 位");
    $("sNewPassword").focus();
    return;
  }
  if ($("sNewPassword").value !== $("sNewPasswordConfirm").value) {
    fieldError("sNewPasswordConfirm", "confirmPasswordError", "两次新密码不一样。");
    return;
  }
  fieldError("sNewPasswordConfirm", "confirmPasswordError", "");
  setSettingsBusy(true, "changePasswordBtn", "修改中…");
  try {
    await api("/api/password", {
      method: "POST",
      body: JSON.stringify({
        current_password: $("sCurrentPassword").value,
        new_password: $("sNewPassword").value,
      }),
    });
    for (const id of ["sCurrentPassword", "sNewPassword", "sNewPasswordConfirm"]) $(id).value = "";
    toast("密码已修改，其他设备需要重新登录");
  } catch (err) {
    if (!err.stale) toast(err.message);
  } finally {
    setSettingsBusy(false, "changePasswordBtn");
  }
});

$("exportBtn").addEventListener("click", async () => {
  if (settingsBusy) return;
  setSettingsBusy(true);
  let data;
  try {
    data = await api("/api/export", { timeout: 60000 });
  } catch (err) {
    if (!err.stale) settingsNotice("导出失败：" + err.message, true);
    return;
  } finally {
    setSettingsBusy(false);
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `subscriptions-backup-${today}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  settingsNotice("备份已导出。");
});

$("importFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file || settingsBusy) { e.target.value = ""; return; }
  if (file.size > 2 * 1024 * 1024) {
    settingsNotice("导入失败：文件超过 2MB，不像导出的备份。", true);
    e.target.value = "";
    return;
  }
  try {
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { throw new Error("这不是备份文件，选之前导出的 JSON。"); }
    const rows = Array.isArray(data) ? data : data?.subscriptions;
    if (!Array.isArray(rows)) throw new Error("这不是备份文件，选之前导出的 JSON。");
    if (!(await askConfirm(`备份里有 ${rows.length} 条，导入吗？和现有重复的会自动跳过。`, "导入"))) { e.target.value = ""; return; }
    setSettingsBusy(true);
    const result = await api("/api/import", { method: "POST", body: JSON.stringify({ subscriptions: rows }), timeout: 120000 });
    const extra = [
      result.duplicates ? `跳过重复 ${result.duplicates} 条` : "",
      result.skipped ? `跳过无效 ${result.skipped} 条` : "",
      result.over_limit ? `超过 1000 条上限、没导入 ${result.over_limit} 条` : "",
    ].filter(Boolean).join("，");
    await loadSubscriptions();
    settingsSnapshot = settingsFormSnapshot();
    hideSettingsView();
    toast(`导入完成，新增 ${result.imported} 条${extra ? "（" + extra + "）" : ""}`);
  } catch (err) {
    if (!err.stale) settingsNotice("导入失败：" + err.message, true);
  } finally {
    setSettingsBusy(false);
  }
  e.target.value = "";
});

init().catch((err) => {
  showAuth();
  $("authError").textContent = "连不上服务器，刷新页面再试。（" + err.message + "）";
  $("authError").hidden = false;
});

// 外观分主题、布局、色彩模式三项，存本机；首屏由内联脚本预设防闪烁。
const THEMES = [
  ["fresh", "翡翠绿", "#f2f2f7", "#0d7a4c", "#000000", "#ffffff"],
  ["warm", "蜜橘橙", "#f7f1e8", "#c74524", "#171008", "#241a10"],
  ["ocean", "海盐蓝", "#eef3f7", "#14608f", "#08141d", "#12222f"],
];
const LAYOUTS = [["comfortable", "舒适卡片"], ["compact", "紧凑列表"]];
const MODES = [["light", "浅色"], ["dark", "深色"], ["system", "跟随系统"]];
const rootEl = document.documentElement;
const systemDark = matchMedia("(prefers-color-scheme: dark)");
function resolveMode() {
  rootEl.dataset.mode = rootEl.dataset.colorMode === "system"
    ? (systemDark.matches ? "dark" : "light") : rootEl.dataset.colorMode;
}
function markActive() {
  syncPressed(document.querySelectorAll(".theme-option"), (el) => el.dataset.theme === rootEl.dataset.theme);
  syncPressed(document.querySelectorAll("#layoutSeg button"), (el) => el.dataset.value === rootEl.dataset.layout);
  syncPressed(document.querySelectorAll("#modeSeg button"), (el) => el.dataset.value === rootEl.dataset.colorMode);
  syncThemeColor();
}
function syncThemeColor() {
  const bg = getComputedStyle(rootEl).getPropertyValue("--bg").trim();
  if (!bg) return;
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = bg; });
}
function saveAppearance(key, value) { try { localStorage.setItem(key, value); } catch {} }
function renderThemeGrid() {
  const dark = rootEl.dataset.mode === "dark";
  $("themeGrid").innerHTML = THEMES.map(([key, label, bg, fg, dbg, dcard]) =>
    `<button type="button" class="theme-option" data-theme="${key}">
       <span class="theme-swatch" style="background:${dark ? dbg : bg}">
         <i style="width:55%;background:${fg}"></i>
         <i style="width:85%;background:${dark ? dcard : "#ffffff"};border:1px solid rgba(128,128,128,.35)"></i>
         <i style="width:70%;background:${dark ? dcard : "#ffffff"};border:1px solid rgba(128,128,128,.35)"></i>
       </span>${label}
     </button>`).join("");
  markActive();
}
renderThemeGrid();
$("layoutSeg").innerHTML = LAYOUTS.map(([v, label]) =>
  `<button type="button" data-value="${v}">${label}</button>`).join("");
$("modeSeg").innerHTML = MODES.map(([v, label]) =>
  `<button type="button" data-value="${v}">${label}</button>`).join("");
$("themeGrid").addEventListener("click", (e) => {
  const btn = e.target.closest(".theme-option");
  if (!btn) return;
  rootEl.dataset.theme = btn.dataset.theme;
  saveAppearance("sm-theme", btn.dataset.theme);
  markActive(); btn.blur();
});
$("layoutSeg").addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  rootEl.dataset.layout = btn.dataset.value;
  saveAppearance("sm-layout", btn.dataset.value);
  markActive(); btn.blur();
});
$("modeSeg").addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  rootEl.dataset.colorMode = btn.dataset.value;
  saveAppearance("sm-color-mode", btn.dataset.value);
  resolveMode(); renderThemeGrid(); btn.blur();
});
systemDark.addEventListener?.("change", () => { if (rootEl.dataset.colorMode === "system") { resolveMode(); renderThemeGrid(); } });
resolveMode();
markActive();
$("themeBtn").addEventListener("click", () => { markActive(); $("themeDialog").showModal(); });
$("themeClose").addEventListener("click", () => $("themeDialog").close());



// 币种下拉、近期到期续费、分类跳转。
(() => {
  const btn = $("currencyMenuBtn");
  const menu = $("currencyMenu");
  if (btn && menu) {
    const closeMenu = (refocus = false) => {
      menu.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      if (refocus) btn.focus();
    };
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = menu.hidden;
      menu.hidden = !willOpen;
      btn.setAttribute("aria-expanded", String(willOpen));
      if (willOpen) {
        (menu.querySelector('[aria-checked="true"]') || menu.querySelector("[data-currency]"))?.focus();
      }
    });
    menu.addEventListener("click", (e) => {
      const opt = e.target.closest("[data-currency]");
      if (!opt) return;
      selectedCurrency = opt.dataset.currency;
      closeMenu();
      renderStats();
      btn.focus(); // 菜单项已重绘，焦点回触发钮不丢
    });
    // 菜单键盘模式：上下/Home/End 移动，Escape 关闭回焦，Tab 关闭放行。
    menu.addEventListener("keydown", (e) => {
      const options = [...menu.querySelectorAll("[data-currency]")];
      const index = options.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const next = e.key === "ArrowDown"
          ? options[(index + 1) % options.length]
          : options[(index - 1 + options.length) % options.length];
        next?.focus();
      } else if (e.key === "Home") { e.preventDefault(); options[0]?.focus(); }
      else if (e.key === "End") { e.preventDefault(); options[options.length - 1]?.focus(); }
      else if (e.key === "Tab") closeMenu();
    });
    document.addEventListener("click", (e) => {
      if (!menu.hidden && !e.target.closest("#currencyPicker")) closeMenu();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !menu.hidden) closeMenu(true);
    });
  }
  const upAll = $("upcomingAllBtn");
  if (upAll) upAll.addEventListener("click", () => showPage("subs"));
  const upList = $("upcomingList");
  if (upList) {
    upList.addEventListener("click", async (e) => {
      const actionBtn = e.target.closest("[data-action='renew']");
      if (!actionBtn || actionBtn.disabled) return;
      const sub = subscriptions.find((s) => String(s.id) === actionBtn.dataset.id);
      if (!sub) return;
      actionBtn.disabled = true;
      try {
        if (await renewSub(sub)) {
          document.querySelector(`#upcomingList [data-action="renew"][data-id="${Number(sub.id)}"]`)?.focus();
        }
      } catch (err) {
        toast(err.message);
        if (err.message.includes("刚在别处被改过")) await loadSubscriptions();
      } finally {
        actionBtn.disabled = false;
      }
    });
  }
  const catWrap = $("categoryBars");
  if (catWrap) {
    catWrap.addEventListener("click", (e) => {
      if (e.target.closest("[data-cat-expand]")) {
        catExpanded = !catExpanded;
        renderStats();
        return;
      }
      const row = e.target.closest("[data-cat-jump]");
      if (!row) return;
      $("searchInput").value = "";
      categoryFilter = row.dataset.catJump;
      setFilter("all");
      showPage("subs");
      applyListChange();
    });
  }
})();
