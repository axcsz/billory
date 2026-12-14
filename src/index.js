import { addMonths, addDays, diffDays, periodMonths, normalizeCurrency, isSupportedCurrency, CURRENCY_SYMBOLS } from "../public/logic.js";
export { addMonths, addDays, diffDays, periodMonths, normalizeCurrency };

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

// 结构版本：迁移做完在 settings 里留个标记。以前每个请求都把建表+补列+币种迁移
// 四步顺序跑一遍（冷 isolate 时每步都是一次 D1 往返，线上实测单个接口约 650ms）；
// 现在热 isolate 直接跳过，冷 isolate 只查一次标记，标记对上就不再跑迁移。
// 以后改表结构时把版本号 +1，老库会自动补跑下面的迁移。
const SCHEMA_VERSION = "3";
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
  } catch (err) {
    // 只吞「settings 表还不存在」（新库）；其他错误抛出去，别带着坏库继续跑
    if (!/no such table/i.test(err.message || "")) throw err;
  }
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
  // 老库补列：只忽略「列已存在」，其他失败必须抛错——否则下面会写上迁移完成标记，
  // 之后永远跳过迁移，整站写入永久 500 只能手动修库
  const addColumn = async (sql) => {
    try { await env.DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column/i.test(err.message || "")) throw err; }
  };
  await addColumn("ALTER TABLE subscriptions ADD COLUMN icon_domain TEXT NOT NULL DEFAULT ''");
  await addColumn("ALTER TABLE subscriptions ADD COLUMN type TEXT NOT NULL DEFAULT 'subscription'");
  // anchor_day：续费锚点日。1月31日月付续到2月28日后，锚点仍记 31，下次回到 3月31日不漂移
  await addColumn("ALTER TABLE subscriptions ADD COLUMN anchor_day INTEGER NOT NULL DEFAULT 0");
  // 软删除：删错可撤销恢复原条目（提醒记录/历史不断档），30 天后真删
  await addColumn("ALTER TABLE subscriptions ADD COLUMN deleted_at INTEGER");
  // reminder_log 占位确认：claimed_at/sent 让崩溃后未确认的占位能被回收重发
  await addColumn("ALTER TABLE reminder_log ADD COLUMN claimed_at INTEGER NOT NULL DEFAULT 0");
  await addColumn("ALTER TABLE reminder_log ADD COLUMN sent INTEGER NOT NULL DEFAULT 1");
  await env.DB.batch([
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time ON login_attempts (ip, attempted_at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_login_attempts_time ON login_attempts (attempted_at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_subscriptions_status_expiry ON subscriptions (status, type, expiry_date)"),
    // 老数据锚点按现有到期日补（漂移过的只能从现在起不再继续漂）
    env.DB.prepare("UPDATE subscriptions SET anchor_day = CAST(substr(expiry_date, 9, 2) AS INTEGER) WHERE anchor_day = 0 AND type = 'subscription'"),
  ]);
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
  // 写完成标记前核对必需列齐全，缺列就不写标记、下次请求重试迁移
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

// 商店搜索接口在 Cloudflare 上取不到时, 常见软件直接用已核对的商店图标地址
const KNOWN_STORE_ICONS = {
  "1password": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/62/2d/24/622d2405-0125-5493-0a95-ea99ada9c60b/AppIcon-0-0-1x_U007epad-0-8-0-P3-85-220.png/256x256bb.jpg",
};
async function fetchAppStoreIcon(name) {
  const known = KNOWN_STORE_ICONS[name.toLowerCase().replace(/\s+/g, "")];
  if (known) {
    try {
      const img = await fetch(known, { signal: AbortSignal.timeout(6000) });
      const type = bitmapIconType(img.headers.get("content-type"));
      if (img.ok && type) {
        const buf = await readLimitedBytes(img, 512 * 1024);
        if (buf && buf.byteLength > 0) return iconResponse(buf, type, 604800);
      }
    } catch {}
  }
  // 中国区优先；英文名再补查美区（Netflix、ChatGPT 等不在中国区上架）。
  // 两区并行查、按中国区优先取结果，不再等中国区查不到才查美区；
  // 每个外部请求都带超时，上游挂住时图标接口不跟着无限等。
  const countries = /[\u4e00-\u9fff]/.test(name) ? ["CN", "US"] : ["CN", "US"];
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
  for (const iconUrl of searches) {
    // 图片地址由上游 JSON 决定，只认苹果图片域名，防被指向别处
    let host = "";
    try { host = new URL(iconUrl).hostname; } catch { continue; }
    if (!host.endsWith(".mzstatic.com")) continue;
    try {
      const img = await fetch(iconUrl, { cf: { cacheTtl: 604800, cacheEverything: true }, signal: AbortSignal.timeout(4000) });
      if (!img.ok) continue;
      const type = bitmapIconType(img.headers.get("content-type"));
      if (!type) continue;
      const buf = await readLimitedBytes(img, 512 * 1024);
      if (buf && buf.byteLength > 0) {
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
  // 跨午夜取模：23:55 的窗口是 23:55–00:55，不被午夜截成 5 分钟
  return ((cur - start + 1440) % 1440) < 60;
}

export function parseReminderDays(str) {
  const days = String(str ?? "7,3,1,0")
    .split(/[,，\s]+/).map((s) => parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 365);
  return [...new Set(days)].sort((a, b) => b - a);
}

// ---------- 通用 ----------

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

// 限长读二进制：超限直接放弃（图标用），不把大响应全量读进内存再查大小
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

// 限长读响应体：外部服务返回超大内容时只读前 limit 字节，不全量进内存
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
        // 只留 limit 字节：调用方靠长度判断超限，不能整块丢掉变成空 body
        chunks.push(value.slice(0, limit - size));
        await reader.cancel().catch(() => {});
        break;
      }
      size += value.byteLength;
      chunks.push(value);
    }
  } catch { /* 读一半断了就用已读到的 */ }
  const buf = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) { buf.set(c, offset); offset += c.byteLength; }
  return new TextDecoder().decode(buf);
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

// 常量时间比较：哈希比对不泄露「前几位对了」的时序信息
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

// 旧格式（单次 SHA-256）或迭代数低于现行值的哈希，登录成功时顺手升级
function passwordHashNeedsUpgrade(stored) {
  if (!stored?.startsWith("pbkdf2$")) return true;
  return parseInt(stored.split("$")[1], 10) < PBKDF2_ITERATIONS;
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

// 带旧值校验的写（CAS）：读-改-写期间别人先写了就失败，调用方重读重试，不互相覆盖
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

// https 下用 __Host- 前缀：浏览器保证它只能由本站以 Secure+Path=/+无 Domain 写入，
// 兄弟子域名没法用 Domain=axcs.top 塞一个同名 cookie 来覆盖/固定会话。
// 读取时新旧名都认（升级不强制重登），localhost 开发走旧名。
// 限速键：IPv6 按 /64 网段算（同一宽带换地址绕不过），IPv4 按整地址
function rateLimitKey(request) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (ip.includes(":")) {
    const parts = ip.toLowerCase().split(":");
    return parts.slice(0, 4).join(":") + "::/64";
  }
  return ip;
}

function sessionToken(request) {
  const cookies = parseCookies(request);
  return cookies["__Host-session"] || cookies.session || "";
}
function sessionCookieName(request) {
  return new URL(request.url).protocol === "https:" ? "__Host-session" : "session";
}

// 备好建会话的语句和 Cookie，调用方可以把语句并进自己的 batch 一次往返做完
async function prepareSession(env, request) {
  const token = randomHex(32);
  const expires = Date.now() + 30 * 86400000;
  // 库里只存令牌的 SHA-256：D1 数据泄露时也冒充不了登录（升级后旧会话失效，需重登一次）
  const tokenHash = await sha256Hex(token);
  const statements = [
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO sessions (token, expires_at) VALUES (?, ?)").bind(tokenHash, expires),
  ];
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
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

// ---------- 币种（与前端共用 public/logic.js 一份） ----------
export const CURRENCIES = CURRENCY_SYMBOLS;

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
  else return { error: "价格填错了，填数字，如 25 或 15.99" };
  if (!Number.isFinite(n)) return { error: "价格看起来不对" };
  if (n < 0) return { error: "价格不能是负数" };
  const limit = currency === "JPY" ? 100000000 : 1000000;
  if (n > limit) return { error: "价格看起来不对" };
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

// 字符串字段只收字符串（数字容忍转字符串，旧备份可能存成数字）；对象/数组/布尔直接报错，
// 不存成 "[object Object]"。返回 null 表示类型不对。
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

export function validateSubscription(input, today) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "订阅数据格式不对" };
  const nameRaw = textField(input.name);
  if (nameRaw === null) return { error: "软件名字格式不对" };
  const name = nameRaw.trim();
  if (!name) return { error: "软件名字不能为空" };
  // type/status 传了就必须在枚举内：写错大小写静默变订阅/在订，用户以为停订了提醒却继续发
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
  // 买断没有到期日：expiry_date 用购买日占位（老库该列 NOT NULL），其余到期相关字段一律归零
  const expiryRaw = textField(input.expiry_date);
  const expiry = type === "buyout" ? start : (expiryRaw === null ? "" : expiryRaw);
  if (type === "subscription") {
    if (!parseDate(expiry) || !validYear(expiry)) return { error: "到期日期格式不对，应该是 YYYY-MM-DD" };
    if (expiry < start) return { error: "到期日不能比开始日早" };
  }
  // 周期填错直接报错，不静默钳制/截断（1.9 或 "1abc" 不能悄悄变 1）
  let cycleRaw = 1;
  if (type === "subscription" && input.cycle_months !== undefined) {
    const raw = input.cycle_months;
    cycleRaw = typeof raw === "number" ? raw
      : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    if (!Number.isInteger(cycleRaw) || cycleRaw < 1 || cycleRaw > 60) {
      return { error: "订阅时长不对，应该是 1 到 60 个月" };
    }
  }
  const cycle = cycleRaw;
  if (!isSupportedCurrency(input.currency)) return { error: "币种不支持，只支持人民币/美元/欧元/英镑/日元/港币/台币" };
  const currency = normalizeCurrency(input.currency);
  const { price, error: priceError } = parsePrice(input.price, currency);
  if (priceError) return { error: priceError };
  // 提前提醒：没传用默认 7,3,1,0；明确清空 = 不提醒；填错报错（买断不看这个字段）
  let reminderDays = "";
  if (type === "subscription") {
    if (input.reminder_days === undefined) reminderDays = "7,3,1,0";
    else {
      const parsed = parseReminderDaysStrict(input.reminder_days);
      if (parsed.error) return { error: "提醒天数填错了，照 7,3,1,0 这样填（0 到 365），留空就不提醒" };
      reminderDays = parsed.days.join(",");
    }
  }
  // 官网域名填了却不合法就报错，不静默清空（用户会以为存上了）
  const iconDomainText = textField(input.icon_domain);
  if (iconDomainText === null) return { error: "官网域名格式不对，填 iqiyi.com 这样的，或留空" };
  const iconDomainRaw = iconDomainText.trim();
  const iconDomain = normalizeIconDomain(iconDomainRaw);
  if (iconDomainRaw && !iconDomain) return { error: "官网域名格式不对，填 iqiyi.com 这样的，或留空" };
  const status = input.status === "cancelled" ? "cancelled" : "active";
  const category = textField(input.category);
  const paymentMethod = textField(input.payment_method);
  const notes = textField(input.notes);
  if (category === null || paymentMethod === null || notes === null) return { error: "分类/支付方式/备注格式不对" };
  // 续费锚点：传了合法锚点就保留（编辑没改到期日时锚点不能丢），否则按到期日定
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
      // 只认 true / 1：字符串 "false" 不能存成开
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
  return {
    ...rest,
    currency: normalizeCurrency(row.currency),
    type: buyout ? "buyout" : "subscription",
    auto_renew: !!row.auto_renew,
    // 买断没有到期概念：expiry_date 的购买日占位不发给前端（转回订阅时表单会按开始日+时长重算），
    // days_left 给 null，月均花费不计入（一次性支出摊进月费会误导）
    expiry_date: buyout ? null : row.expiry_date,
    days_left: buyout ? null : diffDays(today, row.expiry_date),
    // 月均按开始日到到期日的实际跨度算，时长选择只是定位到期日
    monthly_cost: buyout ? 0 : (() => {
      const months = periodMonths(row.start_date, row.expiry_date);
      return months > 0 ? +(row.price / months).toFixed(2) : row.price;
    })(),
  };
}

// ---------- 推送 ----------

// 通知配置（含 Bot Token 等密钥）可选加密存储：部署时设了 NOTIFY_ENCRYPTION_KEY
// （Worker Secret，不进数据库）就整份 AES-GCM 加密存，D1 单独泄露也读不出密钥；
// 没设就明文存（老行为，自部署零配置）。明文旧数据可读，下次保存自动加密。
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

// 返回 { config, raw }：raw 是库里原值，保存时做 CAS 防并发覆盖。
// 配置损坏（JSON 坏/非对象/解密失败）抛带人话的错误，绝不静默当「不提醒」——
// 那会让提醒悄悄停发，且下一次保存把原有密钥永久清掉。
async function getNotifyConfig(env) {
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
  // 配了加密钥匙但库里还是明文（刚启用加密）：读到就顺手加密写回，不用等用户再保存一次
  if (!raw.startsWith(NOTIFY_ENC_PREFIX) && env.NOTIFY_ENCRYPTION_KEY) {
    const encoded = await encodeNotifyConfig(env, config);
    if (await setSettingCAS(env, "notify_config", raw, encoded)) return { config, raw: encoded };
    return getNotifyConfig(env);
  }
  // 老数据迁移：企业微信和通用 Webhook 以前共用 webhook 字段，现分开存。
  // 按地址域名判断归属（企业微信机器人是 qyapi.weixin.qq.com），不丢用户已存的地址。
  // 写回用 CAS：期间用户刚保存了新配置就放弃迁移写回，不冲掉新保存。
  if (config.webhook && !config.wecom_webhook) {
    let host = "";
    try { host = new URL(config.webhook).hostname; } catch {}
    if (host === "qyapi.weixin.qq.com" || config.channel === "wecom") {
      config.wecom_webhook = config.webhook;
      delete config.webhook;
      const encoded = await encodeNotifyConfig(env, config);
      if (await setSettingCAS(env, "notify_config", raw, encoded)) return { config, raw: encoded };
      return getNotifyConfig(env);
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
    res = await fetch(`https://api.telegram.org/bot${config.bot_token}/sendMessage`, {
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
    if (channel === "bark" && data.code !== 200) return { ok: false, error: `Bark 推送失败：${data.message || text.slice(0, 200)}` };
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
  const selectSubs = () => env.DB.prepare(
    "SELECT * FROM subscriptions WHERE deleted_at IS NULL AND status = 'active' AND type = 'subscription' ORDER BY expiry_date ASC"
  ).all();
  let config, results;
  if (scheduled) {
    // 定时每 5 分钟醒一次：先看配置和时间，没到点直接走，不白查订阅表
    ({ config } = await getNotifyConfig(env));
    if (!config.channel || config.channel === "none") {
      return { ok: false, sent: 0, error: "还没配置提醒渠道" };
    }
    if (!isNotifyTimeDue(now, env.TIMEZONE || "Asia/Shanghai", config.notify_time)) {
      return { ok: true, sent: 0, message: "还没到设定的推送时间" };
    }
    // 顺手清过期数据（有索引，每次几行）：旧占位、登录尝试、过期会话
    await env.DB.batch([
      env.DB.prepare("DELETE FROM reminder_log WHERE sent = 1 AND sent_date < date(?, '-365 days')").bind(today),
      env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?").bind(now.getTime() - 15 * 60000),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now.getTime()),
    ]).catch((err) => console.error(JSON.stringify({ event: "cleanup_failed", error: err.message })));
    ({ results } = await selectSubs());
  } else {
    // 手动检查：配置和列表并行读；占位仍在确认渠道配好之后，
    // 读配置抛错或渠道没配好时不占位，这一档提醒不会被永久吞掉
    let subs;
    [{ config }, subs] = await Promise.all([getNotifyConfig(env), selectSubs()]);
    results = subs.results;
    if (!config.channel || config.channel === "none") {
      return { ok: false, sent: 0, error: "还没配置提醒渠道" };
    }
  }
  // 回收崩溃遗留的未确认占位：占位后进程被杀、发送结果不明的那批，
  // 超过 15 分钟还没确认送达就释放重发（宁可极小概率重复，不丢提醒）
  await env.DB.prepare("DELETE FROM reminder_log WHERE sent = 0 AND claimed_at > 0 AND claimed_at < ?")
    .bind(now.getTime() - 15 * 60000).run();

  const candidates = [];
  for (const sub of results) {
    const hit = reminderDue(sub, today);
    if (hit) candidates.push({ sub, daysLeft: hit.daysLeft, tier: hit.tier });
  }
  // 先占位再发送（占位键是档位 tier），防止定时任务和手动检查同时跑时重复推送；
  // 全部占位一条 batch 做完，不再逐条往返
  const claims = candidates.length
    ? await env.DB.batch(candidates.map(({ sub, tier }) => env.DB.prepare(
        "INSERT OR IGNORE INTO reminder_log (subscription_id, expiry_date, days_left, sent_date, claimed_at, sent) VALUES (?, ?, ?, ?, ?, 0)"
      ).bind(sub.id, sub.expiry_date, tier, today, now.getTime())))
    : [];
  const due = candidates.filter((_, i) => claims[i].meta.changes > 0);
  if (!due.length) return { ok: true, sent: 0, message: "今天没有要提醒的订阅" };

  // 按渠道上限分片（按行拼、不切断单条）：同日到期太多时整条超长会被渠道拒收、
  // 一条都发不出。企业微信 content 上限 2048 字节，Telegram text 上限 4096 字符，
  // 其余渠道给保守上限。标题和正文一起算长度，分片标题预留「第 i/n 条」的余量。
  const title = `订阅到期提醒（${due.length} 个）`;
  const limits = { wecom: 2048, telegram: 4096, bark: 4000, serverchan: 8000, pushplus: 8000, webhook: 16000 };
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
    // 确认送达：占位从「已占」变「已发」，崩溃回收不会误放它们
    await env.DB.batch(sentItems.map(({ sub, tier }) =>
      env.DB.prepare("UPDATE reminder_log SET sent = 1 WHERE subscription_id = ? AND expiry_date = ? AND days_left = ?")
        .bind(sub.id, sub.expiry_date, tier)));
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
  }
  // 请求体限长并只解析一次：超大 body 在限速/校验前就挡掉，不进内存反复拷贝。
  // 坏 JSON 直接 400 且不产生副作用（以前吞成 {} 会把提醒渠道关掉、续费会真的续）。
  // 空 body 放行（续费等接口可不带 body）。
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
    const ip = rateLimitKey(request);
    const since = Date.now() - 15 * 60000;
    const { password } = body;
    if (typeof password !== "string" || password.length > 256) return fail("密码不对", 401);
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
    if (!(await verifyPassword(password, stored))) {
      return fail("密码不对", 401);
    }
    // 清尝试记录、（旧哈希顺手升级）、建会话并成一条 batch。
    // 建会话带条件：密码哈希在验证后若已被改掉（并发改密），这次登录不建会话，
    // 改密码才能可靠吊销所有旧会话。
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

  // 首页列表和导出：验登录与查数据并行，数据只在验过后才发出去，省一次串行往返；
  // 连 cookie 都没有就直接拒，不白查数据库
  if (path === "/api/subscriptions" && method === "GET") {
    if (!sessionToken(request)) return fail("请先登录", 401);
    const [authed, { results }] = await Promise.all([
      isAuthed(env, request),
      env.DB.prepare(
        "SELECT * FROM subscriptions WHERE deleted_at IS NULL ORDER BY (status = 'cancelled'), (type = 'buyout'), expiry_date ASC, id ASC"
      ).all(),
    ]);
    if (!authed) return fail("请先登录", 401);
    return json({ ok: true, today, subscriptions: results.map((r) => presentSubscription(r, today)) });
  }

  if (path === "/api/export" && method === "GET") {
    if (!sessionToken(request)) return fail("请先登录", 401);
    const [authed, { results }] = await Promise.all([
      isAuthed(env, request),
      env.DB.prepare("SELECT * FROM subscriptions WHERE deleted_at IS NULL ORDER BY expiry_date ASC").all(),
    ]);
    if (!authed) return fail("请先登录", 401);
    return json({ ok: true, exported_at: new Date().toISOString(), subscriptions: results.map((r) => ({ ...r, currency: normalizeCurrency(r.currency) })) });
  }

  if (!(await isAuthed(env, request))) return fail("请先登录", 401);

  if (path === "/api/logout" && method === "POST") {
    const token = sessionToken(request);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(await sha256Hex(token)).run();
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    return json({ ok: true }, 200, { "set-cookie": [
      `__Host-session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
      `session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    ] });
  }

  if (path === "/api/icon" && method === "GET") {
    // 图标顺序：先按名字查苹果 App Store 官方图标，查不到再取官网 favicon；都由服务端代取并缓存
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
    // 两个候选地址并行取、按优先顺序用；重定向逐跳校验（只许 https 普通域名，
    // 防官网被攻陷/配置错误时把请求引到内网地址），响应限长流式读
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
            current = next.toString();
            continue;
          }
          const type = bitmapIconType(resp.headers.get("content-type"));
          if (!resp.ok || !type) return null;
          const buf = await readLimitedBytes(resp, 512 * 1024);
          return buf && buf.byteLength > 0 ? iconResponse(buf, type, 604800) : null;
        }
        return null;
      } catch { return null; }
    }));
    const icon = fetched.find(Boolean);
    if (icon) return icon;
    // 失败结果缓存半小时：别每次打开页面都重新去外部查，瞬时故障也不至于缺一整天
    return json({ ok: false, error: "没取到图标" }, 404, { "cache-control": "private, max-age=1800" });
  }

  if (path === "/api/subscriptions" && method === "POST") {
    const { value, error } = validateSubscription(body, today);
    if (error) return fail(error);
    const now = Date.now();
    // RETURNING 直接拿回整行，不再写完再查一次
    const { results } = await env.DB.prepare(
      `INSERT INTO subscriptions (name, category, start_date, expiry_date, cycle_months, price, currency,
        auto_renew, status, reminder_days, payment_method, notes, icon_domain, type, anchor_day, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
    ).bind(value.name, value.category, value.start_date, value.expiry_date, value.cycle_months,
      value.price, value.currency, value.auto_renew, value.status, value.reminder_days,
      value.payment_method, value.notes, value.icon_domain, value.type, value.anchor_day, now, now).run();
    return json({ ok: true, subscription: presentSubscription(results[0], today) }, 201);
  }

  const subMatch = /^\/api\/subscriptions\/(\d+)(\/renew|\/restore)?$/.exec(path);
  if (subMatch) {
    const id = +subMatch[1];
    // 乐观锁：前端带上它看到的 updated_at，期间别处改过就 409，不静默覆盖/多延一个月。
    // 没带（旧页面/脚本）保持原行为。冲突时再查一次区分「已被删」和「被改过」。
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
        ? await env.DB.prepare("UPDATE subscriptions SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING id").bind(now, id).all()
        : await env.DB.prepare("UPDATE subscriptions SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL AND updated_at = ? RETURNING id").bind(now, id, expected).all();
      if (!deleted.results.length) return conflictOr404();
      return json({ ok: true });
    }
    if (subMatch[2] === "/restore" && method === "POST") {
      const restored = await env.DB.prepare(
        "UPDATE subscriptions SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL RETURNING *"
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
        const raw = body.cycle_months;
        months = typeof raw === "number" ? raw
          : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
        if (!Number.isInteger(months) || months < 1 || months > 60) return fail("订阅时长不对，应该是 1 到 60 个月");
      }
      const expired = diffDays(today, existing.expiry_date) < 0;
      const base = expired ? today : existing.expiry_date;
      // 未过期顺延保留原锚点防月末漂移；已过期从今天重新起算，锚点也按今天重定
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
      // 续费价格走和添加/编辑同款校验：负数/非数字/超大都拒绝
      let price = existing.price;
      if (body.price !== undefined) {
        const parsed = parsePrice(body.price, normalizeCurrency(existing.currency));
        if (parsed.error) return fail(parsed.error);
        price = parsed.price;
      }
      // 开始日一并更新为本周期起点（原到期日或今天取较晚者），进度条才不会越续越满；
      // 代价是不再保留最初订阅日，编辑表单里的开始日即本周期开始日
      const { results } = await env.DB.prepare(
        `UPDATE subscriptions SET start_date = ?, expiry_date = ?, cycle_months = ?, price = ?, status = 'active', anchor_day = ?, updated_at = ?
         WHERE id = ?${expected === null ? "" : " AND updated_at = ?"} RETURNING *`)
        .bind(...[base, newExpiry, months, price, anchor, Date.now(), id, ...(expected === null ? [] : [expected])]).run();
      if (!results.length) return conflictOr404();
      return json({ ok: true, subscription: presentSubscription(results[0], today) });
    }

    if (method === "PUT") {
      // 买断没有停订概念：明确报错，不静默无效（除非同一次请求把类型也改成订阅）
      const putBody = body;
      if (existing.type === "buyout" && putBody.type !== "subscription" && putBody.status === "cancelled") {
        return fail("买断不用停订，不想留直接删除");
      }
      // 部分更新：以数据库现有记录为底，只合并请求里传的字段（停订/恢复只传 status，
      // 旧页面不会把别处的新改动覆盖回去）；校验对合并后的完整记录做
      const merged = { ...existing };
      for (const key of ["name", "category", "start_date", "expiry_date", "cycle_months", "price",
        "currency", "auto_renew", "status", "reminder_days", "payment_method", "notes", "icon_domain", "type"]) {
        if (putBody[key] !== undefined) merged[key] = putBody[key];
      }
      // 手改了到期日就按新到期日重定锚点；没改则保留原锚点（防月末漂移）
      if (putBody.expiry_date !== undefined && putBody.expiry_date !== existing.expiry_date) {
        delete merged.anchor_day;
      }
      const { value, error } = validateSubscription(merged, today);
      if (error) return fail(error);
      const { results } = await env.DB.prepare(
        `UPDATE subscriptions SET name = ?, category = ?, start_date = ?, expiry_date = ?, cycle_months = ?,
          price = ?, currency = ?, auto_renew = ?, status = ?, reminder_days = ?, payment_method = ?,
          notes = ?, icon_domain = ?, type = ?, anchor_day = ?, updated_at = ?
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
    for (const key of ["sendkey", "token", "wecom_webhook", "webhook", "bot_token", "chat_id", "bark_key", "bark_server"]) {
      masked[`has_${key}`] = !!config[key];
    }
    // Bot Token / Chat ID 回显给已登录的本人核对 (xiaobai 定): 前端默认只露开头、点显示看完整
    masked.bot_token = config.bot_token || "";
    masked.chat_id = config.chat_id || "";
    return json({ ok: true, notify: masked });
  }

  if (path === "/api/settings" && method === "POST") {
    // channel 必须明确传：空对象/缺字段不许把已存渠道悄悄改成「不提醒」
    if (body.channel === undefined) return fail("提醒渠道不对");
    const channel = String(body.channel);
    if (!["none", "serverchan", "pushplus", "wecom", "telegram", "bark", "webhook"].includes(channel)) {
      return fail("提醒渠道不对");
    }
    // 密钥只收字符串/数字：传对象等直接 400，不存成 "[object Object]"
    for (const key of ["sendkey", "token", "wecom_webhook", "webhook", "bot_token", "chat_id", "bark_key", "bark_server"]) {
      if (body[key] !== undefined && body[key] !== null
          && typeof body[key] !== "string" && typeof body[key] !== "number") {
        return fail("提醒渠道配置格式不对");
      }
      if (body[key] !== undefined && body[key] !== null && String(body[key]).length > 4096) {
        return fail("提醒渠道配置太长了");
      }
    }
    for (const key of ["wecom_webhook", "webhook", "bark_server"]) {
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
    // 读-改-写带 CAS：两台设备同时保存不互相覆盖，撞上就重读再合并一次
    for (let attempt = 0; attempt < 3; attempt++) {
      const { config: current, raw } = await getNotifyConfig(env);
      const next = { ...current, channel };
      if (body.notify_time !== undefined) next.notify_time = normalizeNotifyTime(body.notify_time);
      // 留空 = 不修改；传 null = 明确清除已保存的密钥/地址（所有渠道一致）
      for (const key of ["sendkey", "token", "wecom_webhook", "webhook", "bot_token", "chat_id", "bark_key", "bark_server"]) {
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
    if (typeof current_password !== "string" || current_password.length > 256) return fail("当前密码不对", 401);
    if (typeof new_password !== "string" || new_password.length < 8) return fail("新密码至少 8 位");
    if (new_password.length > 256) return fail("新密码太长了，最多 256 位");
    // 猜当前密码同样限速（和登录分开计数）：先记尝试再验
    const ip = "pw:" + rateLimitKey(request);
    const since = Date.now() - 15 * 60000;
    const [, , countRes, storedRes] = await env.DB.batch([
      env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?").bind(since),
      env.DB.prepare("INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)").bind(ip, Date.now()),
      env.DB.prepare("SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND attempted_at > ?").bind(ip, since),
      env.DB.prepare("SELECT value FROM settings WHERE key = 'password_hash'"),
    ]);
    if (countRes.results[0].c > 10) return fail("尝试次数太多，请 15 分钟后再试", 429);
    const stored = storedRes.results[0]?.value;
    if (!(await verifyPassword(current_password, stored))) return fail("当前密码不对", 401);
    // 换哈希 + 删全部旧会话 + 建新会话一条 batch 原子完成，中途被杀也不会留旧会话
    const { statements, cookie } = await prepareSession(env, request);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM login_attempts WHERE ip = ?").bind(ip),
      env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'password_hash'").bind(await hashPassword(new_password)),
      env.DB.prepare("DELETE FROM sessions"),
      statements[1],
    ]);
    return json({ ok: true }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/import" && method === "POST") {
    const list = Array.isArray(body.subscriptions) ? body.subscriptions : null;
    if (!list) return fail("导入文件格式不对");
    // 导入锁：并发导入同一备份会各读到「库里 0 条」导致翻倍。用 settings 主键抢锁，
    // 锁带时间戳，超过 2 分钟视为上次崩溃遗留可抢占。
    const lockToken = `${Date.now()}:${randomHex(8)}`;
    const existingLock = await getSetting(env, "import_lock");
    let locked = false;
    if (!existingLock) {
      locked = await setSettingCAS(env, "import_lock", null, lockToken);
    } else if (Date.now() - Number(existingLock.split(":")[0] || 0) > 120000) {
      locked = await setSettingCAS(env, "import_lock", existingLock, lockToken);
    }
    if (!locked) return fail("正在导入，稍后再试", 409);
    try {
      return await runImport(env, list, today);
    } finally {
      await env.DB.prepare("DELETE FROM settings WHERE key = 'import_lock' AND value = ?").bind(lockToken).run()
        .catch(() => {});
    }
  }
  return fail("接口不存在", 404);
}

async function runImport(env, list, today) {
    const { results: existing } = await env.DB.prepare(
      "SELECT name, start_date, expiry_date, price, currency, cycle_months, status, type FROM subscriptions WHERE deleted_at IS NULL"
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
      // 旧备份兼容只在导入口做：未知 type/status 按订阅/在订（API 直传则严格报错）
      const normalized = { ...item };
      if (normalized.type !== undefined && !["subscription", "buyout"].includes(normalized.type)) normalized.type = "subscription";
      if (normalized.status !== undefined && !["active", "cancelled"].includes(normalized.status)) normalized.status = "active";
      const { value, error } = validateSubscription(normalized, today);
      if (error) { skipped++; continue; }
      const key = keyOf(value);
      const already = existingCounts.get(key) || 0;
      if (already > 0) { existingCounts.set(key, already - 1); duplicates++; continue; }
      const now = Date.now();
      statements.push(env.DB.prepare(
        `INSERT INTO subscriptions (name, category, start_date, expiry_date, cycle_months, price, currency,
          auto_renew, status, reminder_days, payment_method, notes, icon_domain, type, anchor_day, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(value.name, value.category, value.start_date, value.expiry_date, value.cycle_months,
        value.price, value.currency, value.auto_renew, value.status, value.reminder_days,
        value.payment_method, value.notes, value.icon_domain, value.type, value.anchor_day, now, now));
      imported++;
    }
    for (let i = 0; i < statements.length; i += 100) {
      await env.DB.batch(statements.slice(i, i + 100));
    }
    return json({ ok: true, imported, skipped, duplicates, over_limit: overLimit });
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
        // 细节只进日志（Workers Logs 可查），不把表名/绑定错误回给未登录者；
        // 带人话的配置错误（如提醒配置损坏）原样告诉用户该怎么处理
        console.error(JSON.stringify({ event: "api_error", path: url.pathname, error: err.message }));
        const userFacing = /提醒配置|NOTIFY_ENCRYPTION_KEY|数据库迁移/.test(err.message || "");
        return fail(userFacing ? err.message : "服务器出错，稍后再试", 500);
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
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
