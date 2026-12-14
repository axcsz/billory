import {
  CURRENCY_ORDER, CURRENCY_NAMES, normalizeCurrency, priceText, addMonths,
  pickPrimaryCurrency, categorySelection, isExpiryManual, changedFields,
  periodLabel, renewExpiry,
} from "./logic.js";

const $ = (id) => document.getElementById(id);
let subscriptions = [];
let selectedCurrency = "";
let today = "";
let filter = "all";
let initialized = true;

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

function toast(msg, undo) {
  const el = $("toast");
  el.textContent = msg;
  if (undo) {
    const btn = document.createElement("button");
    btn.type = "button"; btn.textContent = "撤销";
    btn.addEventListener("click", async () => { if (btn.disabled) return; btn.disabled = true; el.hidden = true; await undo(); });
    el.appendChild(btn);
  }
  el.hidden = false;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => { el.hidden = true; }, undo ? 6000 : 2600);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    // 会话过期了就回到登录页，别停在旧数据上
    if (res.status === 401 && !["/api/login", "/api/setup", "/api/password"].includes(path)) {
      subscriptions = [];
      showAuth();
    }
    throw new Error(data.error || `请求失败（${res.status}）`);
  }
  return data;
}

function shortDate(dateStr) {
  const [y, m, d] = dateStr.split("-");
  return `${y}/${m}/${d}`;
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

// 常见 app 名字 -> 官网域名，用来自动取图标；识别不到可用彩色字头像，或在编辑里手填域名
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
  "keep": "gotokeep.com", "咕咚": "codoon.com", "悦跑圈": "joyrun.com",
  "墨迹天气": "moji.com", "彩云天气": "caiyunapp.com", "航旅纵横": "umetrip.com",
  "携程": "ctrip.com", "飞猪": "fliggy.com", "去哪儿": "qunar.com", "马蜂窝": "mafengwo.cn",
  "大众点评": "dianping.com", "闲鱼": "goofish.com", "转转": "zhuanzhuan.com",
  "同花顺": "10jqka.com.cn", "东方财富": "eastmoney.com", "雪球": "xueqiu.com",
  "虎牙": "huya.com", "斗鱼": "douyu.com", "快手": "kuaishou.com", "西瓜视频": "ixigua.com",
  "咪咕": "miguvideo.com", "央视频": "yangshipin.cn", "学习强国": "xuexi.cn",
};

function iconDomainFor(sub) {
  if (sub.icon_domain) return sub.icon_domain;
  const name = sub.name.toLowerCase().replace(/\s+/g, "");
  for (const [key, domain] of Object.entries(ICON_DOMAINS)) {
    if (name.includes(key)) return domain;
  }
  return "";
}

function avatar(sub) {
  let hash = 0;
  for (const ch of sub.name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const [bg, fg] = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  const initial = esc([...sub.name][0] || "?");
  const domain = iconDomainFor(sub);
  const img = `<img class="avatar-img" src="/api/icon?v=2&name=${encodeURIComponent(sub.name)}&domain=${encodeURIComponent(domain)}" alt="" width="46" height="46" loading="lazy" decoding="async">`;
  return `<div class="avatar" style="--avatar-bg:${bg};--avatar-fg:${fg}" aria-hidden="true"><span>${initial}</span>${img}</div>`;
}


// 分类列表只在 index.html 的下拉选项里维护一份，这里派生，避免两处改漏一处
const CATEGORIES = [...$("fCategory").options].map((o) => o.value).filter((v) => v && v !== "__custom__");
const isBuyout = (s) => s.type === "buyout";
// 图标加载完淡入、失败移除露出首字头像（load/error 不冒泡，用捕获阶段委托）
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
  const total = (Date.parse(sub.expiry_date) - Date.parse(sub.start_date)) / 86400000;
  if (!total || total <= 0) return today >= sub.expiry_date ? 100 : 0;
  const elapsed = (Date.parse(today) - Date.parse(sub.start_date)) / 86400000;
  return Math.min(100, Math.max(0, Math.round((elapsed / total) * 100)));
}

let chartSignature = "";
function render() { renderStats(); renderList(); }
function renderStats() {
  $("summaryCard").setAttribute("aria-busy", "false");
  const active = subscriptions.filter((s) => s.status === "active" && !isBuyout(s));
  $("statActive").textContent = active.length;
  const soonCount = active.filter((s) => s.days_left >= 0 && s.days_left <= 7).length;
  const expiredCount = active.filter((s) => s.days_left < 0).length;
  $("statSoon").textContent = soonCount;
  const next = active.filter((s) => s.days_left >= 0).sort((x, y) => x.days_left - y.days_left)[0];
  $("subtitle").textContent = "订阅助手";
  $("statExpired").textContent = expiredCount;
  const nextEl = $("statNext");
  nextEl.hidden = !next && !expiredCount;
  const calIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  nextEl.dataset.filter = expiredCount ? "expired" : "soon";
  nextEl.innerHTML = expiredCount
    ? `${calIcon}<span class="next-text">有 ${expiredCount} 条已过期</span><span class="badge danger">去续费</span>`
    : next ? `${calIcon}<span class="next-text">最近到期：${esc(next.name)} · ${esc(shortDate(next.expiry_date))}</span><span class="badge ${next.days_left <= 7 ? "warn" : "ok"}">${next.days_left === 0 ? "今天到期" : `剩 ${next.days_left} 天`}</span>` : "";
  $("statSoon").closest(".mini-stat").classList.toggle("zero", soonCount === 0);
  $("statExpired").closest(".mini-stat").classList.toggle("zero", expiredCount === 0);
  // 按币种分别算月费，绝不混加（不做汇率换算）；主数字优先人民币，没有人民币订阅时用条数最多的币种
  const byCurrency = new Map();
  for (const s of active) {
    const code = normalizeCurrency(s.currency);
    const entry = byCurrency.get(code) || { monthly: 0, count: 0 };
    entry.monthly += s.monthly_cost || 0;
    entry.count += 1;
    byCurrency.set(code, entry);
  }
  const primary = pickPrimaryCurrency(byCurrency);
  const primaryMonthly = byCurrency.get(primary)?.monthly || 0;
  const allCurrencies = CURRENCY_ORDER.filter((code) => byCurrency.get(code)?.monthly > 0);
  if (!allCurrencies.includes(selectedCurrency)) selectedCurrency = primary;
  const shownMonthly = byCurrency.get(selectedCurrency)?.monthly || 0;
  $("statLabel").textContent = `每月支出（${CURRENCY_NAMES[selectedCurrency] || selectedCurrency}）`;
  $("statMonthly").textContent = priceText(shownMonthly, selectedCurrency);
  const zeroEl = $("zeroNote");
  const hasAny = subscriptions.length > 0;
  zeroEl.hidden = !(hasAny && active.length === 0);
  if (!zeroEl.hidden) zeroEl.textContent = "现在没有计入每月支出的订阅（买断不计入，停订的不提醒）。点右上「+ 添加」加一条。";
  $("statYearly").textContent = `一年约 ${priceText(Math.round(shownMonthly * 12), selectedCurrency)}`;
  // 各币种汇总：有几个币种显示几行（只有一个时上面大数字已说明，不重复）；点一行切换查看
  const summaryEl = $("currencySummary");
  summaryEl.hidden = allCurrencies.length < 2;
  summaryEl.dataset.count = allCurrencies.length;
  if (!summaryEl.hidden) {
    summaryEl.innerHTML = allCurrencies.map((code) => {
      const monthly = byCurrency.get(code).monthly;
      return `<button type="button" class="currency-row${code === selectedCurrency ? " active" : ""}" data-currency="${code}" aria-pressed="${code === selectedCurrency}"><span class="currency-code">${code}</span><span class="currency-amounts"><strong>${esc(priceText(monthly, code))}/月</strong><span class="muted">${esc(priceText(Math.round(monthly * 12), code))}/年</span></span></button>`;
    }).join("");
  }

  const catMap = new Map();
  for (const s of active) {
    if (normalizeCurrency(s.currency) !== selectedCurrency || !s.monthly_cost) continue;
    const key = s.category || "未分类";
    catMap.set(key, (catMap.get(key) || 0) + s.monthly_cost);
  }
  const allCats = [...catMap.entries()].sort((x, y) => y[1] - x[1]);
  const cats = allCats.slice(0, 8);
  const showCharts = active.some((s) => normalizeCurrency(s.currency) === selectedCurrency && s.monthly_cost);
  // 趋势图和分类图都跟随费用卡所选币种
  const showTrend = active.some((s) => normalizeCurrency(s.currency) === selectedCurrency && s.monthly_cost);
  $("categoryWrap").hidden = !showCharts && !showTrend;
  $("categoryCard").hidden = cats.length < 1;
  $("trendCard").hidden = !showTrend;
  $("categoryWrap").classList.toggle("single", cats.length < 1 || !showTrend);
  const currencyLabel = (code) => CURRENCY_NAMES[code] || code;
  const selectedLabel = currencyLabel(selectedCurrency);
  $("trendSub").textContent = `近 6 个月每月支出（${currencyLabel(selectedCurrency)}）`;
  $("categorySub").textContent = allCats.length > 8
    ? `各分类每月支出（${selectedLabel}，前 8 个）`
    : `各分类每月支出（${selectedLabel}）`;
  // 图表数据没变就不重建 SVG（搜索打字时不闪、不费电）
  const signature = JSON.stringify([primary, primaryMonthly, selectedCurrency, shownMonthly, cats,
    active.map((s) => [s.id, s.start_date, s.created_at, s.monthly_cost, s.currency])]);
  if ((showCharts || showTrend) && signature !== chartSignature) {
    chartSignature = signature;
    // 趋势折线 + 分类柱状图: 纯 SVG 无依赖, 只算所选币种不混币种; 趋势按订阅开始日推算
    const CAT_COLORS = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `var(--chart-${i})`);
    const W = 520, H = 176, padL = 46, padT = 10, plotH = 128, plotW = W - padL - 16;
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
        // 按录入时间判断存续：续费会更新 start_date，按它算历史月份会掉到 0
        const since = sub.created_at ? new Date(sub.created_at) : null;
        const sinceStr = since
          ? `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}-${String(since.getDate()).padStart(2, "0")}`
          : sub.start_date;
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
    const bMax = Math.max(...cats.map(([, val]) => val), 1) * 1.15;
    const slot = plotW / cats.length, barW = Math.min(52, slot * 0.62);
    const bars = cats.map(([name, val], i) => {
      const bh = Math.max(3, (val / bMax) * plotH);
      const x = padL + slot * i + (slot - barW) / 2, y = padT + plotH - bh;
      const shortName = [...name].length > 5 ? [...name].slice(0, 5).join("") + "…" : name;
      return `<g class="bar-group"><rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="7" fill="${CAT_COLORS[i]}"><title>${esc(name)} ${esc(priceText(val, selectedCurrency))}/月 · 一年约 ${esc(priceText(Math.round(val * 12), selectedCurrency))} · 占 ${Math.round((val / total) * 100)}%</title></rect><text x="${x + barW / 2}" y="${y - 6}" text-anchor="middle" class="chart-value">${esc(priceText(val, selectedCurrency))}</text><text x="${x + barW / 2}" y="${H - 8}" text-anchor="middle" class="chart-axis">${esc(shortName)}</text></g>`;
    }).join("");
    $("categoryBars").innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="各分类月均支出，最高是${esc(cats[0][0])} ${esc(priceText(cats[0][1], selectedCurrency))}">${grid(bMax)}${bars}</svg>`;
  }

}
function renderList() {
  const keyword = $("searchInput").value.trim().toLowerCase();
  // 排序：订阅中（快到期在前）-> 买断（最近买的在前）-> 已停订
  const group = (s) => s.status === "cancelled" ? 2 : isBuyout(s) ? 1 : 0;
  $("sortNote").textContent = subscriptions.some(isBuyout)
    ? "按到期日排，快到期的在前，买断在后"
    : "按到期日排，快到期的在前";
  let list = [...subscriptions]
    .sort((a, b) => group(a) - group(b)
      || (group(a) === 1 ? b.start_date.localeCompare(a.start_date) : (a.days_left ?? 0) - (b.days_left ?? 0)))
    .filter((s) => {
    if (keyword && ![s.name, s.category, s.notes, s.payment_method]
      .some((v) => (v || "").toLowerCase().includes(keyword))) return false;
    if (filter === "soon") return !isBuyout(s) && s.status === "active" && s.days_left >= 0 && s.days_left <= 30;
    if (filter === "expired") return !isBuyout(s) && s.status === "active" && s.days_left < 0;
    if (filter === "cancelled") return s.status === "cancelled";
    if (filter === "buyout") return isBuyout(s);
    return true;
  });

  $("searchStatus").textContent = keyword ? `找到 ${list.length} 条订阅` : "";
  $("emptyHint").hidden = list.length > 0;
  if (!list.length) {
    const msg = !subscriptions.length
      ? "还没有订阅，点「添加订阅」加第一个。"
      : keyword
        ? `没找到包含「${$("searchInput").value.trim()}」的订阅。`
        : { soon: "未来 30 天没有要到期的。", expired: "没有已过期的订阅。", cancelled: "没有已停订的订阅。", buyout: "还没有买断的软件。" }[filter]
          || "这里没有订阅。";
    const action = !subscriptions.length
      ? `<button class="btn primary" type="button" data-empty-action="add">添加订阅</button>`
      : keyword
        ? `<button class="btn" type="button" data-empty-action="clear-search">清除搜索</button>`
        : `<button class="btn" type="button" data-empty-action="show-all">看全部订阅</button>`;
    $("emptyHint").innerHTML = `<p>${esc(msg)}</p>${action}`;
  }
  $("searchClear").hidden = !$("searchInput").value;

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
        <div class="item-actions">
          <button class="btn ghost" data-action="edit" data-id="${Number(s.id)}">编辑</button>
          <button class="btn ghost danger-text" data-action="delete" data-id="${Number(s.id)}">删除</button>
        </div>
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
        <div class="item-actions">
          ${s.status === "active"
            ? `<button class="btn ${s.days_left <= 7 ? "urgent" : "renew"}" data-action="renew" data-id="${Number(s.id)}">续费</button>`
            : `<button class="btn primary" data-action="resume" data-id="${Number(s.id)}">恢复</button>`}
          <button class="btn ghost" data-action="edit" data-id="${Number(s.id)}">编辑</button>
          ${s.status === "active" ? `<button class="btn ghost" data-action="cancel" data-id="${Number(s.id)}">停订</button>` : ""}
          <button class="btn ghost danger-text" data-action="delete" data-id="${Number(s.id)}">删除</button>
        </div>
      </article>`;
  }).join("");
}

// 增删改接口都返回了最新那一条，直接更新本地列表重绘，不再整表重拉一遍
function upsertLocal(sub) {
  const i = subscriptions.findIndex((s) => s.id === sub.id);
  if (i >= 0) subscriptions[i] = sub; else subscriptions.push(sub);
  render();
}

async function loadSubscriptions() {
  try {
    const data = await api("/api/subscriptions");
    subscriptions = data.subscriptions;
    today = data.today;
    $("loadingHint").hidden = true;
    render();
  } catch (err) {
    $("loadingHint").hidden = true;
    // 已有列表时保留旧数据只提示，不清掉统计和列表造成自相矛盾
    if (subscriptions.length) { toast("刷新失败：" + err.message); return; }
    $("list").innerHTML = "";
    $("emptyHint").hidden = false;
    $("emptyHint").innerHTML = `<p>加载失败（${esc(err.message)}），检查网络后重试。</p><button class="btn primary" type="button" data-empty-action="retry">重新加载</button>`;
  }
}

// 主屏幕 App 挂后台过夜：回到前台且日期变了就重拉，「剩 X 天」不过期
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || $("appSection").hidden) return;
  const now = new Date();
  const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  if (today && localToday !== today) loadSubscriptions();
});

// 首页 / 订阅 两页切换: 首页只看概览图表, 订阅页只看列表
let currentPage = "home";
function showPage(page, push = true) {
  if (page !== "settings") currentPage = page;
  $("homeView").hidden = page !== "home";
  $("subsView").hidden = page !== "subs";
  document.querySelectorAll("[data-page]").forEach((b) => {
    const on = b.dataset.page === page;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  if (push) {
    const hash = page === "subs" ? "#subs" : "";
    if (location.hash !== hash) history.pushState(null, "", location.pathname + location.search + hash);
  }
  window.scrollTo(0, 0);
}
document.querySelectorAll("[data-page]").forEach((b) => {
  b.addEventListener("click", async () => {
    if (b.dataset.page === "settings") { openSettings(); return; }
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
  $("loadingHint").hidden = subscriptions.length > 0;
  $("authCard").hidden = true;
  $("appSection").hidden = false;
  $("topActions").hidden = false;
  $("pageNav").hidden = false;
  showPage(location.hash === "#subs" ? "subs" : "home", false);
}

function showAuth() {
  // 会话过期时先关掉所有弹窗，别让设置/编辑框浮在登录页上；密码框清空不留
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  $("authPassword").value = "";
  $("authPasswordConfirm").value = "";
  $("sCurrentPassword").value = "";
  $("sNewPassword").value = "";
  $("sNewPasswordConfirm").value = "";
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
  // 首次设密码要输两遍确认：输错一位就锁死自己，只能去数据库删密码重设
  $("authConfirmLabel").hidden = initialized;
  $("authPasswordConfirm").required = !initialized;
  // 8 位要求只管新设密码；老密码可能是 6 位，登录时不能拦
  $("authPassword").minLength = initialized ? 0 : 8;
  $("authPassword").placeholder = initialized ? "输入密码…" : "至少 8 位…";
}

async function init() {
  const params = new URLSearchParams(location.search);
  if (["soon", "expired", "cancelled", "buyout"].includes(params.get("filter"))) setFilter(params.get("filter"));
  if (params.get("q")) $("searchInput").value = params.get("q");
  // 页面一打开就并行发出的列表请求（index.html 里）：已登录直接用，省掉先问状态再拉列表的串行等待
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
  await api("/api/logout", { method: "POST" }).catch(() => {});
  subscriptions = [];
  showAuth();
});

function syncUrl() {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("filter", filter);
  const q = $("searchInput").value.trim();
  if (q) params.set("q", q);
  const qs = params.toString();
  history.replaceState(null, "", (qs ? `?${qs}` : location.pathname) + location.hash);
}

function setFilter(next) {
  filter = next;
  document.querySelectorAll("#filterTabs button").forEach((b) => {
    const on = b.dataset.filter === next;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll("[data-stat-filter]").forEach((b) => {
    const on = b.dataset.statFilter === next;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
}
document.querySelectorAll("[data-stat-filter]").forEach((b) => {
  b.addEventListener("click", () => { setFilter(b.dataset.statFilter); renderList(); showPage("subs"); syncUrl(); });
});

let searchTimer = null;
$("searchInput").addEventListener("input", (e) => {
  if (e.isComposing) return; // 拼音组词中不搜，选完词再搜
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { renderList(); syncUrl(); }, 120);
});
$("searchInput").addEventListener("compositionend", () => { renderList(); syncUrl(); });
$("searchClear").addEventListener("click", () => {
  $("searchInput").value = "";
  renderList(); syncUrl();
  $("searchInput").focus();
});
$("filterTabs").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-filter]");
  if (!btn) return;
  setFilter(btn.dataset.filter);
  renderList(); syncUrl();
});
$("emptyHint").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-empty-action]");
  if (!btn) return;
  if (btn.dataset.emptyAction === "retry") loadSubscriptions();
  else if (btn.dataset.emptyAction === "add") openEdit();
  else if (btn.dataset.emptyAction === "clear-search") $("searchClear").click();
  else { setFilter("all"); renderList(); syncUrl(); }
});

// ---------- 添加 / 编辑 ----------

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
  // 从买断切回订阅：到期日按开始日+时长自动填、提前提醒恢复默认，别留一条过期且不提醒的哑弹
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

// 到期前提醒: 下拉多选, 选中值同步回隐藏输入框 fReminder（逗号分隔, 和原来一致）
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
document.addEventListener("click", (e) => {
  if (!e.target.closest(".reminder-select") && !$("fReminderPanel").hidden) {
    $("fReminderPanel").hidden = true;
    $("fReminderBtn").setAttribute("aria-expanded", "false");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("fReminderPanel").hidden) {
    e.preventDefault();
    $("fReminderPanel").hidden = true;
    $("fReminderBtn").setAttribute("aria-expanded", "false");
    $("fReminderBtn").focus();
  }
});

function openEdit(sub = null) {
  document.querySelector(`input[name="fType"][value="${sub && isBuyout(sub) ? "buyout" : "subscription"}"]`).checked = true;
  $("editError").hidden = true;
  fieldError("fName", "nameError", "");
  fieldError("fPrice", "priceError", "");
  fieldError("fReminder", "reminderError", "");
  fieldError("fExpiry", "expiryError", "");
  fieldError("fStart", "startError", "");
  // 到期日是按开始日+时长自动算的就继续联动；手改过的才锁定不覆盖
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
  // 记下打开弹窗时的原记录，保存时只发改过的字段（双设备不互相覆盖）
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


// 页面内确认框，替代浏览器原生 confirm：样式跟账本风一致，也能被自动化测试点到。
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
  $("confirmDialog").close();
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
$("addBtn").addEventListener("click", () => openEdit());
$("homeAddBtn").addEventListener("click", () => openEdit());
$("statNext").addEventListener("click", () => {
  setFilter($("statNext").dataset.filter || "soon");
  renderList(); showPage("subs"); syncUrl();
});
$("editCancel").addEventListener("click", closeEdit);

function fieldError(inputId, errorId, msg) {
  const input = $(inputId), err = $(errorId);
  if (msg) {
    err.textContent = msg; err.hidden = false;
    input.setAttribute("aria-invalid", "true");
    input.focus();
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
  if (!fieldError("fPrice", "priceError",
      priceValue && !(Number(priceValue) >= 0) ? "价格不能是负数。" : "")) return;
  const buyout = formType() === "buyout";
  const reminderValue = $("fReminder").value.trim();
  if (!fieldError("fReminder", "reminderError",
      !buyout && reminderValue && reminderValue.split(/[,，\s]+/).filter(Boolean)
        .some((t) => !/^\d+$/.test(t) || +t > 365)
        ? "提醒天数填错了，照 7,3,1,0 这样填，留空就不提醒。" : "")) return;
  if (!fieldError("fExpiry", "expiryError",
      buyout ? ""
        : !$("fStart").value || !$("fExpiry").value
          ? "开始日和到期日都要填。"
          : $("fExpiry").value < $("fStart").value
            ? "到期日不能比开始日早。" : "")) return;
  const id = $("fId").value;
  const existing = subscriptions.find((s) => String(s.id) === id);
  const payload = {
    name: $("fName").value,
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
  // 编辑只发改过的字段，没改动就不发请求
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

// 列表重绘后把焦点放回同条目的同类按钮，键盘用户不用从头 Tab
function restoreActionFocus(id, action) {
  document.querySelector(`#list button[data-id="${Number(id)}"][data-action="${action}"]`)?.focus();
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
      const next = renewExpiry(sub, today);
      if (!(await askConfirm(`续费「${sub.name}」？${sub.price ? `价格 ${priceText(sub.price, sub.currency)}/${periodLabel(sub)}，` : ""}到期日将延到 ${shortDate(next)}。`, "续费"))) return;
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
      restoreActionFocus(sub.id, "renew");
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

// ---------- 设置 ----------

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
  savedChannel = $("sChannel").value;
  const data = await api("/api/settings");
  refreshSecretHints(data.notify);
  settingsSnapshot = settingsFormSnapshot();
}

let savedChannel = "none";
const SECRET_FIELDS = { sSendkey: "sendkey", sToken: "token", sWecomWebhook: "wecom_webhook", sWebhook: "webhook", sBotToken: "bot_token", sChatId: "chat_id", sBarkKey: "bark_key", sBarkServer: "bark_server" };
const SECRET_PLACEHOLDERS = {
  sSendkey: "SCT 开头的一串…", sToken: "在 pushplus.plus 复制…",
  sWecomWebhook: "https://qyapi.weixin.qq.com/…", sWebhook: "https://…",
  sBotToken: "", sChatId: "", sBarkKey: "Bark app 里复制的 Key…", sBarkServer: "留空用官方 api.day.app…",
};

let savedBotToken = "";
function maskBotToken(token) {
  return token ? token.slice(0, 8) + "*".repeat(Math.max(6, token.length - 8)) : "";
}
function refreshSecretHints(notify) {
  for (const [id, key] of Object.entries(SECRET_FIELDS)) {
    $(id).placeholder = notify[`has_${key}`] ? "已保存，留空不修改…" : SECRET_PLACEHOLDERS[id];
  }
  // Bot Token 显示开头小部分+星号，点「显示」看完整；Chat ID 直接显示填的值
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
  let data;
  try {
    data = await api("/api/settings");
  } catch (err) {
    toast("设置没打开：" + err.message);
    return;
  }
  savedChannel = data.notify.channel || "none";
  $("sChannel").value = savedChannel;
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
  document.querySelectorAll("[data-page]").forEach((b) => {
    const on = b.dataset.page === "settings";
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  if (location.hash !== "#settings") history.pushState(null, "", "#settings");
  window.scrollTo(0, 0);
  settingsSnapshot = settingsFormSnapshot();
}

let settingsSnapshot = "";
function settingsFormSnapshot() {
  return ["sChannel", "sNotifyTime", ...Object.keys(SECRET_FIELDS)].map((id) => $(id).value).join("\u0001");
}
function hideSettingsView() {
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
    showPage(location.hash === "#subs" ? "subs" : "home", false);
    return;
  }
  if ($("settingsDialog").hidden && !$("appSection").hidden) {
    showPage(location.hash === "#subs" ? "subs" : "home", false);
  }
});

// 通知密钥默认打码，点「显示」才临时看明文核对粘贴内容。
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


let settingsInFlight = false;
$("settingsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (settingsInFlight) return;
  settingsInFlight = true;
  setBusy($("settingsSave"), true, "保存中…");
  try {
    await saveSettings();
    toast("设置已保存");
    hideSettingsView();
  } catch (err) {
    settingsNotice(err.message, true);
  } finally {
    settingsInFlight = false;
    setBusy($("settingsSave"), false);
  }
});

$("testNotifyBtn").addEventListener("click", async () => {
  setBusy($("testNotifyBtn"), true, "发送中…");
  try {
    await saveSettings();
    const data = await api("/api/settings/test-notify", { method: "POST", body: "{}" });
    settingsNotice(data.message + "，看看手机收到没有。");
  } catch (err) {
    settingsNotice(err.message, true);
  } finally {
    setBusy($("testNotifyBtn"), false);
  }
});

$("runRemindersBtn").addEventListener("click", async () => {
  setBusy($("runRemindersBtn"), true, "检查中…");
  try {
    await saveSettings();
    const data = await api("/api/reminders/run", { method: "POST", body: "{}" });
    settingsNotice(data.message);
  } catch (err) {
    settingsNotice(err.message, true);
  } finally {
    setBusy($("runRemindersBtn"), false);
  }
});

for (const id of ["sCurrentPassword", "sNewPassword", "sNewPasswordConfirm"]) {
  $(id).addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("changePasswordBtn").click(); }
  });
}
for (const id of ["sNewPassword", "sNewPasswordConfirm"]) {
  $(id).addEventListener("input", () => fieldError("sNewPasswordConfirm", "confirmPasswordError", ""));
}
$("changePasswordBtn").addEventListener("click", async () => {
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
  setBusy($("changePasswordBtn"), true, "修改中…");
  try {
    await api("/api/password", {
      method: "POST",
      body: JSON.stringify({
        current_password: $("sCurrentPassword").value,
        new_password: $("sNewPassword").value,
      }),
    });
    $("sCurrentPassword").value = "";
    $("sNewPassword").value = "";
    $("sNewPasswordConfirm").value = "";
    toast("密码已修改，其他设备需要重新登录");
  } catch (err) {
    toast(err.message);
  } finally {
    setBusy($("changePasswordBtn"), false);
  }
});

$("exportBtn").addEventListener("click", async () => {
  let data;
  try {
    data = await api("/api/export");
  } catch (err) {
    settingsNotice("导出失败：" + err.message, true);
    return;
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
  if (!file) return;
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
    const result = await api("/api/import", { method: "POST", body: JSON.stringify({ subscriptions: rows }) });
    const extra = [
      result.duplicates ? `跳过重复 ${result.duplicates} 条` : "",
      result.skipped ? `跳过无效 ${result.skipped} 条` : "",
      result.over_limit ? `超过 1000 条上限、没导入 ${result.over_limit} 条` : "",
    ].filter(Boolean).join("，");
    await loadSubscriptions();
    settingsSnapshot = settingsFormSnapshot();
    hideSettingsView();
    toast(`导入完成，新增 ${result.imported} 条${extra ? "（" + extra + "）" : ""}`
      + (result.imported ? "。旧备份可能有重复，核对一下列表" : ""));
  } catch (err) {
    settingsNotice("导入失败：" + err.message, true);
  }
  e.target.value = "";
});

init().catch((err) => {
  showAuth();
  $("authError").textContent = "连不上服务器，刷新页面再试。（" + err.message + "）";
  $("authError").hidden = false;
});

// ---- 外观三维度 (2026-12-13): 主题(配色) x 布局(舒适/紧凑) x 色彩模式(浅/深/跟随系统), 存本机浏览器 ----
// 内联脚本已按存的选择设好 data-theme/data-layout/data-color-mode/data-mode 防闪, 这里只管弹窗与切换
const THEMES = [
  ["fresh", "清爽现代", "#f2f2f7", "#0d7a4c", "#000000", "#ffffff"],
  ["warm", "活泼暖色", "#f7f1e8", "#c74524", "#171008", "#241a10"],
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
  const sync = (el, on) => { el.classList.toggle("active", on); el.setAttribute("aria-pressed", String(on)); };
  document.querySelectorAll(".theme-option").forEach((el) => sync(el, el.dataset.theme === rootEl.dataset.theme));
  document.querySelectorAll("#layoutSeg button").forEach((el) => sync(el, el.dataset.value === rootEl.dataset.layout));
  document.querySelectorAll("#modeSeg button").forEach((el) => sync(el, el.dataset.value === rootEl.dataset.colorMode));
  syncThemeColor();
}
// 浏览器栏颜色跟当前主题走（读 CSS 变量 --bg），不只跟系统深浅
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

$("currencySummary").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-currency]");
  if (btn) { selectedCurrency = btn.dataset.currency; renderStats(); }
});
