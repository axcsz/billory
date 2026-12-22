import { addMonths, addDays, diffDays, periodMonths, normalizeCurrency, isSupportedCurrency, CURRENCY_SYMBOLS } from "../public/logic.js";
export { addMonths, diffDays, periodMonths, normalizeCurrency };

const NOTIFY_KEYS = ["sendkey", "token", "wecom_webhook", "webhook", "bot_token", "chat_id", "bark_key", "bark_server"];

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
    anchor_day INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subscription_id INTEGER NOT NULL,
    expiry_date TEXT NOT NULL,
    days_left INTEGER NOT NULL,
    sent_date TEXT NOT NULL,
    claimed_at INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 1,
    UNIQUE(subscription_id, expiry_date, days_left)
  )`,
];

// 数据库结构版本；改表结构时递增，老库自动迁移。
const SCHEMA_VERSION = "3";
// 热 isolate 跳过迁移；env.DB 跨请求不保证是同一对象，不能按它缓存。
let schemaReady = false;
export function resetSchemaCacheForTests() { schemaReady = false; }
async function ensureSchema(env) {
  if (schemaReady) return;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'schema_version'").first();
    if (row && row.value === SCHEMA_VERSION) { schemaReady = true; return; }
  } catch (err) {
    // 新库尚无 settings 表时继续建表，其他错误抛出。
    if (!/no such table/i.test(err.message || "")) throw err;
  }
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
  // 补列只忽略“列已存在”，其他错误抛出，避免误写迁移完成标记。
  const addColumn = async (sql) => {
    try { await env.DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column/i.test(err.message || "")) throw err; }
  };
  await addColumn("ALTER TABLE subscriptions ADD COLUMN icon_domain TEXT NOT NULL DEFAULT ''");
  await addColumn("ALTER TABLE subscriptions ADD COLUMN type TEXT NOT NULL DEFAULT 'subscription'");
  // anchor_day 保存续费锚点，避免月末日期漂移。
  await addColumn("ALTER TABLE subscriptions ADD COLUMN anchor_day INTEGER NOT NULL DEFAULT 0");
  // deleted_at 用于软删除和撤销恢复。
  await addColumn("ALTER TABLE subscriptions ADD COLUMN deleted_at INTEGER");
  // claimed_at/sent 用于回收未确认的提醒占位。
  await addColumn("ALTER TABLE reminder_log ADD COLUMN claimed_at INTEGER NOT NULL DEFAULT 0");
  await addColumn("ALTER TABLE reminder_log ADD COLUMN sent INTEGER NOT NULL DEFAULT 1");
  await env.DB.batch([
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time ON login_attempts (ip, attempted_at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_login_attempts_time ON login_attempts (attempted_at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_subscriptions_status_expiry ON subscriptions (status, type, expiry_date)"),
    env.DB.prepare("UPDATE subscriptions SET anchor_day = CAST(substr(expiry_date, 9, 2) AS INTEGER) WHERE anchor_day = 0 AND type = 'subscription'"),
  ]);
  // 将旧币种符号迁移为币种代码。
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
  // 必需列齐全后才写迁移完成标记。
  const cols = await env.DB.prepare("PRAGMA table_info(subscriptions)").all();
  const names = new Set(cols.results.map((c) => c.name));
  for (const required of ["icon_domain", "type", "anchor_day", "deleted_at"]) {
    if (!names.has(required)) throw new Error(`数据库迁移未完成：subscriptions 缺 ${required} 列`);
  }
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).bind(SCHEMA_VERSION).run();
  schemaReady = true;
}

export function normalizeIconDomain(input) {
  let s = String(input || "").trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").split(/[\/?#]/)[0].replace(/:\d+$/, "").replace(/\.$/, "");
  if (s.length > 100) return "";
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(s)) return "";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s) || s === "localhost" || s.endsWith(".local")) return "";
  return s;
}

export function pickAppStoreIcon(name, results) {
  const norm = (t) => String(t || "").toLowerCase().replace(/[\s\-_:：·・+＋()（）【】\[\]]/g, "");
  let target = norm(name);
  // 循环去掉会员、年卡等后缀后再匹配。
  let prev;
  do { prev = target; target = target.replace(/(会员|vip|plus|订阅|年卡|月卡)$/i, ""); } while (target && target !== prev);
  if (!target) target = norm(name);
  if (!target) return "";
  const usable = (results || []).filter((r) => r.artworkUrl100);
  // 优先完全同名，避免误用相近应用的图标。
  const exact = usable.find((r) => norm(r.trackName) === target);
  if (exact) return exact.artworkUrl100.replace("100x100bb", "256x256bb");
  for (const r of usable) {
    const track = norm(r.trackName);
    // 只接受以订阅名开头的商店结果，避免反向误配。
    if (track && track.startsWith(target)) {
      return r.artworkUrl100.replace("100x100bb", "256x256bb");
    }
  }
  return "";
}

// 图标只接受位图，避免 SVG 脚本同源执行；未知类型不透传。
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
      // sandbox 防止图标内容在本站源下执行。
      "content-security-policy": "sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}

// 常见软件优先使用已核对的商店图标。
const KNOWN_STORE_ICONS = {
  "1password": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/62/2d/24/622d2405-0125-5493-0a95-ea99ada9c60b/AppIcon-0-0-1x_U007epad-0-8-0-P3-85-220.png/256x256bb.jpg",
};
async function bitmapIconResponse(resp) {
  const type = resp.ok && bitmapIconType(resp.headers.get("content-type"));
  if (!type) return null;
  const buf = await readLimitedBytes(resp, 512 * 1024);
  return buf && buf.byteLength > 0 ? iconResponse(buf, type, 604800) : null;
}

async function fetchAppStoreIcon(name) {
  const known = KNOWN_STORE_ICONS[name.toLowerCase().replace(/\s+/g, "")];
  if (known) {
    try {
      const icon = await bitmapIconResponse(await fetch(known, { signal: AbortSignal.timeout(6000) }));
      if (icon) return icon;
    } catch {}
  }
  // 并行查询中国区和美区，优先中国区结果；请求均设超时。
  const countries = ["CN", "US"];
  const cleaned = name.replace(/(会员|plus|pro|高级版|专业版|付费版|订阅|vip|svip|premium)$/i, "").trim();
  const terms = [...new Set([name, cleaned].filter(Boolean))];
  const searches = await Promise.all(countries.flatMap((country) => terms.map(async (term) => {
    try {
      const api = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=software&country=${country}&limit=10`;
      const resp = await fetch(api, { headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" }, signal: AbortSignal.timeout(6000) });
      if (!resp.ok) return "";
      const data = await resp.json();
      return pickAppStoreIcon(term, data.results);
    } catch { return ""; }
  })));
  // 只接受苹果图片域名；并行下载，按搜索优先级取第一个成功的，不串行等超时。
  const iconUrls = [...new Set(searches)].filter((iconUrl) => {
    try { return new URL(iconUrl).hostname.endsWith(".mzstatic.com"); } catch { return false; }
  });
  const icons = await Promise.all(iconUrls.map(async (iconUrl) => {
    try {
      return await bitmapIconResponse(await fetch(iconUrl, {
        cf: { cacheTtl: 604800, cacheEverything: true }, signal: AbortSignal.timeout(4000),
      }));
    } catch { return null; }
  }));
  return icons.find(Boolean) || null;
}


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

// 校验每日推送时间（北京时间，5 分钟一档）。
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
  // 到点后 1 小时内可发送，跨午夜窗口不截断。
  return ((cur - start + 1440) % 1440) < 60;
}

export function parseReminderDays(str) {
  const days = String(str ?? "7,3,1,0")
    .split(/[,，\s]+/).map((s) => parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 365);
  return [...new Set(days)].sort((a, b) => b - a);
}

function json(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  for (const [key, value] of Object.entries(extraHeaders)) {
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
    else headers.set(key, value);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function fail(message, status = 400) {
  return json({ ok: false, error: message }, status);
}

async function readLimitedBytes(res, limit) {
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > limit) return null;
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
  } catch { return null; }
  const buf = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) { buf.set(c, offset); offset += c.byteLength; }
  return buf;
}

async function readLimitedText(res, limit) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > limit) {
        // 截断到 limit，保留长度供调用方判断超限。
        chunks.push(value.slice(0, limit - size));
        await reader.cancel().catch(() => {});
        break;
      }
      size += value.byteLength;
      chunks.push(value);
    }
  } catch {}
  const buf = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) { buf.set(c, offset); offset += c.byteLength; }
  return new TextDecoder().decode(buf);
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHex(bytes) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return bytesToHex(arr);
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(buf));
}

// PBKDF2 密码哈希（Workers 迭代上限 100000）；兼容旧 SHA-256 格式。
const PBKDF2_ITERATIONS = 100000;

async function pbkdf2Hex(password, saltHex, iterations) {
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256
  );
  return bytesToHex(new Uint8Array(bits));
}

export async function hashPassword(password) {
  const salt = randomHex(16);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt}$${await pbkdf2Hex(password, salt, PBKDF2_ITERATIONS)}`;
}

// 常量时间比较哈希，避免时序泄露。
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyPassword(password, stored) {
  if (!stored || typeof stored !== "string") return false;
  if (stored.startsWith("pbkdf2$")) {
    const [, iter, salt, hash] = stored.split("$");
    const iterations = parseInt(iter, 10);
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000000) return false;
    if (!/^[0-9a-f]+$/i.test(salt || "") || salt.length % 2 || !/^[0-9a-f]{64}$/i.test(hash || "")) return false;
    return timingSafeEqual(await pbkdf2Hex(password, salt, iterations), hash.toLowerCase());
  }
  if (!stored.includes(":")) return false;
  const [salt, hash] = stored.split(":");
  if (!salt || !/^[0-9a-f]{64}$/i.test(hash || "")) return false;
  return timingSafeEqual(await sha256Hex(salt + ":" + password), hash.toLowerCase());
}

function passwordHashNeedsUpgrade(stored) {
  if (!stored?.startsWith("pbkdf2$")) return true;
  return parseInt(stored.split("$")[1], 10) < PBKDF2_ITERATIONS;
}

async function getSetting(env, key) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? row.value : null;
}

// 带旧值校验写入（CAS），避免并发覆盖。
async function setSettingCAS(env, key, oldValue, newValue) {
  const stmt = oldValue === null
    ? env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(key, newValue)
    : env.DB.prepare("UPDATE settings SET value = ? WHERE key = ? AND value = ?").bind(newValue, key, oldValue);
  const result = await stmt.run();
  return result.meta.changes > 0;
}

function parseCookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) {
      const key = part.slice(0, i).trim();
      if (key in out) continue; // 同名取第一个，防后面塞的同名 cookie 覆盖
      const raw = part.slice(i + 1).trim();
      try { out[key] = decodeURIComponent(raw); }
      catch { out[key] = raw; }
    }
  }
  return out;
}

// 限速键：IPv6 按 /64，IPv4 按完整地址。压缩写法先展开补齐八组再取前四组，
// 否则 2001:db8::1 与 2001:db8::2 会算成两个键，同一 /64 可换地址绕限速。
function rateLimitKey(request) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (!ip.includes(":")) return ip;
  let addr = ip.toLowerCase().split("%")[0];
  if (addr.includes(".")) {
    // IPv4 嵌入写法（如 ::ffff:1.2.3.4）末段占两组，先换算成十六进制组。
    const cut = addr.lastIndexOf(":");
    const v4 = addr.slice(cut + 1).split(".").map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return ip;
    addr = addr.slice(0, cut + 1)
      + ((v4[0] << 8) | v4[1]).toString(16) + ":" + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = addr.split("::");
  if (halves.length > 2) return ip;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (head.length + tail.length > 8) return ip;
  const groups = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip;
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

// HTTPS 使用 __Host- 会话 Cookie，防兄弟子域名覆盖；读取兼容旧名。
function sessionToken(request) {
  const cookies = parseCookies(request);
  return cookies["__Host-session"] || cookies.session || "";
}
function isHttps(request) {
  return new URL(request.url).protocol === "https:";
}
function sessionCookieName(request) {
  return isHttps(request) ? "__Host-session" : "session";
}

async function prepareSession(env, request) {
  const token = randomHex(32);
  const expires = Date.now() + 30 * 86400000;
  // 会话表只存令牌哈希，数据库泄露也不能直接登录。
  const tokenHash = await sha256Hex(token);
  const statements = [
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO sessions (token, expires_at) VALUES (?, ?)").bind(tokenHash, expires),
  ];
  const secure = isHttps(request) ? "; Secure" : "";
  return { statements, tokenHash, expires, cookie: `${sessionCookieName(request)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}` };
}

async function createSession(env, request) {
  const { statements, cookie } = await prepareSession(env, request);
  await env.DB.batch(statements);
  return cookie;
}

async function isAuthed(env, request) {
  const token = sessionToken(request);
  if (!token) return false;
  const row = await env.DB.prepare("SELECT expires_at FROM sessions WHERE token = ?").bind(await sha256Hex(token)).first();
  return !!row && row.expires_at > Date.now();
}

// 格式化带币种符号的金额；日元不显示小数。
export function formatPrice(currency, amount) {
  const code = normalizeCurrency(currency);
  const n = Number(amount) || 0;
  const text = n.toLocaleString("zh-CN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: code === "JPY" ? 0 : 2,
  });
  return CURRENCY_SYMBOLS[code] + text;
}

// 校验价格：未传或空字符串按 0，非法或负数报错；日元上限放宽并取整。
function parsePrice(raw, currency) {
  if (raw === undefined || raw === "") return { price: 0 };
  let n;
  if (typeof raw === "number") n = raw;
  else if (typeof raw === "string" && /^-?(\d+\.?\d*|\.\d+)$/.test(raw.trim())) n = Number(raw.trim());
  else return { error: "价格填错了，填数字，如 25 或 15.99" };
  if (n < 0) return { error: "价格不能是负数" };
  const limit = currency === "JPY" ? 100000000 : 1000000;
  if (!Number.isFinite(n) || n > limit) return { error: "价格太大了" };
  return { price: currency === "JPY" ? Math.round(n) : Math.round(n * 100) / 100 };
}

// 校验提醒天数：空值表示不提醒，无法识别的值报错。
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

// 文本字段只接受字符串和数字，其他类型返回 null。
function textField(raw) {
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  return null;
}
function validYear(dateStr) {
  const y = Number(dateStr.slice(0, 4));
  return y >= 2000 && y <= 2100;
}

function parseCycleMonths(raw) {
  const months = typeof raw === "number" ? raw
    : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  return Number.isInteger(months) && months >= 1 && months <= 60 ? months : 0;
}

export function validateSubscription(input, today) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "订阅数据格式不对" };
  const nameRaw = textField(input.name);
  if (nameRaw === null) return { error: "软件名字格式不对" };
  const name = nameRaw.trim();
  if (!name) return { error: "软件名字不能为空" };
  // type/status 传入时必须合法，避免静默改变订阅状态。
  if (input.type !== undefined && !["subscription", "buyout"].includes(input.type)) {
    return { error: "订阅类型不对" };
  }
  if (input.status !== undefined && !["active", "cancelled"].includes(input.status)) {
    return { error: "订阅状态不对" };
  }
  const type = input.type === "buyout" ? "buyout" : "subscription";
  const startRaw = textField(input.start_date);
  const start = startRaw === null ? "" : (startRaw || today);
  if (!parseDate(start) || !validYear(start)) return { error: type === "buyout" ? "购买日期格式不对，应该是 YYYY-MM-DD" : "开始日期格式不对，应该是 YYYY-MM-DD" };
  // 买断的 expiry_date 用购买日占位，以兼容 NOT NULL 列。
  const expiryRaw = textField(input.expiry_date);
  const expiry = type === "buyout" ? start : (expiryRaw === null ? "" : expiryRaw);
  if (type === "subscription") {
    if (!parseDate(expiry) || !validYear(expiry)) return { error: "到期日期格式不对，应该是 YYYY-MM-DD" };
    if (expiry < start) return { error: "到期日不能比开始日早" };
  }
  let cycle = 1;
  if (type === "subscription" && input.cycle_months !== undefined) {
    cycle = parseCycleMonths(input.cycle_months);
    if (!cycle) return { error: "订阅时长不对，应该是 1 到 60 个月" };
  }
  if (!isSupportedCurrency(input.currency)) return { error: "币种不支持，只支持人民币/美元/欧元/英镑/日元/港币/台币" };
  const currency = normalizeCurrency(input.currency);
  const { price, error: priceError } = parsePrice(input.price, currency);
  if (priceError) return { error: priceError };
  // 提醒天数未传用默认值，清空表示不提醒。
  let reminderDays = "";
  if (type === "subscription") {
    if (input.reminder_days === undefined) reminderDays = "7,3,1,0";
    else {
      const parsed = parseReminderDaysStrict(input.reminder_days);
      if (parsed.error) return { error: "提醒天数填错了，照 7,3,1,0 这样填（0 到 365），留空就不提醒" };
      reminderDays = parsed.days.join(",");
    }
  }
  const iconDomainText = textField(input.icon_domain);
  const iconDomainRaw = iconDomainText === null ? null : iconDomainText.trim();
  const iconDomain = iconDomainRaw ? normalizeIconDomain(iconDomainRaw) : "";
  if (iconDomainRaw === null || (iconDomainRaw && !iconDomain)) {
    return { error: "官网域名格式不对，填 iqiyi.com 这样的，或留空" };
  }
  const status = input.status === "cancelled" ? "cancelled" : "active";
  const category = textField(input.category);
  const paymentMethod = textField(input.payment_method);
  const notes = textField(input.notes);
  if (category === null || paymentMethod === null || notes === null) return { error: "分类/支付方式/备注格式不对" };
  // 保留合法续费锚点，否则按到期日生成。
  const anchorDay = type === "buyout" ? 0
    : Number.isInteger(input.anchor_day) && input.anchor_day >= 1 && input.anchor_day <= 31
      ? input.anchor_day : Number(expiry.slice(8, 10));
  return {
    value: {
      name: [...name].slice(0, 100).join(""),
      category: category.trim().slice(0, 50),
      start_date: start,
      expiry_date: expiry,
      cycle_months: cycle,
      price,
      currency,
      // auto_renew 只认 true 和 1。
      auto_renew: type === "buyout" ? 0 : (input.auto_renew === true || input.auto_renew === 1 ? 1 : 0),
      status: type === "buyout" ? "active" : status,
      type,
      reminder_days: reminderDays,
      payment_method: paymentMethod.trim().slice(0, 50),
      notes: notes.trim().slice(0, 500),
      anchor_day: anchorDay,
      icon_domain: iconDomain,
    },
  };
}

export function presentSubscription(row, today) {
  const buyout = row.type === "buyout";
  const { deleted_at, ...rest } = row;
  const months = buyout ? 0 : periodMonths(row.start_date, row.expiry_date);
  const monthlyCost = buyout ? 0 : months > 0 ? +(row.price / months).toFixed(2) : row.price;
  return {
    ...rest,
    currency: normalizeCurrency(row.currency),
    type: buyout ? "buyout" : "subscription",
    auto_renew: !!row.auto_renew,
    // 买断不返回到期日和剩余天数，月均花费记 0。
    expiry_date: buyout ? null : row.expiry_date,
    days_left: buyout ? null : diffDays(today, row.expiry_date),
    // 月均按开始日到到期日的实际跨度计算。
    monthly_cost: monthlyCost,
  };
}

// 通知配置在设置 NOTIFY_ENCRYPTION_KEY 时用 AES-GCM 加密；未设置则明文存储，密钥只放 Worker Secret。
const NOTIFY_ENC_PREFIX = "enc:v1:";
async function notifyCryptoKey(env) {
  const secret = env.NOTIFY_ENCRYPTION_KEY;
  if (!secret) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(secret)));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64encode = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const b64decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
async function encodeNotifyConfig(env, config) {
  const key = await notifyCryptoKey(env);
  if (!key) return JSON.stringify(config);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(config)));
  return NOTIFY_ENC_PREFIX + b64encode(iv) + "." + b64encode(cipher);
}
async function decodeNotifyConfig(env, raw) {
  if (!raw.startsWith(NOTIFY_ENC_PREFIX)) return raw;
  const key = await notifyCryptoKey(env);
  if (!key) throw new Error("通知配置是加密存储的，但 NOTIFY_ENCRYPTION_KEY 没配或已丢失，无法读取。请恢复该密钥，或重新保存提醒设置覆盖。");
  const [ivPart, cipherPart] = raw.slice(NOTIFY_ENC_PREFIX.length).split(".");
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b64decode(ivPart) }, key, b64decode(cipherPart));
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error("通知配置解密失败（NOTIFY_ENCRYPTION_KEY 不对或数据损坏）。请恢复正确密钥，或重新保存提醒设置覆盖。");
  }
}

// 读取通知配置并返回原值供 CAS；配置损坏时报错，避免停发提醒或覆盖密钥。
// 迁移写回 CAS 失败时重读重试，最多 3 次，不无界递归。
async function getNotifyConfig(env) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await getNotifyConfigOnce(env);
    if (result) return result;
  }
  throw new Error("提醒配置刚在别处被改过，刷新后重试");
}

async function getNotifyConfigOnce(env) {
  const raw = await getSetting(env, "notify_config");
  if (!raw) return { config: { channel: "none" }, raw: null };
  let config;
  try {
    config = JSON.parse(await decodeNotifyConfig(env, raw));
  } catch (err) {
    if (err.message?.includes("NOTIFY_ENCRYPTION_KEY")) throw err;
    throw new Error("提醒配置损坏，读不出来。为防覆盖密钥，已拒绝操作。检查数据库，或重新保存提醒设置。");
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("提醒配置损坏，读不出来。为防覆盖密钥，已拒绝操作。检查数据库，或重新保存提醒设置。");
  }
  // 已配置加密钥匙时，将明文通知配置加密写回。
  if (!raw.startsWith(NOTIFY_ENC_PREFIX) && env.NOTIFY_ENCRYPTION_KEY) {
    const encoded = await encodeNotifyConfig(env, config);
    if (await setSettingCAS(env, "notify_config", raw, encoded)) return { config, raw: encoded };
    return null; // CAS 失败：外层有界重读
  }
  // 迁移旧 webhook 字段：企业微信地址改存 wecom_webhook，写回用 CAS 防覆盖。
  if (config.webhook && !config.wecom_webhook) {
    let host = "";
    try { host = new URL(config.webhook).hostname; } catch {}
    if (host === "qyapi.weixin.qq.com" || config.channel === "wecom") {
      config.wecom_webhook = config.webhook;
      delete config.webhook;
      const encoded = await encodeNotifyConfig(env, config);
      if (await setSettingCAS(env, "notify_config", raw, encoded)) return { config, raw: encoded };
      return null; // CAS 失败：外层有界重读
    }
  }
  return { config, raw };
}

export async function sendNotification(config, title, body) {
  const channel = config?.channel || "none";
  if (channel === "none") return { ok: false, error: "还没配置提醒渠道" };
  try {
    return await sendNotificationInner(config, title, body);
  } catch {
    return { ok: false, error: "推送失败：连不上提醒服务，检查渠道配置和网络后再试" };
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
    res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(config.bot_token).replace(/%3A/g, ":")}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: config.chat_id, text: `${title}\n${body}` }),
      signal,
    });
  } else if (channel === "bark") {
    if (!config.bark_key) return { ok: false, error: "Bark Key 没填" };
    const server = (config.bark_server || "https://api.day.app").replace(/\/+$/, "");
    res = await fetch(`${server}/push`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_key: config.bark_key, title, body, group: "Billory" }),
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

  const text = await readLimitedText(res, 8192);
  if (!res.ok) return { ok: false, error: `推送失败（HTTP ${res.status}）：${text.slice(0, 200)}` };
  // 通用 webhook 没有统一成功标志，2xx 就算送达；已知渠道必须 JSON 且成功标志命中，
  // 否则反代错误页之类的 200 会被误判成功，提醒标记已发后丢失。
  if (channel === "webhook") return { ok: true };
  let data = null;
  try { data = JSON.parse(text); } catch { /* 下面统一按失败处理 */ }
  if (!data || typeof data !== "object") {
    return { ok: false, error: `推送失败：渠道返回的不是 JSON：${text.slice(0, 200)}` };
  }
  if (channel === "telegram" && data.ok !== true) {
    return { ok: false, error: `Telegram 推送失败：${data.description || text.slice(0, 200)}` };
  }
  if (channel === "pushplus" && data.code !== 200) return { ok: false, error: `PushPlus 推送失败：${data.msg || text.slice(0, 200)}` };
  if (channel === "serverchan" && data.code !== 0) return { ok: false, error: `Server酱推送失败：${data.message || text.slice(0, 200)}` };
  if (channel === "wecom" && data.errcode !== 0) return { ok: false, error: `企业微信推送失败：${data.errmsg || text.slice(0, 200)}` };
  if (channel === "bark" && data.code !== 200) return { ok: false, error: `Bark 推送失败：${data.message || text.slice(0, 200)}` };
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

// 判断订阅今天是否该提醒，并返回剩余天数和提醒档位；错过时按最近档位补发且每档只发一次。
export function reminderDue(sub, today) {
  if (sub.type === "buyout" || sub.status !== "active") return null;
  const daysLeft = diffDays(today, sub.expiry_date);
  if (!Number.isFinite(daysLeft)) return null;
  // 已过期只认 0 档，不越过用户设置的档位。
  if (daysLeft < 0) {
    return parseReminderDays(sub.reminder_days).includes(0) ? { daysLeft, tier: 0 } : null;
  }
  const tiers = parseReminderDays(sub.reminder_days).filter((t) => t >= daysLeft);
  if (!tiers.length) return null;
  return { daysLeft, tier: Math.min(...tiers) };
}

export async function runReminders(env, { scheduled = false, now = new Date() } = {}) {
  await ensureSchema(env);
  const timezone = env.TIMEZONE || "Asia/Shanghai";
  const today = todayInTimezone(timezone, now);
  const selectSubs = () => env.DB.prepare(
    "SELECT * FROM subscriptions WHERE deleted_at IS NULL AND status = 'active' AND type = 'subscription' ORDER BY expiry_date ASC"
  ).all();
  let config, results;
  if (scheduled) {
    // 定时检查先判断推送时间，未到点不查订阅。
    ({ config } = await getNotifyConfig(env));
    if (!config.channel || config.channel === "none") {
      return { ok: false, sent: 0, error: "还没配置提醒渠道" };
    }
    if (!isNotifyTimeDue(now, timezone, config.notify_time)) {
      return { ok: true, sent: 0, message: "还没到设定的推送时间" };
    }
    await env.DB.batch([
      env.DB.prepare("DELETE FROM reminder_log WHERE sent = 1 AND sent_date < date(?, '-365 days')").bind(today),
      env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?").bind(now.getTime() - 15 * 60000),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now.getTime()),
      // 软删除保留 30 天供撤销恢复，过期真删，不无限期留备注等内容。
      env.DB.prepare("DELETE FROM subscriptions WHERE deleted_at IS NOT NULL AND deleted_at < ?").bind(now.getTime() - 30 * 86400000),
    ]).catch((err) => console.error(JSON.stringify({ event: "cleanup_failed", error: err.message })));
    ({ results } = await selectSubs());
  } else {
    // 手动检查并行读取配置和订阅；渠道未配好时不占位，避免吞掉提醒。
    let subs;
    [{ config }, subs] = await Promise.all([getNotifyConfig(env), selectSubs()]);
    results = subs.results;
    if (!config.channel || config.channel === "none") {
      return { ok: false, sent: 0, error: "还没配置提醒渠道" };
    }
  }
  // 释放超过 15 分钟未确认的提醒占位，允许重发。
  await env.DB.prepare("DELETE FROM reminder_log WHERE sent = 0 AND claimed_at > 0 AND claimed_at < ?")
    .bind(now.getTime() - 15 * 60000).run();

  const candidates = [];
  for (const sub of results) {
    const hit = reminderDue(sub, today);
    if (hit) candidates.push({ sub, daysLeft: hit.daysLeft, tier: hit.tier });
  }
  // 发送前批量占位，防止定时与手动检查重复推送。
  const claims = candidates.length
    ? await env.DB.batch(candidates.map(({ sub, tier }) => env.DB.prepare(
        "INSERT OR IGNORE INTO reminder_log (subscription_id, expiry_date, days_left, sent_date, claimed_at, sent) VALUES (?, ?, ?, ?, ?, 0)"
      ).bind(sub.id, sub.expiry_date, tier, today, now.getTime())))
    : [];
  const due = candidates.filter((_, i) => claims[i].meta.changes > 0);
  if (!due.length) return { ok: true, sent: 0, message: "今天没有要提醒的订阅" };

  // 按渠道长度上限分片发送，不拆单条提醒。
  const title = `订阅到期提醒（${due.length} 个）`;
  const limits = { wecom: 2048, telegram: 4096, bark: 4000, serverchan: 8000, pushplus: 8000, webhook: 16000 };
  const limit = limits[config.channel] || 4000;
  // 企业微信与 Bark 的上限按字节算（中文一字三字节），其余渠道按字符。
  const measure = config.channel === "wecom" || config.channel === "bark"
    ? (s) => new TextEncoder().encode(s).length
    : (s) => s.length;
  const overhead = measure(`${title}（第 99/99 条）\n`);
  const chunks = [];
  let chunk = [], chunkSize = overhead;
  for (const item of due) {
    const line = reminderLine(item.sub, item.daysLeft);
    const lineSize = measure(line) + 1;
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
  const sentItems = [];
  let firstError = "";
  for (let i = 0; i < chunks.length; i++) {
    const part = chunks[i];
    const partTitle = chunks.length > 1 ? `${title}（第 ${i + 1}/${chunks.length} 条）` : title;
    const result = await sendNotification(config, partTitle, part.map((p) => p.line).join("\n"));
    if (result.ok) { sent += part.length; sentItems.push(...part); }
    else { failedItems.push(...part); firstError = firstError || result.error; }
  }
  if (sentItems.length) {
    // 只动自己占的那行：超时被回收重发后，旧运行不能标记或删掉新运行的记录。
    await env.DB.batch(sentItems.map(({ sub, tier }) =>
      env.DB.prepare("UPDATE reminder_log SET sent = 1 WHERE subscription_id = ? AND expiry_date = ? AND days_left = ? AND claimed_at = ? AND sent = 0")
        .bind(sub.id, sub.expiry_date, tier, now.getTime())));
  }
  if (failedItems.length) {
    await env.DB.batch(failedItems.map(({ sub, tier }) =>
      env.DB.prepare("DELETE FROM reminder_log WHERE subscription_id = ? AND expiry_date = ? AND days_left = ? AND claimed_at = ? AND sent = 0")
        .bind(sub.id, sub.expiry_date, tier, now.getTime())));
    return {
      ok: false, sent,
      error: sent ? `${firstError}（已发送 ${sent} 个，${failedItems.length} 个没发出去，下次检查会重试）` : firstError,
    };
  }
  return { ok: true, sent, message: `已发送 ${sent} 个订阅的到期提醒` };
}

// 记录密码尝试并读取当前哈希，限制并行猜测。
// 先只读计数：已超限直接返回不写库，免得洪泛请求反复打 D1 写；
// 未超限才记录本次，并行猜测仍由记录后的计数拦住。
async function recordPasswordAttempt(env, ip) {
  const since = Date.now() - 15 * 60000;
  const [preCount, preStored] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND attempted_at > ?").bind(ip, since),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'password_hash'"),
  ]);
  if (preCount.results[0].c >= 10) {
    return { count: preCount.results[0].c + 1, stored: preStored.results[0]?.value };
  }
  const [, , countRes, storedRes] = await env.DB.batch([
    env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?").bind(since),
    env.DB.prepare("INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)").bind(ip, Date.now()),
    env.DB.prepare("SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND attempted_at > ?").bind(ip, since),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'password_hash'"),
  ]);
  return { count: countRes.results[0].c, stored: storedRes.results[0]?.value };
}

// 假 Cookie 负缓存：同一假令牌 60 秒内不再查库，免得未认证请求反复触发全表查。
const badSessionTokens = new Map();

// 并行校验登录和查数据，未登录不返回数据。
async function authedQuery(env, request, sql) {
  const token = sessionToken(request);
  // 会话令牌是 32 字节随机数的十六进制，格式不对的不查库。
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const badUntil = badSessionTokens.get(tokenHash);
  if (badUntil && badUntil > Date.now()) return null;
  const [session, { results }] = await Promise.all([
    env.DB.prepare("SELECT expires_at FROM sessions WHERE token = ?").bind(tokenHash).first(),
    env.DB.prepare(sql).all(),
  ]);
  if (!session || session.expires_at <= Date.now()) {
    if (badSessionTokens.size > 1000) badSessionTokens.clear();
    badSessionTokens.set(tokenHash, Date.now() + 60000);
    return null;
  }
  return results;
}

async function fetchIcon(url) {
  // 图标优先取 App Store，查不到再取官网 favicon。
  const name = String(url.searchParams.get("name") || "").trim().slice(0, 100);
  if (name) {
    const fromStore = await fetchAppStoreIcon(name);
    if (fromStore) return fromStore;
  }
  const domain = normalizeIconDomain(url.searchParams.get("domain"));
  if (!domain) return json({ ok: false, error: "没取到图标" }, 404, { "cache-control": "private, max-age=1800" });
  const bare = domain.replace(/^www\./, "");
  const candidates = [
    `https://${domain}/apple-touch-icon.png`,
    `https://www.${bare}/apple-touch-icon.png`,
    `https://${domain}/favicon.ico`,
    `https://www.${bare}/favicon.ico`,
    `https://icons.duckduckgo.com/ip3/${bare}.ico`,
    `https://www.google.com/s2/favicons?domain=${bare}&sz=128`,
  ];
  // 并行获取候选图标并按顺序选用；重定向只允许 HTTPS 普通域名、443 端口、无凭据。
  const fetched = await Promise.all(candidates.map(async (target) => {
    try {
      let current = target;
      for (let hop = 0; hop <= 3; hop++) {
        const resp = await fetch(current, { redirect: "manual", cf: { cacheTtl: 86400, cacheEverything: true }, signal: AbortSignal.timeout(4000) });
        if (resp.status >= 300 && resp.status < 400) {
          const location = resp.headers.get("location");
          if (!location || hop === 3) return null;
          const next = new URL(location, current);
          if (next.protocol !== "https:" || !normalizeIconDomain(next.hostname)) return null;
          if (next.port && next.port !== "443") return null;
          if (next.username || next.password) return null;
          current = next.toString();
          continue;
        }
        return bitmapIconResponse(resp);
      }
      return null;
    } catch { return null; }
  }));
  const icon = fetched.find(Boolean);
  if (icon) return icon;
  return json({ ok: false, error: "没取到图标" }, 404, { "cache-control": "private, max-age=1800" });
}

async function handleApi(request, env, url) {
  // 非 GET/HEAD 请求校验 Origin，防兄弟子站 CSRF；无 Origin 的非浏览器请求放行。
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("origin");
    if (origin) {
      let originHost = "";
      try { originHost = new URL(origin).host; } catch { /* Origin: null 等解析不了的按异源处理 */ }
      if (originHost !== url.host) return fail("请求来源不对，已拒绝", 403);
    }
  }
  // 限长并解析请求体；坏 JSON 返回 400，空 body 按 {} 处理。
  let body = {};
  if (request.method !== "GET" && request.method !== "HEAD") {
    const limit = url.pathname === "/api/import" ? 2 * 1024 * 1024 : 64 * 1024;
    const declared = Number(request.headers.get("content-length") || 0);
    if (declared > limit) return fail("请求内容太大了", 413);
    const raw = await readLimitedText(request, limit + 1);
    if (raw.length > limit) return fail("请求内容太大了", 413);
    if (raw.trim()) {
      try { body = JSON.parse(raw); } catch { return fail("请求格式不对，刷新页面再试"); }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return fail("请求格式不对，刷新页面再试");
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
    const { password } = body;
    if (typeof password !== "string" || password.length < 8) return fail("密码至少 8 位");
    if (password.length > 256) return fail("密码太长了，最多 256 位");
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO settings (key, value) VALUES ('password_hash', ?)"
    ).bind(await hashPassword(password)).run();
    if (!inserted.meta.changes) return fail("已经设置过密码了，请直接登录", 409);
    const cookie = await createSession(env, request);
    return json({ ok: true }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/login" && method === "POST") {
    const { password } = body;
    if (typeof password !== "string" || !password || password.length > 256) return fail("密码不对", 401);
    const ip = rateLimitKey(request);
    const { count, stored } = await recordPasswordAttempt(env, ip);
    if (count > 10) return fail("尝试次数太多，请 15 分钟后再试", 429);
    if (!stored) return fail("还没设置密码", 409);
    if (!(await verifyPassword(password, stored))) {
      return fail("密码不对", 401);
    }
    // 登录成功后清理尝试记录并建会话；密码已变更则不建会话。
    const { statements, cookie, tokenHash, expires } = await prepareSession(env, request);
    const upgradedHash = passwordHashNeedsUpgrade(stored) ? await hashPassword(password) : null;
    const batch = [
      env.DB.prepare("DELETE FROM login_attempts WHERE ip = ?").bind(ip),
      statements[0],
    ];
    if (upgradedHash) {
      batch.push(env.DB.prepare(
        "UPDATE settings SET value = ? WHERE key = 'password_hash' AND value = ?"
      ).bind(upgradedHash, stored));
    }
    batch.push(env.DB.prepare(
      `INSERT INTO sessions (token, expires_at)
       SELECT ?, ? WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'password_hash' AND value = ?)`
    ).bind(tokenHash, expires, upgradedHash || stored));
    const results = await env.DB.batch(batch);
    if (!results[results.length - 1].meta.changes) return fail("密码已变更，请重新登录", 401);
    return json({ ok: true }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/subscriptions" && method === "GET") {
    const results = await authedQuery(env, request,
      "SELECT * FROM subscriptions WHERE deleted_at IS NULL ORDER BY (status = 'cancelled'), (type = 'buyout'), expiry_date ASC, id ASC");
    if (!results) return fail("请先登录", 401);
    return json({ ok: true, today, subscriptions: results.map((r) => presentSubscription(r, today)) });
  }

  if (path === "/api/export" && method === "GET") {
    const results = await authedQuery(env, request,
      "SELECT * FROM subscriptions WHERE deleted_at IS NULL ORDER BY expiry_date ASC");
    if (!results) return fail("请先登录", 401);
    return json({ ok: true, exported_at: new Date().toISOString(), subscriptions: results.map((r) => ({ ...r, currency: normalizeCurrency(r.currency) })) });
  }

  if (!(await isAuthed(env, request))) return fail("请先登录", 401);

  if (path === "/api/logout" && method === "POST") {
    const token = sessionToken(request);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(await sha256Hex(token)).run();
    const secure = isHttps(request) ? "; Secure" : "";
    return json({ ok: true }, 200, { "set-cookie": [
      `__Host-session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
      `session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    ] });
  }

  if (path === "/api/icon" && method === "GET") {
    // 响应进 Cache API：同一图标（含查不到的负结果）不重复打上游搜索。
    const cache = typeof caches !== "undefined" ? caches.default : null;
    const cacheKey = new Request(url.toString());
    if (cache) {
      try {
        const hit = await cache.match(cacheKey);
        if (hit) {
          const resp = new Response(hit.body, hit);
          resp.headers.set("cache-control", `private, max-age=${hit.status === 404 ? 1800 : 604800}`);
          return resp;
        }
      } catch {}
    }
    const iconResp = await fetchIcon(url);
    if (cache) {
      try {
        const stored = new Response(iconResp.clone().body, iconResp);
        stored.headers.set("cache-control", `public, max-age=${iconResp.status === 404 ? 1800 : 604800}`);
        await cache.put(cacheKey, stored);
      } catch {}
    }
    return iconResp;
  }

  if (path === "/api/subscriptions" && method === "POST") {
    const { value, error } = validateSubscription(body, today);
    if (error) return fail(error);
    const { results } = await insertSubscriptionStmt(env, value, Date.now(), true).run();
    return json({ ok: true, subscription: presentSubscription(results[0], today) }, 201);
  }

  const subMatch = /^\/api\/subscriptions\/(\d+)(\/renew|\/restore)?$/.exec(path);
  if (subMatch) {
    const id = +subMatch[1];
    // expected_updated_at 做乐观锁，冲突返回 409；未传时兼容旧客户端。
    const expected = Number.isInteger(body.expected_updated_at) ? body.expected_updated_at : null;
    const conflictOr404 = async () => {
      const still = await env.DB.prepare("SELECT id FROM subscriptions WHERE id = ? AND deleted_at IS NULL").bind(id).first();
      return still
        ? fail("这条刚在别处被改过，已刷新，确认后再操作", 409)
        : fail("订阅不存在", 404);
    };
    if (method === "DELETE" && !subMatch[2]) {
      const now = Date.now();
      const deleted = expected === null
        ? await env.DB.prepare("UPDATE subscriptions SET deleted_at = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ? AND deleted_at IS NULL RETURNING id").bind(now, now, id).all()
        : await env.DB.prepare("UPDATE subscriptions SET deleted_at = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ? AND deleted_at IS NULL AND updated_at = ? RETURNING id").bind(now, now, id, expected).all();
      if (!deleted.results.length) return conflictOr404();
      return json({ ok: true });
    }
    if (subMatch[2] === "/restore" && method === "POST") {
      const restored = await env.DB.prepare(
        "UPDATE subscriptions SET deleted_at = NULL, updated_at = MAX(?, updated_at + 1) WHERE id = ? AND deleted_at IS NOT NULL RETURNING *"
      ).bind(Date.now(), id).all();
      if (!restored.results.length) return fail("订阅不存在", 404);
      return json({ ok: true, subscription: presentSubscription(restored.results[0], today) });
    }
    const existing = await env.DB.prepare("SELECT * FROM subscriptions WHERE id = ? AND deleted_at IS NULL").bind(id).first();
    if (!existing) return fail("订阅不存在", 404);

    if (subMatch[2] === "/renew" && method === "POST") {
      if (existing.type === "buyout") return fail("买断不用续费");
      let months = existing.cycle_months;
      if (body.cycle_months !== undefined) {
        months = parseCycleMonths(body.cycle_months);
        if (!months) return fail("订阅时长不对，应该是 1 到 60 个月");
      }
      const expired = diffDays(today, existing.expiry_date) < 0;
      const base = expired ? today : existing.expiry_date;
      // 未过期顺延保留锚点；已过期从今天重新起算。
      const anchor = expired ? Number(today.slice(8, 10))
        : existing.anchor_day || Number(existing.expiry_date.slice(8, 10));
      const spanDays = diffDays(existing.start_date, existing.expiry_date);
      const [sy, sm, sd] = existing.start_date.split("-").map(Number);
      const startIsMonthEnd = sd === new Date(Date.UTC(sy, sm, 0)).getUTCDate();
      const manualSpan = existing.expiry_date !== addMonths(existing.start_date, existing.cycle_months)
        && !((existing.anchor_day || 0) >= 29 && startIsMonthEnd
          && existing.expiry_date === addMonths(existing.start_date, existing.cycle_months, existing.anchor_day));
      const newExpiry = body.cycle_months === undefined && manualSpan && spanDays > 0
        ? addDays(base, spanDays)
        : addMonths(base, months, anchor);
      if (!newExpiry || Number(newExpiry.slice(0, 4)) > 2100) return fail("到期日太远了");
      let price = existing.price;
      if (body.price !== undefined) {
        const parsed = parsePrice(body.price, normalizeCurrency(existing.currency));
        if (parsed.error) return fail(parsed.error);
        price = parsed.price;
      }
      // 续费后 start_date 更新为本周期起点，不保留最初订阅日。
      const { results } = await env.DB.prepare(
        `UPDATE subscriptions SET start_date = ?, expiry_date = ?, cycle_months = ?, price = ?, status = 'active', anchor_day = ?, updated_at = MAX(?, updated_at + 1)
         WHERE id = ?${expected === null ? "" : " AND updated_at = ?"} RETURNING *`)
        .bind(...[base, newExpiry, months, price, anchor, Date.now(), id, ...(expected === null ? [] : [expected])]).run();
      if (!results.length) return conflictOr404();
      return json({ ok: true, subscription: presentSubscription(results[0], today) });
    }

    if (method === "PUT") {
      // 买断不能停订；同次改回订阅时除外。
      if (existing.type === "buyout" && body.type !== "subscription" && body.status === "cancelled") {
        return fail("买断不用停订，不想留直接删除");
      }
      // 部分更新只合并传入字段，再校验完整记录，避免覆盖其他端改动。
      const merged = { ...existing };
      for (const key of ["name", "category", "start_date", "expiry_date", "cycle_months", "price",
        "currency", "auto_renew", "status", "reminder_days", "payment_method", "notes", "icon_domain", "type"]) {
        if (body[key] !== undefined) merged[key] = body[key];
      }
      // 到期日变更时重定锚点，否则保留原锚点。
      if (body.expiry_date !== undefined && body.expiry_date !== existing.expiry_date) {
        delete merged.anchor_day;
      }
      const { value, error } = validateSubscription(merged, today);
      if (error) return fail(error);
      const { results } = await env.DB.prepare(
        `UPDATE subscriptions SET name = ?, category = ?, start_date = ?, expiry_date = ?, cycle_months = ?,
          price = ?, currency = ?, auto_renew = ?, status = ?, reminder_days = ?, payment_method = ?,
          notes = ?, icon_domain = ?, type = ?, anchor_day = ?, updated_at = MAX(?, updated_at + 1)
         WHERE id = ?${expected === null ? "" : " AND updated_at = ?"} RETURNING *`
      ).bind(...[value.name, value.category, value.start_date, value.expiry_date, value.cycle_months,
        value.price, value.currency, value.auto_renew, value.status, value.reminder_days,
        value.payment_method, value.notes, value.icon_domain, value.type, value.anchor_day, Date.now(), id,
        ...(expected === null ? [] : [expected])]).run();
      if (!results.length) return conflictOr404();
      return json({ ok: true, subscription: presentSubscription(results[0], today) });
    }
  }

  if (path === "/api/settings" && method === "GET") {
    const { config } = await getNotifyConfig(env);
    const masked = { channel: config.channel || "none", notify_time: normalizeNotifyTime(config.notify_time) || "09:00" };
    for (const key of NOTIFY_KEYS) {
      masked[`has_${key}`] = !!config[key];
    }
    // 已登录用户可查看完整 Bot Token 和 Chat ID，前端默认掩码。
    masked.bot_token = config.bot_token || "";
    masked.chat_id = config.chat_id || "";
    return json({ ok: true, notify: masked });
  }

  if (path === "/api/settings" && method === "POST") {
    // channel 必须明确传入，避免误关提醒；没传时 String(undefined) 过不了下面的白名单。
    const channel = String(body.channel);
    if (!["none", "serverchan", "pushplus", "wecom", "telegram", "bark", "webhook"].includes(channel)) {
      return fail("提醒渠道不对");
    }
    for (const key of NOTIFY_KEYS) {
      if (body[key] !== undefined && body[key] !== null
          && typeof body[key] !== "string" && typeof body[key] !== "number") {
        return fail("提醒渠道配置格式不对");
      }
      if (body[key] !== undefined && body[key] !== null && String(body[key]).length > 4096) {
        return fail("提醒渠道配置太长了");
      }
    }
    for (const key of ["wecom_webhook", "webhook", "bark_server"]) {
      if (body[key] !== undefined && body[key] !== null && typeof body[key] !== "string") {
        return fail("地址格式不对，要以 https:// 开头");
      }
      if (typeof body[key] === "string" && body[key].trim()) {
        let u;
        try { u = new URL(body[key].trim()); } catch { return fail("地址格式不对，要以 https:// 开头"); }
        const local = ["localhost", "127.0.0.1"].includes(u.hostname);
        if (u.protocol !== "https:" && !local) return fail("地址要以 https:// 开头");
      }
    }
    if (body.notify_time !== undefined && !normalizeNotifyTime(body.notify_time)) {
      return fail("推送时间请填整 5 分钟，如 09:00、20:30");
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const { config: current, raw } = await getNotifyConfig(env);
      const next = { ...current, channel };
      if (body.notify_time !== undefined) next.notify_time = normalizeNotifyTime(body.notify_time);
      // 留空不修改，传 null 清除已保存值。
      for (const key of NOTIFY_KEYS) {
        if (body[key] === null) delete next[key];
        else if (body[key] !== undefined && String(body[key]).trim() !== "") next[key] = String(body[key]).trim();
      }
      if (await setSettingCAS(env, "notify_config", raw, await encodeNotifyConfig(env, next))) {
        return json({ ok: true });
      }
    }
    return fail("设置刚在别处被改过，刷新后重试", 409);
  }

  if (path === "/api/settings/test-notify" && method === "POST") {
    const { config } = await getNotifyConfig(env);
    const result = await sendNotification(config, "Billory 测试提醒", "收到这条，说明提醒配好了。");
    return result.ok ? json({ ok: true, message: "测试提醒已发送" }) : fail(result.error, 502);
  }

  if (path === "/api/reminders/run" && method === "POST") {
    const result = await runReminders(env);
    return result.ok ? json(result) : fail(result.error, 502);
  }

  if (path === "/api/password" && method === "POST") {
    const { current_password, new_password } = body;
    if (typeof current_password !== "string" || !current_password || current_password.length > 256) return fail("当前密码不对", 401);
    if (typeof new_password !== "string" || new_password.length < 8) return fail("新密码至少 8 位");
    if (new_password.length > 256) return fail("新密码太长了，最多 256 位");
    const ip = "pw:" + rateLimitKey(request);
    const { count, stored } = await recordPasswordAttempt(env, ip);
    if (count > 10) return fail("尝试次数太多，请 15 分钟后再试", 429);
    if (!(await verifyPassword(current_password, stored))) return fail("当前密码不对", 401);
    // 原子更新密码、删除旧会话并建立新会话。更新带旧哈希条件（CAS）：
    // 并发改密码只有一个成功，失败的一方不删会话、不建会话，报 409 重新登录。
    const { cookie, tokenHash, expires } = await prepareSession(env, request);
    const newHash = await hashPassword(new_password);
    const results = await env.DB.batch([
      env.DB.prepare("DELETE FROM login_attempts WHERE ip = ?").bind(ip),
      env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'password_hash' AND value = ?").bind(newHash, stored),
      env.DB.prepare(`DELETE FROM sessions
        WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'password_hash' AND value = ?)`).bind(newHash),
      env.DB.prepare(`INSERT INTO sessions (token, expires_at)
        SELECT ?, ? WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'password_hash' AND value = ?)`
      ).bind(tokenHash, expires, newHash),
    ]);
    if (!results[1].meta.changes) return fail("密码刚在别处被改过，请重新登录", 409);
    return json({ ok: true }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/import" && method === "POST") {
    const list = Array.isArray(body.subscriptions) ? body.subscriptions : null;
    if (!list) return fail("导入文件格式不对");
    // 导入锁防止并发重复导入；超过 2 分钟或锁值损坏的锁可接管，导入中每批续期。
    const lockSuffix = randomHex(8);
    const lock = { value: `${Date.now()}:${lockSuffix}` };
    const existingLock = await getSetting(env, "import_lock");
    let locked = false;
    if (!existingLock) {
      locked = await setSettingCAS(env, "import_lock", null, lock.value);
    } else {
      const lockAt = Number(existingLock.split(":")[0]);
      if (!Number.isFinite(lockAt) || Date.now() - lockAt > 120000) {
        locked = await setSettingCAS(env, "import_lock", existingLock, lock.value);
      }
    }
    if (!locked) return fail("正在导入，稍后再试", 409);
    const renewLock = async () => {
      const next = `${Date.now()}:${lockSuffix}`;
      if (!(await setSettingCAS(env, "import_lock", lock.value, next))) {
        throw new Error("导入锁已被接管");
      }
      lock.value = next;
    };
    try {
      return await runImport(env, list, today, renewLock);
    } finally {
      await env.DB.prepare("DELETE FROM settings WHERE key = 'import_lock' AND value = ?").bind(lock.value).run()
        .catch(() => {});
    }
  }
  return fail("接口不存在", 404);
}

function insertSubscriptionStmt(env, value, now, returning = false) {
  return env.DB.prepare(
    `INSERT INTO subscriptions (name, category, start_date, expiry_date, cycle_months, price, currency,
      auto_renew, status, reminder_days, payment_method, notes, icon_domain, type, anchor_day, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${returning ? " RETURNING *" : ""}`
  ).bind(value.name, value.category, value.start_date, value.expiry_date, value.cycle_months,
    value.price, value.currency, value.auto_renew, value.status, value.reminder_days,
    value.payment_method, value.notes, value.icon_domain, value.type, value.anchor_day, now, now);
}

async function runImport(env, list, today, renewLock = async () => {}) {
  const { results: existing } = await env.DB.prepare(
    `SELECT name, category, start_date, expiry_date, cycle_months, price, currency, auto_renew,
      status, reminder_days, payment_method, notes, icon_domain, type, anchor_day
     FROM subscriptions WHERE deleted_at IS NULL`
  ).all();
  // 去重键纳入全部业务字段：只改备注/分类/提醒的备份重新导入不会被当重复静默跳过。
  const keyOf = (v) => JSON.stringify([
    v.name, v.category || "", v.start_date, v.expiry_date, v.cycle_months, Number(v.price),
    normalizeCurrency(v.currency), v.auto_renew ? 1 : 0, v.status, v.reminder_days || "",
    v.payment_method || "", v.notes || "", v.icon_domain || "", v.type || "subscription",
    Number(v.anchor_day) || 0,
  ]);
  // 按相同记录的出现次数去重，重复导入不翻倍。
  const existingCounts = new Map();
  for (const row of existing) existingCounts.set(keyOf(row), (existingCounts.get(keyOf(row)) || 0) + 1);
  let imported = 0, skipped = 0, duplicates = 0;
  const overLimit = Math.max(0, list.length - 1000); // 超上限的如实报告，不静默消失
  const statements = [];
  for (const item of list.slice(0, 1000)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) { skipped++; continue; }
    // 导入时兼容旧备份的未知 type/status。
    const normalized = { ...item };
    if (normalized.type !== undefined && !["subscription", "buyout"].includes(normalized.type)) normalized.type = "subscription";
    if (normalized.status !== undefined && !["active", "cancelled"].includes(normalized.status)) normalized.status = "active";
    const { value, error } = validateSubscription(normalized, today);
    if (error) { skipped++; continue; }
    const key = keyOf(value);
    const already = existingCounts.get(key) || 0;
    if (already > 0) { existingCounts.set(key, already - 1); duplicates++; continue; }
    statements.push(insertSubscriptionStmt(env, value, Date.now()));
    imported++;
  }
  let committed = 0;
  try {
    for (let i = 0; i < statements.length; i += 100) {
      await renewLock();
      const batch = statements.slice(i, i + 100);
      await env.DB.batch(batch);
      committed += batch.length;
    }
  } catch (err) {
    // 已提交的批次不回滚；如实报告导入了多少，重试靠去重不翻倍。
    console.error(JSON.stringify({ event: "import_failed", imported: committed, error: err.message }));
    return json({
      ok: false,
      error: `导入中途失败，已导入 ${committed} 条，剩下的没导入，稍后重新导入即可（重复的会自动跳过）`,
      imported: committed, skipped, duplicates, over_limit: overLimit,
    }, 500);
  }
  return json({ ok: true, imported, skipped, duplicates, over_limit: overLimit });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // 非本地 HTTP 请求 308 跳转 HTTPS，避免密码和 Cookie 明文传输。
    if (url.protocol === "http:" && !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 308);
    }
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        // 错误详情只记日志；可操作的配置错误返回给用户。
        console.error(JSON.stringify({ event: "api_error", path: url.pathname, error: err.message }));
        const userFacing = /提醒配置|NOTIFY_ENCRYPTION_KEY|数据库迁移/.test(err.message || "");
        return fail(userFacing ? err.message : "服务器出错，稍后再试", 500);
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        const result = await runReminders(env, { scheduled: true });
        if (result.sent > 0 || !result.ok) {
          console.log(JSON.stringify({ event: "reminders", sent: result.sent, ok: result.ok, error: result.error || undefined }));
        }
      } catch (err) {
        console.error(JSON.stringify({ event: "reminders_failed", error: err.message }));
      }
    })());
  },
};
