// Billory（订阅账本）：Cloudflare Workers + D1
// 管理自己 app/软件会员订阅，到期前通过推送渠道提醒续费/关自动续费。

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT NOT NULL, attempted_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    start_date TEXT NOT NULL,
    expiry_date TEXT NOT NULL,
    cycle_months INTEGER NOT NULL DEFAULT 1,
    price REAL NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'CNY',
    auto_renew INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    reminder_days TEXT NOT NULL DEFAULT '7,3,1,0',
    payment_method TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    icon_domain TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'subscription',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subscription_id INTEGER NOT NULL,
    expiry_date TEXT NOT NULL,
    days_left INTEGER NOT NULL,
    sent_date TEXT NOT NULL,
    UNIQUE(subscription_id, expiry_date, days_left)
  )`,
];

// 结构版本：迁移做完在 settings 里留个标记。以前每个请求都把建表+补列+币种迁移
// 四步顺序跑一遍（冷 isolate 时每步都是一次 D1 往返，线上实测单个接口约 650ms）；
// 现在热 isolate 直接跳过，冷 isolate 只查一次标记，标记对上就不再跑迁移。
// 以后改表结构时把版本号 +1，老库会自动补跑下面的迁移。
const SCHEMA_VERSION = "1";
// 一个部署只有一个数据库、改结构必然重新部署（新 isolate），所以热 isolate 用布尔标记
// 直接跳过，连版本标记都不查（env.DB 对象在请求间不保证是同一个，按它缓存靠不住）。
let schemaReady = false;
// 仅供测试：同一进程里换了个新假数据库时清掉标记，逼它重新建表
export function resetSchemaCacheForTests() { schemaReady = false; }
async function ensureSchema(env) {
  if (schemaReady) return;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'schema_version'").first();
    if (row && row.value === SCHEMA_VERSION) { schemaReady = true; return; }
  } catch { /* settings 表还不存在（新库）：走完整迁移 */ }
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
  // 老库迁移：补 icon_domain 列（已存在会报错，忽略）
  try { await env.DB.prepare("ALTER TABLE subscriptions ADD COLUMN icon_domain TEXT NOT NULL DEFAULT ''").run(); } catch {}
  // 老库迁移：补 type 列（subscription 订阅 / buyout 买断）
  try { await env.DB.prepare("ALTER TABLE subscriptions ADD COLUMN type TEXT NOT NULL DEFAULT 'subscription'").run(); } catch {}
  // 老库迁移：currency 以前存符号（¥），统一改存币种代码（CNY）；一条 CASE WHEN 合并，冷启动只写一次
  await env.DB.prepare(`UPDATE subscriptions SET currency = CASE
      WHEN currency IN ('¥', '￥', '元', 'RMB', '') THEN 'CNY'
      WHEN currency = '$' THEN 'USD'
      WHEN currency = '€' THEN 'EUR'
      WHEN currency = '£' THEN 'GBP'
      WHEN currency IN ('JP¥', '円') THEN 'JPY'
      WHEN currency = 'HK$' THEN 'HKD'
      WHEN currency = 'NT$' THEN 'TWD'
      ELSE currency END
    WHERE currency IN ('¥', '￥', '元', 'RMB', '', '$', '€', '£', 'JP¥', '円', 'HK$', 'NT$')`).run();
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).bind(SCHEMA_VERSION).run();
  schemaReady = true;
}

// 规范化图标域名：只允许普通域名，拒绝 IP / localhost / 带路径端口的输入
export function normalizeIconDomain(input) {
  let s = String(input || "").trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").split(/[\/?#]/)[0].replace(/:\d+$/, "").replace(/\.$/, "");
  if (s.length > 100) return "";
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(s)) return "";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s) || s === "localhost" || s.endsWith(".local")) return "";
  return s;
}

// 从 App Store 搜索结果里挑名字对得上的 app，避免拿错图标
export function pickAppStoreIcon(name, results) {
  const norm = (t) => String(t || "").toLowerCase().replace(/[\s\-_:：·・+＋()（）【】\[\]]/g, "");
  let target = norm(name);
  // 后缀循环剥干净：「爱奇艺会员年卡」要剥两层才对得上「爱奇艺」
  let prev;
  do { prev = target; target = target.replace(/(会员|vip|plus|订阅|年卡|月卡)$/i, ""); } while (target && target !== prev);
  if (!target) target = norm(name);
  if (!target) return "";
  const usable = (results || []).filter((r) => r.artworkUrl100);
  // 先找完全同名的：「微信」不能拿排在前面的「微信读书」图标
  const exact = usable.find((r) => norm(r.trackName) === target);
  if (exact) return exact.artworkUrl100.replace("100x100bb", "256x256bb");
  for (const r of usable) {
    const track = norm(r.trackName);
    // 只认「结果名以订阅名开头」：反过来会让「QQ音乐」匹配上「QQ」的图标
    if (track && track.startsWith(target)) {
      return r.artworkUrl100.replace("100x100bb", "256x256bb");
    }
  }
  return "";
}

// 图标只收位图：SVG 能带脚本，原样透传会在本站域名下执行（同源 XSS）；
// octet-stream 也不收（分不清是图片还是别的），取不到就回退首字头像。
const ICON_TYPES = new Set([
  "image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp",
  "image/x-icon", "image/vnd.microsoft.icon", "image/bmp", "image/avif",
]);
function bitmapIconType(contentType) {
  const base = String(contentType || "").split(";")[0].trim().toLowerCase();
  return ICON_TYPES.has(base) ? base : "";
}
function iconResponse(buf, type, maxAge) {
  return new Response(buf, {
    headers: {
      "content-type": type,
      "cache-control": `private, max-age=${maxAge}`,
      // 双保险：就算混进能执行的内容，sandbox 也让它在本站源下跑不起来
      "content-security-policy": "sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}

async function fetchAppStoreIcon(name) {
  // 中国区优先；英文名再补查美区（Netflix、ChatGPT 等不在中国区上架）。
  // 两区并行查、按中国区优先取结果，不再等中国区查不到才查美区；
  // 每个外部请求都带超时，上游挂住时图标接口不跟着无限等。
  const countries = /[\u4e00-\u9fff]/.test(name) ? ["CN"] : ["CN", "US"];
  const searches = await Promise.all(countries.map(async (country) => {
    try {
      const api = `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=software&country=${country}&limit=5`;
      const resp = await fetch(api, { cf: { cacheTtl: 86400, cacheEverything: true }, signal: AbortSignal.timeout(4000) });
      if (!resp.ok) return "";
      const data = await resp.json();
      return pickAppStoreIcon(name, data.results);
    } catch { return ""; }
  }));
  for (const iconUrl of searches) {
    if (!iconUrl) continue;
    try {
      const img = await fetch(iconUrl, { cf: { cacheTtl: 604800, cacheEverything: true }, signal: AbortSignal.timeout(4000) });
      if (!img.ok) continue;
      const type = bitmapIconType(img.headers.get("content-type"));
      if (!type) continue;
      const buf = await img.arrayBuffer();
      if (buf.byteLength > 0 && buf.byteLength <= 512 * 1024) {
        return iconResponse(buf, type, 604800);
      }
    } catch {}
  }
  return null;
}

// ---------- 日期工具（按 YYYY-MM-DD 纯日期计算，避免时区误差） ----------

export function parseDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ""));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return d;
}

export function formatDate(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

// Intl 格式化器建起来不便宜，按时区缓存复用（每个请求都要算今天）
const dateFormatters = new Map();
function dateFormatter(tz) {
  if (!dateFormatters.has(tz)) {
    dateFormatters.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    }));
  }
  return dateFormatters.get(tz);
}

export function todayInTimezone(tz = "Asia/Shanghai", now = new Date()) {
  const parts = Object.fromEntries(
    dateFormatter(tz).formatToParts(now).map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// 每天推送时间（北京时间，5 分钟一档）：Cron 每 5 分钟醒一次，到点后 1 小时窗口内发送，
// 窗口内失败可重试，错过窗口等第二天补发，不会全天反复重试打扰渠道。
export function normalizeNotifyTime(value) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? "").trim());
  if (!m || Number(m[2]) % 5 !== 0) return null;
  return `${m[1]}:${m[2]}`;
}

export function isNotifyTimeDue(now, tz, notifyTime) {
  const target = normalizeNotifyTime(notifyTime) || "09:00";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value])
  );
  const cur = Number(parts.hour) * 60 + Number(parts.minute);
  const [h, min] = target.split(":").map(Number);
  const start = h * 60 + min;
  return cur >= start && cur < start + 60;
}

export function diffDays(fromStr, toStr) {
  const a = parseDate(fromStr), b = parseDate(toStr);
  if (!a || !b) return NaN;
  return Math.round((b - a) / 86400000);
}

export function addMonths(dateStr, months) {
  const d = parseDate(dateStr);
  if (!d) return null;
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return formatDate(d);
}

export function parseReminderDays(str) {
  const days = String(str ?? "7,3,1,0")
    .split(/[,，\s]+/).map((s) => parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 365);
  return [...new Set(days)].sort((a, b) => b - a);
}

// ---------- 通用 ----------

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders },
  });
}

function fail(message, status = 400) {
  return json({ ok: false, error: message }, status);
}

async function readBody(request) {
  try {
    const data = await request.json();
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

function randomHex(bytes = 32) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// PBKDF2 慢哈希存密码（Workers 上迭代上限 100000）；旧格式 salt:sha256 仍可验证，改密码后自动换新格式。
const PBKDF2_ITERATIONS = 100000;

async function pbkdf2Hex(password, saltHex, iterations) {
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256
  );
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashPassword(password) {
  const salt = randomHex(16);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt}$${await pbkdf2Hex(password, salt, PBKDF2_ITERATIONS)}`;
}

export async function verifyPassword(password, stored) {
  if (!stored) return false;
  if (stored.startsWith("pbkdf2$")) {
    const [, iter, salt, hash] = stored.split("$");
    if (!iter || !salt || !hash) return false;
    return (await pbkdf2Hex(password, salt, parseInt(iter, 10))) === hash;
  }
  if (!stored.includes(":")) return false;
  const [salt, hash] = stored.split(":");
  return (await sha256Hex(salt + ":" + password)) === hash;
}

async function getSetting(env, key) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? row.value : null;
}

async function setSetting(env, key, value) {
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).bind(key, value).run();
}

function parseCookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) {
      const raw = part.slice(i + 1).trim();
      try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); }
      catch { out[part.slice(0, i).trim()] = raw; }
    }
  }
  return out;
}

// 备好建会话的语句和 Cookie，调用方可以把语句并进自己的 batch 一次往返做完
async function prepareSession(env, request) {
  const token = randomHex(32);
  const expires = Date.now() + 30 * 86400000;
  // 库里只存令牌的 SHA-256：D1 数据泄露时也冒充不了登录（升级后旧会话失效，需重登一次）
  const statements = [
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO sessions (token, expires_at) VALUES (?, ?)").bind(await sha256Hex(token), expires),
  ];
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return { statements, cookie: `session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}` };
}

async function createSession(env, request) {
  const { statements, cookie } = await prepareSession(env, request);
  await env.DB.batch(statements);
  return cookie;
}

async function isAuthed(env, request) {
  const token = parseCookies(request).session;
  if (!token) return false;
  const row = await env.DB.prepare("SELECT expires_at FROM sessions WHERE token = ?").bind(await sha256Hex(token)).first();
  return !!row && row.expires_at > Date.now();
}

// ---------- 币种 ----------
// 存币种代码，显示时换符号；日元用 JP¥ 与人民币 ¥ 区分。只支持主流 7 种，不做汇率换算。
export const CURRENCIES = {
  CNY: "¥", USD: "$", EUR: "€", GBP: "£", JPY: "JP¥", HKD: "HK$", TWD: "NT$",
};
const CURRENCY_ALIASES = {
  "¥": "CNY", "￥": "CNY", "元": "CNY", "RMB": "CNY", "人民币": "CNY",
  "$": "USD", "美元": "USD", "€": "EUR", "欧元": "EUR",
  "£": "GBP", "英镑": "GBP", "JP¥": "JPY", "円": "JPY", "日元": "JPY",
  "HK$": "HKD", "港币": "HKD", "NT$": "TWD", "台币": "TWD", "新台币": "TWD",
};
// 归一化成白名单代码：认代码和旧符号/中文名；空或不认识的一律归人民币（导入旧备份不丢条目，金额保留可再编辑改币种）
export function normalizeCurrency(input) {
  const raw = String(input || "").trim();
  if (CURRENCIES[raw.toUpperCase()]) return raw.toUpperCase();
  return CURRENCY_ALIASES[raw] || "CNY";
}

// 带币种符号的金额，如 ¥30、$15.99、JP¥1,280（日元不显示小数）
export function formatPrice(currency, amount) {
  const code = normalizeCurrency(currency);
  const n = Number(amount) || 0;
  const text = n.toLocaleString("zh-CN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: code === "JPY" ? 0 : 2,
  });
  return CURRENCIES[code] + text;
}

// ---------- 订阅数据 ----------

// 价格校验：负数/非数字直接报错，不静默变 0（用户会以为存上了）。
// 空/没传按 0（免费订阅）；数字字符串容忍（旧备份可能存成字符串）。
// 上限按币种：日元面额大放宽 100 倍；日元入库取整到元，显示不带小数统计才对得上。
function parsePrice(raw, currency) {
  if (raw === undefined || raw === "") return { price: 0 };
  let n;
  if (typeof raw === "number") n = raw;
  else if (typeof raw === "string" && /^-?(\d+\.?\d*|\.\d+)$/.test(raw.trim())) n = Number(raw.trim());
  else return { error: "价格填得不对，应填数字，如 25 或 15.99" };
  if (!Number.isFinite(n)) return { error: "价格看起来不对，请检查一下" };
  if (n < 0) return { error: "价格不能是负数，请检查一下" };
  const limit = currency === "JPY" ? 100000000 : 1000000;
  if (n > limit) return { error: "价格看起来不对，请检查一下" };
  return { price: currency === "JPY" ? Math.round(n) : Math.round(n * 100) / 100 };
}

// 提前提醒天数校验：含无法识别的片段就报错，不静默吞掉（吞掉等于这条永远不提醒）。
// 空字符串 = 不提醒；合法写法 7,3,1,0，逗号/中文逗号/空格分隔都容忍。
function parseReminderDaysStrict(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return { error: true };
  const text = String(raw).trim();
  if (!text) return { days: [] };
  const days = [];
  for (const token of text.split(/[,，\s]+/).filter(Boolean)) {
    if (!/^\d+$/.test(token) || +token > 365) return { error: true };
    days.push(+token);
  }
  return { days: [...new Set(days)].sort((a, b) => b - a) };
}

export function validateSubscription(input, today) {
  const name = String(input.name || "").trim();
  if (!name) return { error: "软件名字不能为空" };
  const type = input.type === "buyout" ? "buyout" : "subscription";
  const start = String(input.start_date || today);
  if (!parseDate(start)) return { error: type === "buyout" ? "购买日期格式不对，应为 YYYY-MM-DD" : "订阅开始日期格式不对，应为 YYYY-MM-DD" };
  // 买断没有到期日：expiry_date 用购买日占位（老库该列 NOT NULL），其余到期相关字段一律归零
  const expiry = type === "buyout" ? start : String(input.expiry_date || "");
  if (type === "subscription") {
    if (!parseDate(expiry)) return { error: "到期日期格式不对，应为 YYYY-MM-DD" };
    if (expiry < start) return { error: "到期日不能早于开始日，请检查一下日期" };
  }
  // 周期填错直接报错，不静默钳制（钳到 60 会让月费统计悄悄翻倍）
  const cycleRaw = type === "buyout" ? 1 : input.cycle_months === undefined ? 1 : parseInt(input.cycle_months, 10);
  if (type === "subscription" && (!Number.isInteger(cycleRaw) || cycleRaw < 1 || cycleRaw > 60)) {
    return { error: "订阅时长不对，应为 1 到 60 个月" };
  }
  const cycle = cycleRaw;
  const currency = normalizeCurrency(input.currency);
  const { price, error: priceError } = parsePrice(input.price, currency);
  if (priceError) return { error: priceError };
  // 提前提醒：没传用默认 7,3,1,0；明确清空 = 不提醒；填错报错（买断不看这个字段）
  let reminderDays = "";
  if (type === "subscription") {
    if (input.reminder_days === undefined) reminderDays = "7,3,1,0";
    else {
      const parsed = parseReminderDaysStrict(input.reminder_days);
      if (parsed.error) return { error: "提前提醒天数填得不对，像 7,3,1,0 这样填（0 到 365 的整数），留空表示不提醒" };
      reminderDays = parsed.days.join(",");
    }
  }
  // 官网域名填了却不合法就报错，不静默清空（用户会以为存上了）
  const iconDomainRaw = String(input.icon_domain || "").trim();
  const iconDomain = normalizeIconDomain(iconDomainRaw);
  if (iconDomainRaw && !iconDomain) return { error: "官网域名格式不对，填类似 iqiyi.com 这样的域名，或留空" };
  const status = input.status === "cancelled" ? "cancelled" : "active";
  return {
    value: {
      name: [...name].slice(0, 100).join(""),
      category: String(input.category || "").trim().slice(0, 50),
      start_date: start,
      expiry_date: expiry,
      cycle_months: cycle,
      price,
      currency,
      // 只认 true / 1：字符串 "false" 不能存成开
      auto_renew: type === "buyout" ? 0 : (input.auto_renew === true || input.auto_renew === 1 ? 1 : 0),
      status: type === "buyout" ? "active" : status,
      type,
      reminder_days: reminderDays,
      payment_method: String(input.payment_method || "").trim().slice(0, 50),
      notes: String(input.notes || "").trim().slice(0, 500),
      icon_domain: iconDomain,
    },
  };
}

export function presentSubscription(row, today) {
  const buyout = row.type === "buyout";
  return {
    ...row,
    currency: normalizeCurrency(row.currency),
    type: buyout ? "buyout" : "subscription",
    auto_renew: !!row.auto_renew,
    // 买断没有到期概念：expiry_date 的购买日占位不发给前端（转回订阅时表单会按开始日+时长重算），
    // days_left 给 null，月均花费不计入（一次性支出摊进月费会误导）
    expiry_date: buyout ? null : row.expiry_date,
    days_left: buyout ? null : diffDays(today, row.expiry_date),
    monthly_cost: buyout ? 0 : (row.cycle_months > 0 ? +(row.price / row.cycle_months).toFixed(2) : row.price),
  };
}

// ---------- 推送 ----------

async function getNotifyConfig(env) {
  const raw = await getSetting(env, "notify_config");
  let config;
  try { config = raw ? JSON.parse(raw) : { channel: "none" }; } catch { return { channel: "none" }; }
  // 老数据迁移：企业微信和通用 Webhook 以前共用 webhook 字段，现分开存。
  // 按地址域名判断归属（企业微信机器人是 qyapi.weixin.qq.com），不丢用户已存的地址。
  if (config.webhook && !config.wecom_webhook) {
    let host = "";
    try { host = new URL(config.webhook).hostname; } catch {}
    if (host === "qyapi.weixin.qq.com" || config.channel === "wecom") {
      config.wecom_webhook = config.webhook;
      delete config.webhook;
      await setSetting(env, "notify_config", JSON.stringify(config));
    }
  }
  return config;
}

export async function sendNotification(config, title, body) {
  const channel = config?.channel || "none";
  if (channel === "none") return { ok: false, error: "还没配置提醒渠道" };
  try {
    return await sendNotificationInner(config, title, body);
  } catch {
    return { ok: false, error: "推送失败：连不上提醒服务，请检查渠道配置和网络后再试" };
  }
}

async function sendNotificationInner(config, title, body) {
  const channel = config.channel;
  const signal = AbortSignal.timeout(10000);
  let res;
  if (channel === "serverchan") {
    if (!config.sendkey) return { ok: false, error: "Server酱 SendKey 没填" };
    res = await fetch(`https://sctapi.ftqq.com/${encodeURIComponent(config.sendkey)}.send`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title, desp: body }),
      signal,
    });
  } else if (channel === "pushplus") {
    if (!config.token) return { ok: false, error: "PushPlus Token 没填" };
    res = await fetch("https://www.pushplus.plus/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: config.token, title, content: body, template: "txt" }),
      signal,
    });
  } else if (channel === "wecom") {
    if (!config.wecom_webhook) return { ok: false, error: "企业微信机器人 Webhook 没填" };
    res = await fetch(config.wecom_webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ msgtype: "text", text: { content: `${title}\n${body}` } }),
      signal,
    });
  } else if (channel === "telegram") {
    if (!config.bot_token || !config.chat_id) return { ok: false, error: "Telegram Bot Token 或 Chat ID 没填" };
    res = await fetch(`https://api.telegram.org/bot${config.bot_token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: config.chat_id, text: `${title}\n${body}` }),
      signal,
    });
  } else if (channel === "webhook") {
    if (!config.webhook) return { ok: false, error: "Webhook 地址没填" };
    res = await fetch(config.webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, body }),
      signal,
    });
  } else {
    return { ok: false, error: "未知提醒渠道" };
  }

  const text = await res.text().catch(() => "");
  if (!res.ok) return { ok: false, error: `推送失败（HTTP ${res.status}）：${text.slice(0, 200)}` };
  // 各渠道业务层错误也可能返回 HTTP 200，逐个核对成功标志，别把失败当成功吞掉
  let data = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON 响应：除 Telegram 外按成功处理 */ }
  if (channel === "telegram" && data?.ok !== true) {
    return { ok: false, error: `Telegram 推送失败：${data?.description || text.slice(0, 200) || "未知错误"}` };
  }
  if (data) {
    if (channel === "pushplus" && data.code !== 200) return { ok: false, error: `PushPlus 推送失败：${data.msg || text.slice(0, 200)}` };
    if (channel === "serverchan" && data.code !== undefined && data.code !== 0) return { ok: false, error: `Server酱推送失败：${data.message || text.slice(0, 200)}` };
    if (channel === "wecom" && data.errcode) return { ok: false, error: `企业微信推送失败：${data.errmsg || text.slice(0, 200)}` };
  }
  return { ok: true };
}

export function reminderLine(sub, daysLeft) {
  const price = sub.price ? `（${formatPrice(sub.currency, sub.price)}）` : "";
  if (daysLeft < 0) return `• ${sub.name}${price} 已过期 ${-daysLeft} 天（${sub.expiry_date} 到期）`;
  if (daysLeft === 0) {
    return sub.auto_renew
      ? `• ${sub.name}${price} 今天到期并将自动续费扣款，不想续记得现在关掉`
      : `• ${sub.name}${price} 今天到期，记得续费`;
  }
  return sub.auto_renew
    ? `• ${sub.name}${price} 还有 ${daysLeft} 天到期（${sub.expiry_date}），会自动续费扣款`
    : `• ${sub.name}${price} 还有 ${daysLeft} 天到期（${sub.expiry_date}），记得续费`;
}

// 今天该不该提醒这一条：该提醒返回 { daysLeft 实际剩余天数, tier 占位档位 }，否则 null。
// 补发逻辑：取不小于剩余天数的最小一档——剩 6 天按 7 天档补发、过期 1 天按 0 天档补发，
// 某天定时没跑成或推送失败，这档提醒不会永久丢。占位键用 tier，同一到期日同一档只发一次，
// 所以过期很久也只在 0 档补发一次，不会每天重复。买断和已停订永不提醒，留空不提醒。
export function reminderDue(sub, today) {
  if (sub.type === "buyout" || sub.status !== "active") return null;
  const daysLeft = diffDays(today, sub.expiry_date);
  if (!Number.isFinite(daysLeft)) return null;
  // 已过期只认 0 档：用户没设 0（明确不要过期提醒）就不发，补发不能越过用户设的档位
  if (daysLeft < 0) {
    return parseReminderDays(sub.reminder_days).includes(0) ? { daysLeft, tier: 0 } : null;
  }
  const tiers = parseReminderDays(sub.reminder_days).filter((t) => t >= daysLeft);
  if (!tiers.length) return null;
  return { daysLeft, tier: Math.min(...tiers) };
}

export async function runReminders(env, { scheduled = false, now = new Date() } = {}) {
  await ensureSchema(env);
  const today = todayInTimezone(env.TIMEZONE || "Asia/Shanghai", now);
  // 推送配置和订阅列表并行读；占位仍在确认渠道配好、到推送时间之后，
  // 读配置抛错或渠道没配好时不占位，这一档提醒不会被永久吞掉
  const [config, { results }] = await Promise.all([
    getNotifyConfig(env),
    env.DB.prepare(
      "SELECT * FROM subscriptions WHERE status = 'active' AND type = 'subscription' ORDER BY expiry_date ASC"
    ).all(),
  ]);
  if (!config.channel || config.channel === "none") {
    return { ok: false, sent: 0, error: "还没配置提醒渠道" };
  }
  // 定时触发只在用户设定的推送时间窗口内发；手动「立即检查」不受时间限制
  if (scheduled && !isNotifyTimeDue(now, env.TIMEZONE || "Asia/Shanghai", config.notify_time)) {
    return { ok: true, sent: 0, message: "还没到设定的推送时间" };
  }

  const candidates = [];
  for (const sub of results) {
    const hit = reminderDue(sub, today);
    if (hit) candidates.push({ sub, daysLeft: hit.daysLeft, tier: hit.tier });
  }
  // 先占位再发送（占位键是档位 tier），防止定时任务和手动检查同时跑时重复推送；
  // 全部占位一条 batch 做完，不再逐条往返
  const claims = candidates.length
    ? await env.DB.batch(candidates.map(({ sub, tier }) => env.DB.prepare(
        "INSERT OR IGNORE INTO reminder_log (subscription_id, expiry_date, days_left, sent_date) VALUES (?, ?, ?, ?)"
      ).bind(sub.id, sub.expiry_date, tier, today)))
    : [];
  const due = candidates.filter((_, i) => claims[i].meta.changes > 0);
  if (!due.length) return { ok: true, sent: 0, message: "今天没有需要提醒的订阅" };

  // 按渠道上限分片（按行拼、不切断单条）：同日到期太多时整条超长会被渠道拒收、
  // 一条都发不出。企业微信 content 上限 2048 字节，Telegram text 上限 4096 字符，
  // 其余渠道给保守上限。标题和正文一起算长度，分片标题预留「第 i/n 条」的余量。
  const title = `订阅到期提醒（${due.length} 个）`;
  const limits = { wecom: 2048, telegram: 4096, serverchan: 8000, pushplus: 8000, webhook: 16000 };
  const limit = limits[config.channel] || 4000;
  const measure = config.channel === "wecom"
    ? (s) => new TextEncoder().encode(s).length
    : (s) => s.length;
  const overhead = measure(`${title}（第 99/99 条）\n`);
  const chunks = [];
  let chunk = [], chunkSize = overhead;
  for (const item of due) {
    const line = reminderLine(item.sub, item.daysLeft);
    const lineSize = measure(line) + 1; // 换行
    if (chunk.length && chunkSize + lineSize > limit) {
      chunks.push(chunk);
      chunk = []; chunkSize = overhead;
    }
    chunk.push({ ...item, line });
    chunkSize += lineSize;
  }
  if (chunk.length) chunks.push(chunk);

  let sent = 0;
  const failedItems = [];
  let firstError = "";
  for (let i = 0; i < chunks.length; i++) {
    const part = chunks[i];
    const partTitle = chunks.length > 1 ? `${title}（第 ${i + 1}/${chunks.length} 条）` : title;
    const result = await sendNotification(config, partTitle, part.map((p) => p.line).join("\n"));
    if (result.ok) sent += part.length;
    else { failedItems.push(...part); firstError = firstError || result.error; }
  }
  if (failedItems.length) {
    // 只释放失败分片的占位：已发出的不重复发，失败的下次检查重试
    await env.DB.batch(failedItems.map(({ sub, tier }) =>
      env.DB.prepare("DELETE FROM reminder_log WHERE subscription_id = ? AND expiry_date = ? AND days_left = ?")
        .bind(sub.id, sub.expiry_date, tier)));
    return {
      ok: false, sent,
      error: sent ? `${firstError}（已发送 ${sent} 个，${failedItems.length} 个没发出去，下次检查会重试）` : firstError,
    };
  }
  return { ok: true, sent, message: `已发送 ${sent} 个订阅的到期提醒` };
}

// ---------- API ----------

async function handleApi(request, env, url) {
  // CSRF：非 GET 请求带了 Origin 且不是本站的，一律拒绝。
  // SameSite=Lax 挡得住陌生网站，但同主域名下的兄弟子站请求会带 Cookie，必须再查 Origin。
  // 无 Origin 的非浏览器请求放行（curl/脚本仍可用，靠登录 Cookie 把关）。
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("origin");
    if (origin) {
      let originHost = "";
      try { originHost = new URL(origin).host; } catch { /* Origin: null 等解析不了的按异源处理 */ }
      if (originHost !== url.host) return fail("请求来源不对，已拒绝", 403);
    }
    // 坏 JSON 直接 400 且不产生副作用：以前 readBody 把坏 JSON 吞成 {}，
    // 保存设置会把提醒渠道关掉、续费会真的续。空 body 放行（续费等接口可不带 body）。
    const raw = await request.clone().text().catch(() => "");
    if (raw.trim()) {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return fail("请求格式不对，请刷新页面再试"); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return fail("请求格式不对，请刷新页面再试");
      }
    }
  }
  await ensureSchema(env);
  const today = todayInTimezone(env.TIMEZONE || "Asia/Shanghai");
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/status" && method === "GET") {
    const [stored, authed] = await Promise.all([getSetting(env, "password_hash"), isAuthed(env, request)]);
    return json({ ok: true, initialized: !!stored, authed: !!stored && authed, today });
  }

  if (path === "/api/setup" && method === "POST") {
    if (await getSetting(env, "password_hash")) return fail("已经设置过密码了，请直接登录", 409);
    const { password } = await readBody(request);
    if (!password || String(password).length < 6) return fail("密码至少 6 位");
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO settings (key, value) VALUES ('password_hash', ?)"
    ).bind(await hashPassword(String(password))).run();
    if (!inserted.meta.changes) return fail("已经设置过密码了，请直接登录", 409);
    const cookie = await createSession(env, request);
    return json({ ok: true }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/login" && method === "POST") {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const since = Date.now() - 15 * 60000;
    const { password } = await readBody(request);
    // 清旧记录、记这次尝试、数次数、读密码哈希一条 batch 做完（以前四次往返）。
    // 先记一次尝试再验密码（计数含自己这次）：并行发很多请求也绕不过 15 分钟 10 次
    const [, , countRes, storedRes] = await env.DB.batch([
      env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?").bind(since),
      env.DB.prepare("INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)").bind(ip, Date.now()),
      env.DB.prepare("SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND attempted_at > ?").bind(ip, since),
      env.DB.prepare("SELECT value FROM settings WHERE key = 'password_hash'"),
    ]);
    if (countRes.results[0].c > 10) return fail("尝试次数太多，请 15 分钟后再试", 429);
    const stored = storedRes.results[0]?.value;
    if (!stored) return fail("还没设置密码", 409);
    if (!(await verifyPassword(String(password || ""), stored))) {
      return fail("密码不对", 401);
    }
    // 清尝试记录和建会话也并成一条 batch
    const { statements, cookie } = await prepareSession(env, request);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM login_attempts WHERE ip = ?").bind(ip),
      ...statements,
    ]);
    return json({ ok: true }, 200, { "set-cookie": cookie });
  }

  // 首页列表和导出：验登录与查数据并行，数据只在验过后才发出去，省一次串行往返
  if (path === "/api/subscriptions" && method === "GET") {
    const [authed, { results }] = await Promise.all([
      isAuthed(env, request),
      env.DB.prepare(
        "SELECT * FROM subscriptions ORDER BY (status = 'cancelled'), (type = 'buyout'), expiry_date ASC, id ASC"
      ).all(),
    ]);
    if (!authed) return fail("请先登录", 401);
    return json({ ok: true, today, subscriptions: results.map((r) => presentSubscription(r, today)) });
  }

  if (path === "/api/export" && method === "GET") {
    const [authed, { results }] = await Promise.all([
      isAuthed(env, request),
      env.DB.prepare("SELECT * FROM subscriptions ORDER BY expiry_date ASC").all(),
    ]);
    if (!authed) return fail("请先登录", 401);
    return json({ ok: true, exported_at: new Date().toISOString(), subscriptions: results.map((r) => ({ ...r, currency: normalizeCurrency(r.currency) })) });
  }

  if (!(await isAuthed(env, request))) return fail("请先登录", 401);

  if (path === "/api/logout" && method === "POST") {
    const token = parseCookies(request).session;
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(await sha256Hex(token)).run();
    return json({ ok: true }, 200, { "set-cookie": "session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" });
  }

  if (path === "/api/icon" && method === "GET") {
    // 图标顺序：先按名字查苹果 App Store 官方图标，查不到再取官网 favicon；都由服务端代取并缓存
    const name = String(url.searchParams.get("name") || "").trim().slice(0, 100);
    if (name) {
      const fromStore = await fetchAppStoreIcon(name);
      if (fromStore) return fromStore;
    }
    const domain = normalizeIconDomain(url.searchParams.get("domain"));
    if (!domain) return json({ ok: false, error: "没取到图标" }, 404, { "cache-control": "private, max-age=86400" }); // 失败结果缓存 1 天，别每次打开页面都重新去外部查
    const candidates = domain.startsWith("www.") || domain.split(".").length > 2
      ? [`https://${domain}/favicon.ico`, `https://www.${domain.replace(/^www\./, "")}/favicon.ico`]
      : [`https://www.${domain}/favicon.ico`, `https://${domain}/favicon.ico`];
    // 两个候选地址并行取、按优先顺序用，带超时不无限等
    const fetched = await Promise.all(candidates.map(async (target) => {
      try {
        const resp = await fetch(target, { redirect: "follow", cf: { cacheTtl: 86400, cacheEverything: true }, signal: AbortSignal.timeout(4000) });
        const type = bitmapIconType(resp.headers.get("content-type"));
        if (!resp.ok || !type) return null;
        const buf = await resp.arrayBuffer();
        return buf.byteLength > 0 && buf.byteLength <= 512 * 1024 ? iconResponse(buf, type, 604800) : null;
      } catch { return null; }
    }));
    const icon = fetched.find(Boolean);
    if (icon) return icon;
    return json({ ok: false, error: "没取到图标" }, 404, { "cache-control": "private, max-age=86400" }); // 失败结果缓存 1 天，别每次打开页面都重新去外部查
  }

  if (path === "/api/subscriptions" && method === "POST") {
    const { value, error } = validateSubscription(await readBody(request), today);
    if (error) return fail(error);
    const now = Date.now();
    // RETURNING 直接拿回整行，不再写完再查一次
    const { results } = await env.DB.prepare(
      `INSERT INTO subscriptions (name, category, start_date, expiry_date, cycle_months, price, currency,
        auto_renew, status, reminder_days, payment_method, notes, icon_domain, type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
    ).bind(value.name, value.category, value.start_date, value.expiry_date, value.cycle_months,
      value.price, value.currency, value.auto_renew, value.status, value.reminder_days,
      value.payment_method, value.notes, value.icon_domain, value.type, now, now).run();
    return json({ ok: true, subscription: presentSubscription(results[0], today) }, 201);
  }

  const subMatch = /^\/api\/subscriptions\/(\d+)(\/renew)?$/.exec(path);
  if (subMatch) {
    const id = +subMatch[1];
    if (method === "DELETE" && !subMatch[2]) {
      // RETURNING 判断删没删到，不用先查一次再删
      const [deleted] = await env.DB.batch([
        env.DB.prepare("DELETE FROM subscriptions WHERE id = ? RETURNING id").bind(id),
        env.DB.prepare("DELETE FROM reminder_log WHERE subscription_id = ?").bind(id),
      ]);
      if (!deleted.results.length) return fail("订阅不存在", 404);
      return json({ ok: true });
    }
    const existing = await env.DB.prepare("SELECT * FROM subscriptions WHERE id = ?").bind(id).first();
    if (!existing) return fail("订阅不存在", 404);

    if (subMatch[2] === "/renew" && method === "POST") {
      if (existing.type === "buyout") return fail("这是买断的软件，不用到期续费");
      const body = await readBody(request);
      const months = Math.min(60, Math.max(1, parseInt(body.cycle_months, 10) || existing.cycle_months));
      const base = diffDays(today, existing.expiry_date) >= 0 ? existing.expiry_date : today;
      const newExpiry = addMonths(base, months);
      // 续费价格走和添加/编辑同款校验：负数/非数字/超大都拒绝
      let price = existing.price;
      if (body.price !== undefined) {
        const parsed = parsePrice(body.price, normalizeCurrency(existing.currency));
        if (parsed.error) return fail(parsed.error);
        price = parsed.price;
      }
      // 开始日一并更新为本周期起点（原到期日或今天取较晚者），进度条才不会越续越满；
      // 代价是不再保留最初订阅日，编辑表单里的开始日即本周期开始日
      const { results } = await env.DB.prepare("UPDATE subscriptions SET start_date = ?, expiry_date = ?, cycle_months = ?, price = ?, status = 'active', updated_at = ? WHERE id = ? RETURNING *")
        .bind(base, newExpiry, months, price, Date.now(), id).run();
      return json({ ok: true, subscription: presentSubscription(results[0], today) });
    }

    if (method === "PUT") {
      // 买断没有停订概念：明确报错，不静默无效（除非同一次请求把类型也改成订阅）
      const putBody = await readBody(request);
      if (existing.type === "buyout" && putBody.type !== "subscription" && putBody.status === "cancelled") {
        return fail("买断的软件不用停订，不想留着可以直接删除");
      }
      // 部分更新：以数据库现有记录为底，只合并请求里传的字段（停订/恢复只传 status，
      // 旧页面不会把别处的新改动覆盖回去）；校验对合并后的完整记录做
      const body = putBody;
      const merged = { ...existing };
      for (const key of ["name", "category", "start_date", "expiry_date", "cycle_months", "price",
        "currency", "auto_renew", "status", "reminder_days", "payment_method", "notes", "icon_domain", "type"]) {
        if (body[key] !== undefined) merged[key] = body[key];
      }
      const { value, error } = validateSubscription(merged, today);
      if (error) return fail(error);
      const { results } = await env.DB.prepare(
        `UPDATE subscriptions SET name = ?, category = ?, start_date = ?, expiry_date = ?, cycle_months = ?,
          price = ?, currency = ?, auto_renew = ?, status = ?, reminder_days = ?, payment_method = ?,
          notes = ?, icon_domain = ?, type = ?, updated_at = ? WHERE id = ? RETURNING *`
      ).bind(value.name, value.category, value.start_date, value.expiry_date, value.cycle_months,
        value.price, value.currency, value.auto_renew, value.status, value.reminder_days,
        value.payment_method, value.notes, value.icon_domain, value.type, Date.now(), id).run();
      return json({ ok: true, subscription: presentSubscription(results[0], today) });
    }
  }

  if (path === "/api/settings" && method === "GET") {
    const config = await getNotifyConfig(env);
    const masked = { channel: config.channel || "none", notify_time: normalizeNotifyTime(config.notify_time) || "09:00" };
    for (const key of ["sendkey", "token", "wecom_webhook", "webhook", "bot_token", "chat_id"]) {
      masked[`has_${key}`] = !!config[key];
    }
    return json({ ok: true, notify: masked });
  }

  if (path === "/api/settings" && method === "POST") {
    const body = await readBody(request);
    // channel 必须明确传：空对象/缺字段不许把已存渠道悄悄改成「不提醒」
    if (body.channel === undefined) return fail("提醒渠道不对");
    const channel = String(body.channel);
    if (!["none", "serverchan", "pushplus", "wecom", "telegram", "webhook"].includes(channel)) {
      return fail("提醒渠道不对");
    }
    // 密钥只收字符串/数字：传对象等直接 400，不存成 "[object Object]"
    for (const key of ["sendkey", "token", "wecom_webhook", "webhook", "bot_token", "chat_id"]) {
      if (body[key] !== undefined && body[key] !== null
          && typeof body[key] !== "string" && typeof body[key] !== "number") {
        return fail("提醒渠道配置格式不对，请检查填写内容");
      }
    }
    for (const key of ["wecom_webhook", "webhook"]) {
      if (typeof body[key] === "string" && body[key].trim()) {
        let u;
        try { u = new URL(body[key].trim()); } catch { return fail("Webhook 地址格式不对，应以 https:// 开头"); }
        const local = ["localhost", "127.0.0.1"].includes(u.hostname);
        if (u.protocol !== "https:" && !local) return fail("Webhook 地址应以 https:// 开头");
      }
    }
    if (body.notify_time !== undefined && !normalizeNotifyTime(body.notify_time)) {
      return fail("推送时间请填整 5 分钟，如 09:00、20:30");
    }
    const current = await getNotifyConfig(env);
    const next = { ...current, channel };
    if (body.notify_time !== undefined) next.notify_time = normalizeNotifyTime(body.notify_time);
    // 留空 = 不修改；传 null = 明确清除已保存的密钥/地址（所有渠道一致）
    for (const key of ["sendkey", "token", "wecom_webhook", "webhook", "bot_token", "chat_id"]) {
      if (body[key] === null) delete next[key];
      else if (body[key] !== undefined && String(body[key]).trim() !== "") next[key] = String(body[key]).trim();
    }
    await setSetting(env, "notify_config", JSON.stringify(next));
    return json({ ok: true });
  }

  if (path === "/api/settings/test-notify" && method === "POST") {
    const config = await getNotifyConfig(env);
    const result = await sendNotification(config, "Billory 测试提醒", "如果你收到这条消息，说明到期提醒已经配置好了。");
    return result.ok ? json({ ok: true, message: "测试提醒已发送" }) : fail(result.error, 502);
  }

  if (path === "/api/reminders/run" && method === "POST") {
    const result = await runReminders(env);
    return result.ok ? json(result) : fail(result.error, 502);
  }

  if (path === "/api/password" && method === "POST") {
    const { current_password, new_password } = await readBody(request);
    const stored = await getSetting(env, "password_hash");
    if (!(await verifyPassword(String(current_password || ""), stored))) return fail("当前密码不对", 401);
    if (!new_password || String(new_password).length < 6) return fail("新密码至少 6 位");
    await setSetting(env, "password_hash", await hashPassword(String(new_password)));
    await env.DB.prepare("DELETE FROM sessions").run();
    const cookie = await createSession(env, request);
    return json({ ok: true }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/import" && method === "POST") {
    const body = await readBody(request);
    const list = Array.isArray(body.subscriptions) ? body.subscriptions : null;
    if (!list) return fail("导入文件格式不对");
    const { results: existing } = await env.DB.prepare(
      "SELECT name, start_date, expiry_date, price, currency, cycle_months, status, type FROM subscriptions"
    ).all();
    const keyOf = (v) => [v.name, v.start_date, v.expiry_date, v.price, normalizeCurrency(v.currency), v.cycle_months, v.status, v.type || "subscription"].join("|");
    // 按出现次数比对，不按「见过没有」：备份里同键有 N 条、库里已有 M 条，只补 N-M 条。
    // 两条同名同价仅备注不同的（两个 iCloud 账号）能完整恢复，同一份备份导两次也不翻倍。
    const existingCounts = new Map();
    for (const row of existing) existingCounts.set(keyOf(row), (existingCounts.get(keyOf(row)) || 0) + 1);
    let imported = 0, skipped = 0, duplicates = 0;
    const overLimit = Math.max(0, list.length - 1000); // 超上限的如实报告，不静默消失
    const statements = [];
    for (const item of list.slice(0, 1000)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) { skipped++; continue; }
      const { value, error } = validateSubscription(item, today);
      if (error) { skipped++; continue; }
      const key = keyOf(value);
      const already = existingCounts.get(key) || 0;
      if (already > 0) { existingCounts.set(key, already - 1); duplicates++; continue; }
      const now = Date.now();
      statements.push(env.DB.prepare(
        `INSERT INTO subscriptions (name, category, start_date, expiry_date, cycle_months, price, currency,
          auto_renew, status, reminder_days, payment_method, notes, icon_domain, type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(value.name, value.category, value.start_date, value.expiry_date, value.cycle_months,
        value.price, value.currency, value.auto_renew, value.status, value.reminder_days,
        value.payment_method, value.notes, value.icon_domain, value.type, now, now));
      imported++;
    }
    for (let i = 0; i < statements.length; i += 100) {
      await env.DB.batch(statements.slice(i, i + 100));
    }
    return json({ ok: true, imported, skipped, duplicates, over_limit: overLimit });
  }

  return fail("接口不存在", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // http 一律跳 https（308 保方法，页面和 API 都跳）：绑了自定义域名没开
    // Always Use HTTPS 时，http 也能打开登录，密码和 Cookie 会明文过网。
    // localhost 本地开发不跳。跳过去之后登录 Cookie 自然带 Secure。
    if (url.protocol === "http:" && !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 308);
    }
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        return fail(`服务器出错：${err.message}`, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env, { scheduled: true }));
  },
};
