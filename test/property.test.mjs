// 属性测试：固定种子随机输入，失败可复现
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, {
  addMonths, diffDays, formatDate, formatPrice, hashPassword, isNotifyTimeDue,
  normalizeCurrency, normalizeIconDomain, normalizeNotifyTime, parseDate,
  parseReminderDays, periodMonths, pickAppStoreIcon, presentSubscription, reminderDue,
  resetSchemaCacheForTests, runReminders, sendNotification, todayInTimezone, validateSubscription,
  verifyPassword,
} from "../src/index.js";

// 固定种子随机工具
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261214);
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const chance = (p) => rand() < p;
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = int(0, i); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const pad = (n) => String(n).padStart(2, "0");
function randomDate() {
  const y = int(2020, 2032), m = int(1, 12);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(int(1, last))}`;
}
function addDaysStr(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const NAMES = ["爱奇艺", "QQ音乐", "Netflix", "iCloud+", "哔哩哔哩", "ChatGPT", "微信", "WPS", "夸克", "Spotify"];
function randomValidSub(today = "2026-12-14") {
  const start = addDaysStr(today, int(-400, 0));
  return {
    name: pick(NAMES) + (chance(0.3) ? int(1, 99) : ""),
    category: pick(["视频", "音乐", "工具", "云存储", ""]),
    type: chance(0.2) ? "buyout" : "subscription",
    start_date: start,
    expiry_date: addDaysStr(start, int(0, 720)),
    cycle_months: int(1, 60),
    price: Math.round(rand() * 50000) / 100,
    currency: pick(["CNY", "USD", "EUR", "GBP", "JPY", "HKD", "TWD"]),
    auto_renew: chance(0.5),
    status: chance(0.2) ? "cancelled" : "active",
    reminder_days: shuffle([0, 1, 3, 7, 14, 30].filter(() => chance(0.6))).join(","),
    payment_method: pick(["支付宝", "微信", "信用卡", ""]),
    notes: chance(0.5) ? "备注" + int(1, 999) : "",
    icon_domain: chance(0.4) ? pick(["iqiyi.com", "netflix.com", "wps.cn"]) : "",
  };
}

// 日期
test("属性·不存在的日期永远存不进去，合法日期往返不变（坏日期 500/存入）", () => {
  for (let i = 0; i < 500; i++) {
    const y = int(2019, 2033), m = int(0, 14), d = int(0, 35);
    const s = `${y}-${pad(m)}-${pad(d)}`;
    const parsed = parseDate(s);
    const real = m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
    assert.equal(!!parsed, real, s);
    if (parsed) assert.equal(formatDate(parsed), s);
  }
  for (const junk of ["", "2026/01/01", "2026-1-1", "abc", null, undefined, 20260101]) {
    assert.equal(parseDate(junk), null, String(junk));
  }
});

test("属性·addMonths 不溢出到下下月、月末收尾、单调递增（1月31日续费）", () => {
  for (let i = 0; i < 500; i++) {
    const start = randomDate();
    const months = int(1, 60);
    const out = addMonths(start, months);
    const [y, m, d] = start.split("-").map(Number);
    const [oy, om, od] = out.split("-").map(Number);
    assert.equal((oy - y) * 12 + (om - m), months, `${start} +${months} = ${out}`);
    const last = new Date(Date.UTC(oy, om, 0)).getUTCDate();
    assert.equal(od, Math.min(d, last), `${start} +${months} = ${out}`);
    assert.ok(addMonths(start, months + 1) > out);
  }
});

test("属性·diffDays 反对称且与加天数互逆", () => {
  for (let i = 0; i < 300; i++) {
    const a = randomDate(), n = int(-1000, 1000);
    assert.equal(diffDays(a, addDaysStr(a, n)), n);
    assert.equal(diffDays(addDaysStr(a, n), a), -n);
  }
});

// 输入校验
test("属性·负数/超大/Infinity/非数字价格永远报错，合法价格按币种取整（负价格能存）", () => {
  const today = "2026-12-14";
  for (let i = 0; i < 300; i++) {
    const base = randomValidSub(today);
    const bad = pick([-1, -0.01, -int(1, 9999), Infinity, -Infinity, NaN, "abc", "12a", {}, [], true,
      base.currency === "JPY" ? 100000001 + int(0, 99999) : 1000001 + int(0, 99999)]);
    assert.ok(validateSubscription({ ...base, price: bad }, today).error, `price=${String(bad)}`);
    const good = validateSubscription(base, today);
    assert.ok(!good.error, JSON.stringify(base));
    if (base.currency === "JPY") assert.ok(Number.isInteger(good.value.price));
    else assert.equal(good.value.price, Math.round(base.price * 100) / 100);
  }
});

test("属性·到期早于开始、周期越界、空名字永远报错（静默钳制/可存）", () => {
  const today = "2026-12-14";
  for (let i = 0; i < 300; i++) {
    const base = { ...randomValidSub(today), type: "subscription" };
    assert.ok(validateSubscription({ ...base, expiry_date: addDaysStr(base.start_date, -int(1, 365)) }, today).error);
    assert.ok(validateSubscription({ ...base, cycle_months: pick([0, -1, 61, 100, "x", NaN]) }, today).error);
    assert.ok(validateSubscription({ ...base, name: pick(["", "   ", null, undefined]) }, today).error);
    assert.ok(validateSubscription({ ...base, start_date: pick(["2026-02-30", "x", "2026/1/1"]) }, today).error);
  }
});

test("属性·提醒天数填错报错不吞，合法写法归一化为降序去重（提醒被吞等于永不提醒）", () => {
  const today = "2026-12-14";
  for (let i = 0; i < 300; i++) {
    const base = { ...randomValidSub(today), type: "subscription" };
    const bad = pick(["7,x,1", "-1", "366", "1.5", "七天", "7;3", {}, []]);
    assert.ok(validateSubscription({ ...base, reminder_days: bad }, today).error, String(bad));
    const tiers = shuffle([0, 1, 3, 7, 7, 30].filter(() => chance(0.7)));
    const sep = pick([",", "，", " ", ", "]);
    const { value, error } = validateSubscription({ ...base, reminder_days: tiers.join(sep) }, today);
    assert.ok(!error);
    assert.deepEqual(value.reminder_days.split(",").filter(Boolean).map(Number),
      [...new Set(tiers)].sort((a, b) => b - a));
  }
  for (let i = 0; i < 200; i++) {
    const raw = Array.from({ length: int(0, 8) }, () => pick([int(-5, 400), "x", int(0, 30)])).join(",");
    const out = parseReminderDays(raw);
    assert.deepEqual(out, [...new Set(out)].sort((a, b) => b - a));
    assert.ok(out.every((n) => n >= 0 && n <= 365));
  }
});

test("属性·auto_renew 只认 true/1，字符串 false 不能存成开", () => {
  const today = "2026-12-14";
  for (let i = 0; i < 100; i++) {
    const base = { ...randomValidSub(today), type: "subscription" };
    for (const off of [false, 0, "false", "true", "1", null, undefined, 2]) {
      assert.equal(validateSubscription({ ...base, auto_renew: off }, today).value.auto_renew, 0, String(off));
    }
    for (const on of [true, 1]) {
      assert.equal(validateSubscription({ ...base, auto_renew: on }, today).value.auto_renew, 1);
    }
  }
});

test("属性·买断恒无到期概念：占位日期/提醒/自动续费/停订全归零（买断被提醒/计月费）", () => {
  const today = "2026-12-14";
  for (let i = 0; i < 200; i++) {
    const input = { ...randomValidSub(today), type: "buyout", status: "cancelled", auto_renew: true, reminder_days: "7,3,1,0" };
    const { value, error } = validateSubscription(input, today);
    assert.ok(!error);
    assert.equal(value.expiry_date, value.start_date);
    assert.equal(value.reminder_days, "");
    assert.equal(value.auto_renew, 0);
    assert.equal(value.status, "active");
    const shown = presentSubscription({ ...value, id: 1 }, today);
    assert.equal(shown.expiry_date, null);
    assert.equal(shown.days_left, null);
    assert.equal(shown.monthly_cost, 0);
  }
});

test("属性·校验结果再校验不变（导入导出往返不漂移），名字截断按字数", () => {
  const today = "2026-12-14";
  for (let i = 0; i < 300; i++) {
    const { value } = validateSubscription(randomValidSub(today), today);
    const again = validateSubscription(value, today);
    assert.ok(!again.error, JSON.stringify(value));
    assert.deepEqual(again.value, value);
  }
  for (let i = 0; i < 50; i++) {
    const name = "订".repeat(int(90, 200)) + "🎉".repeat(int(0, 30));
    const { value } = validateSubscription({ ...randomValidSub(today), name }, today);
    assert.ok([...value.name].length <= 100);
  }
});

// 币种
test("属性·币种归一化幂等，旧符号/中文名对上代码，未知归人民币不丢条目", () => {
  const aliases = { "¥": "CNY", "￥": "CNY", "元": "CNY", RMB: "CNY", "人民币": "CNY", $: "USD", "美元": "USD",
    "€": "EUR", "£": "GBP", "JP¥": "JPY", "円": "JPY", "HK$": "HKD", "NT$": "TWD" };
  for (const [raw, code] of Object.entries(aliases)) assert.equal(normalizeCurrency(raw), code, raw);
  for (let i = 0; i < 200; i++) {
    const raw = pick(["CNY", "usd", " Eur ", "KRW", "", null, undefined, "比特币", int(1, 999)]);
    const once = normalizeCurrency(raw);
    assert.equal(normalizeCurrency(once), once);
    assert.ok(["CNY", "USD", "EUR", "GBP", "JPY", "HKD", "TWD"].includes(once));
  }
});

test("属性·formatPrice 带对符号，日元永无小数且与人民币区分", () => {
  const symbols = { CNY: "¥", USD: "$", EUR: "€", GBP: "£", JPY: "JP¥", HKD: "HK$", TWD: "NT$" };
  for (let i = 0; i < 200; i++) {
    const code = pick(Object.keys(symbols));
    const text = formatPrice(code, Math.round(rand() * 100000) / 100);
    assert.ok(text.startsWith(symbols[code]), text);
    if (code === "JPY") assert.ok(!text.includes("."), text);
  }
});

// 图标
test("属性·图标域名结果要么为空要么是干净域名，IP/localhost/带路径永不放行", () => {
  const domainRe = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
  for (let i = 0; i < 400; i++) {
    const junk = pick([
      `${int(0, 255)}.${int(0, 255)}.${int(0, 255)}.${int(0, 255)}`, "localhost", "x.local",
      "a.com/path", "a.com:8080", "https://a.com/x?y=1", "a_b.com", "-a.com", "a..com",
      "iqiyi.com", "www.netflix.com", "HTTPS://WPS.CN/", "a".repeat(int(90, 130)) + ".com", "", null,
    ]);
    const out = normalizeIconDomain(junk);
    assert.ok(out === "" || domainRe.test(out), `${junk} -> ${out}`);
    assert.equal(normalizeIconDomain(out), out);
  }
  for (const ip of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "localhost"]) {
    assert.equal(normalizeIconDomain(ip), "");
  }
});

test("属性·App Store 图标完全同名优先于前缀，顺序打乱结果不变（微信拿到微信读书）", () => {
  for (let i = 0; i < 200; i++) {
    const name = pick(NAMES);
    const results = shuffle([
      { trackName: name, artworkUrl100: "https://img/exact/100x100bb.jpg" },
      { trackName: name + "读书", artworkUrl100: "https://img/prefix/100x100bb.jpg" },
      { trackName: "毫不相干", artworkUrl100: "https://img/other/100x100bb.jpg" },
    ]);
    assert.equal(pickAppStoreIcon(name, results), "https://img/exact/256x256bb.jpg", name);
  }
});

test("属性·结果名不是以订阅名开头永不匹配，后缀剥干净（QQ音乐拿到 QQ）", () => {
  for (let i = 0; i < 200; i++) {
    const suffix = pick(["会员", "VIP", "Plus", "订阅", "年卡", "月卡", "会员年卡", ""]);
    const name = pick(["爱奇艺", "腾讯视频", "优酷"]) + suffix;
    const results = shuffle([
      { trackName: name.replace(/(会员|vip|plus|订阅|年卡|月卡)+$/i, ""), artworkUrl100: "https://img/a/100x100bb.jpg" },
      { trackName: "QQ", artworkUrl100: "https://img/qq/100x100bb.jpg" },
    ]);
    assert.equal(pickAppStoreIcon(name, results), "https://img/a/256x256bb.jpg", name);
  }
  assert.equal(pickAppStoreIcon("QQ音乐", [{ trackName: "QQ", artworkUrl100: "https://img/qq/100x100bb.jpg" }]), "");
  assert.equal(pickAppStoreIcon("不存在的应用", []), "");
});

// 提醒
test("属性·reminderDue 档位恒在用户设定内、不早于剩余天数，过期只认 0 档", () => {
  const today = "2026-12-14";
  for (let i = 0; i < 800; i++) {
    const tiers = [0, 1, 3, 7, 14, 30].filter(() => chance(0.5));
    const daysLeft = int(-60, 60);
    const sub = {
      type: chance(0.15) ? "buyout" : "subscription",
      status: chance(0.15) ? "cancelled" : "active",
      expiry_date: addDaysStr(today, daysLeft),
      reminder_days: tiers.join(","),
    };
    const hit = reminderDue(sub, today);
    if (sub.type === "buyout" || sub.status !== "active" || !tiers.length) {
      assert.equal(hit, null, JSON.stringify(sub));
    } else if (daysLeft < 0) {
      if (tiers.includes(0)) assert.deepEqual(hit, { daysLeft, tier: 0 });
      else assert.equal(hit, null, JSON.stringify(sub));
    } else {
      const eligible = tiers.filter((t) => t >= daysLeft);
      if (!eligible.length) assert.equal(hit, null, JSON.stringify(sub));
      else assert.deepEqual(hit, { daysLeft, tier: Math.min(...eligible) });
    }
  }
});

test("属性·presentSubscription 月均与剩余天数恒对得上", () => {
  const today = "2026-12-14";
  for (let i = 0; i < 300; i++) {
    const { value } = validateSubscription({ ...randomValidSub(today), type: "subscription" }, today);
    const shown = presentSubscription({ ...value, id: int(1, 9999) }, today);
    assert.equal(shown.days_left, diffDays(today, value.expiry_date));
    const months = periodMonths(value.start_date, value.expiry_date);
    assert.equal(shown.monthly_cost, months > 0 ? +(value.price / months).toFixed(2) : value.price);
    assert.equal(shown.auto_renew, !!value.auto_renew);
  }
});

// 推送时间
test("属性·推送时间只认整 5 分钟，窗口恒为到点后 60 分钟", () => {
  for (let i = 0; i < 300; i++) {
    const h = int(0, 25), m = int(0, 65);
    const s = `${pad(h)}:${pad(m)}`;
    const valid = h <= 23 && m <= 59 && m % 5 === 0;
    assert.equal(normalizeNotifyTime(s), valid ? s : null, s);
  }
  for (const target of ["00:00", "09:00", "10:00", "20:30", "23:55"]) {
    let dueMinutes = 0;
    for (let minute = 0; minute < 1440; minute += 5) {
      const now = new Date(Date.UTC(2026, 11, 14, 0, minute - 8 * 60));
      if (isNotifyTimeDue(now, "Asia/Shanghai", target)) dueMinutes += 5;
    }
    // 跨午夜窗口仍为 60 分钟
    assert.equal(dueMinutes, 60, target);
  }
});

// 接口测试与 D1 语句计数
class FakeD1 {
  constructor() { this.db = new DatabaseSync(":memory:"); this.rounds = 0; }
  prepare(sql) {
    const db = this.db, self = this;
    let params = [];
    const stmt = {
      bind(...p) { params = p; return stmt; },
      async first() { self.rounds++; const row = db.prepare(sql).get(...params); return row ? { ...row } : null; },
      async all() { self.rounds++; return { results: db.prepare(sql).all(...params).map((r) => ({ ...r })) }; },
      async run() {
        if (/^\s*SELECT/i.test(sql) || /RETURNING/i.test(sql)) {
          const rows = db.prepare(sql).all(...params).map((r) => ({ ...r }));
          return { results: rows, meta: { changes: rows.length, last_row_id: 0 } };
        }
        const info = db.prepare(sql).run(...params);
        return { results: [], meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
      },
    };
    return stmt;
  }
  async batch(stmts) { this.rounds++; const out = []; for (const s of stmts) out.push(await s.run()); return out; }
}
function makeEnv() {
  resetSchemaCacheForTests(); // 新假数据库要重新建表
  return { DB: new FakeD1(), TIMEZONE: "Asia/Shanghai", ASSETS: { fetch: async () => new Response("ok") } };
}
async function call(env, path, { method = "GET", body, cookie, headers = {}, rawBody } = {}) {
  const res = await worker.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  }), env);
  const data = await res.clone().json().catch(() => ({}));
  const setCookie = res.headers.get("set-cookie") || "";
  return { status: res.status, data, headers: res.headers, cookie: setCookie.split(";")[0] || cookie };
}
async function setupEnv() {
  const env = makeEnv();
  const { cookie } = await call(env, "/api/setup", { method: "POST", body: { password: "secret123" } });
  return { env, cookie };
}
function mockFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; };
}

test("属性·导入计数恒守恒、重复导入不翻倍、同键多条不丢（去重误杀/翻倍）", async () => {
  const today = todayInTimezone();
  for (let round = 0; round < 8; round++) {
    const { env, cookie } = await setupEnv();
    const pool = Array.from({ length: int(2, 5) }, () => randomValidSub(today));
    const list = [];
    for (let i = 0; i < int(5, 30); i++) {
      list.push(chance(0.15) ? pick([null, 42, { name: "" }, { ...randomValidSub(today), price: -5 }]) : pick(pool));
    }
    const validCount = list.filter((x) => x && typeof x === "object" && !validateSubscription(x, today).error).length;
    const first = await call(env, "/api/import", { method: "POST", cookie, body: { subscriptions: list } });
    assert.equal(first.data.imported + first.data.duplicates + first.data.skipped, list.length);
    assert.equal(first.data.imported, validCount);
    const second = await call(env, "/api/import", { method: "POST", cookie, body: { subscriptions: list } });
    assert.equal(second.data.imported, 0);
    assert.equal(second.data.duplicates, validCount);
    const { data } = await call(env, "/api/subscriptions", { cookie });
    assert.equal(data.subscriptions.length, validCount);
  }
});

test("属性·导出再导入到新库，条目多重集不变", async () => {
  const today = todayInTimezone();
  const a = await setupEnv();
  const subs = Array.from({ length: 12 }, () => randomValidSub(today));
  await call(a.env, "/api/import", { method: "POST", cookie: a.cookie, body: { subscriptions: subs } });
  const exported = (await call(a.env, "/api/export", { cookie: a.cookie })).data.subscriptions;
  const b = await setupEnv();
  const res = await call(b.env, "/api/import", { method: "POST", cookie: b.cookie, body: { subscriptions: exported } });
  assert.equal(res.data.imported, exported.length);
  const key = (s) => [s.name, s.start_date, s.expiry_date, s.price, s.currency, s.cycle_months, s.status, s.type].join("|");
  const reExported = (await call(b.env, "/api/export", { cookie: b.cookie })).data.subscriptions;
  assert.deepEqual(reExported.map(key).sort(), exported.map(key).sort());
});

test("属性·PUT 只改传了的字段，其余原样（部分更新覆盖别处改动）", async () => {
  const today = todayInTimezone();
  const { env, cookie } = await setupEnv();
  const created = (await call(env, "/api/subscriptions", {
    method: "POST", cookie, body: { ...randomValidSub(today), type: "subscription", status: "active" },
  })).data.subscription;
  let current = created;
  for (let i = 0; i < 20; i++) {
    const field = pick(["notes", "category", "payment_method", "price", "status"]);
    const patch = field === "price" ? { price: int(0, 200) }
      : field === "status" ? { status: current.status === "active" ? "cancelled" : "active" }
      : { [field]: "改" + int(1, 9999) };
    const { status, data } = await call(env, `/api/subscriptions/${created.id}`, { method: "PUT", cookie, body: patch });
    assert.equal(status, 200, JSON.stringify(data));
    for (const k of ["name", "start_date", "expiry_date", "cycle_months", "currency", "reminder_days", "icon_domain", "type"]) {
      assert.deepEqual(data.subscription[k], current[k], `${field} 顺带改了 ${k}`);
    }
    current = data.subscription;
  }
});

test("属性·续费恒从 max(今天,原到期日) 顺延且开始日同步，买断续费恒拒绝", async () => {
  const today = todayInTimezone();
  const { env, cookie } = await setupEnv();
  for (let i = 0; i < 15; i++) {
    const expiry = addDaysStr(today, int(-90, 90));
    const cycle = int(1, 24);
    const created = (await call(env, "/api/subscriptions", {
      method: "POST", cookie,
      body: { name: "续费" + i, type: "subscription", start_date: addDaysStr(expiry, -cycle * 30), expiry_date: expiry, cycle_months: cycle, price: 10, status: "cancelled" },
    })).data.subscription;
    const { data } = await call(env, `/api/subscriptions/${created.id}/renew`, { method: "POST", cookie, body: {} });
    const base = expiry >= today ? expiry : today;
    assert.equal(data.subscription.start_date, base);
    // 续费顺延一个实际跨度
    const [csy, csm, csd] = created.start_date.split("-").map(Number);
    const manualSpan = expiry !== addMonths(created.start_date, cycle)
      && !((created.anchor_day || 0) >= 29 && csd === new Date(Date.UTC(csy, csm, 0)).getUTCDate()
        && expiry === addMonths(created.start_date, cycle, created.anchor_day));
    const renewAnchor = expiry >= today ? (created.anchor_day || 0) : Number(today.slice(8, 10));
    assert.equal(data.subscription.expiry_date,
      manualSpan ? addDaysStr(base, cycle * 30) : addMonths(base, cycle, renewAnchor));
    assert.equal(data.subscription.status, "active");
  }
  const buyout = (await call(env, "/api/subscriptions", {
    method: "POST", cookie, body: { name: "买断", type: "buyout", start_date: today, price: 99 },
  })).data.subscription;
  assert.equal((await call(env, `/api/subscriptions/${buyout.id}/renew`, { method: "POST", cookie, body: {} })).status, 400);
  assert.equal((await call(env, `/api/subscriptions/${buyout.id}`, { method: "PUT", cookie, body: { status: "cancelled" } })).status, 400);
});

test("属性·坏请求永不改已存设置（坏 JSON 关渠道/异源 CSRF/坏渠道/密钥类型）", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "telegram", bot_token: "tok", chat_id: "42", notify_time: "10:00" } });
  const before = (await call(env, "/api/settings", { cookie })).data.notify;
  const attacks = [
    () => call(env, "/api/settings", { method: "POST", cookie, rawBody: "{坏json" }),
    () => call(env, "/api/settings", { method: "POST", cookie, body: {} }),
    () => call(env, "/api/settings", { method: "POST", cookie, body: { channel: "不存在的渠道" } }),
    () => call(env, "/api/settings", { method: "POST", cookie, body: { channel: "telegram", bot_token: { x: 1 } } }),
    () => call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", webhook: "http://example.com/hook" } }),
    () => call(env, "/api/settings", { method: "POST", cookie, body: { channel: "telegram", notify_time: "10:03" } }),
    () => call(env, "/api/settings", { method: "POST", cookie, body: { channel: "none" }, headers: { origin: "https://evil.axcs.top" } }),
    () => call(env, "/api/settings", { method: "POST", cookie, body: { channel: "none" }, headers: { origin: "null" } }),
  ];
  for (const attack of shuffle(attacks)) {
    const res = await attack();
    assert.ok(res.status >= 400, `应拒绝，实际 ${res.status}`);
    assert.deepEqual((await call(env, "/api/settings", { cookie })).data.notify, before);
  }
});

test("属性·密钥留空不改、null 清除，渠道分开存不串（清不掉/串字段）", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=a" } });
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", webhook: "https://example.com/hook", wecom_webhook: "" } });
  let notify = (await call(env, "/api/settings", { cookie })).data.notify;
  assert.equal(notify.has_wecom_webhook, true);
  assert.equal(notify.has_webhook, true);
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", wecom_webhook: null } });
  notify = (await call(env, "/api/settings", { cookie })).data.notify;
  assert.equal(notify.has_wecom_webhook, false);
  assert.equal(notify.has_webhook, true);
});

test("属性·登录限速：10 次错后连对密码也锁，成功清计数（并行绕过）", async () => {
  const { env } = await setupEnv();
  for (let i = 0; i < 10; i++) {
    const res = await call(env, "/api/login", { method: "POST", body: { password: "wrong" + i } });
    assert.equal(res.status, 401);
  }
  assert.equal((await call(env, "/api/login", { method: "POST", body: { password: "secret123" } })).status, 429);
  const fresh = await setupEnv();
  await call(fresh.env, "/api/login", { method: "POST", body: { password: "wrong" } });
  assert.equal((await call(fresh.env, "/api/login", { method: "POST", body: { password: "secret123" } })).status, 200);
  for (let i = 0; i < 10; i++) {
    assert.equal((await call(fresh.env, "/api/login", { method: "POST", body: { password: "wrong" + i } })).status, 401);
  }
});

test("属性·会话库里只有哈希，篡改/登出后令牌恒失效", async () => {
  const { env, cookie } = await setupEnv();
  const token = cookie.split("=")[1];
  const rows = env.DB.db.prepare("SELECT token FROM sessions").all();
  assert.ok(rows.length >= 1 && rows.every((r) => r.token !== token && /^[0-9a-f]{64}$/.test(r.token)));
  for (let i = 0; i < 10; i++) {
    const tampered = token.slice(0, -1) + pick("0123456789abcdef".split("").filter((c) => c !== token.at(-1)));
    assert.equal((await call(env, "/api/subscriptions", { cookie: `session=${tampered}` })).status, 401);
  }
  await call(env, "/api/logout", { method: "POST", cookie });
  assert.equal((await call(env, "/api/subscriptions", { cookie })).status, 401);
});

test("属性·并行设密码恰好一个成功（setup 并发覆盖）", async () => {
  const env = makeEnv();
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    call(env, "/api/setup", { method: "POST", body: { password: "password" + i } })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 5);
});

test("属性·密码哈希往返：对的过、改一位不过", async () => {
  for (let i = 0; i < 5; i++) {
    const pw = "pw-" + int(100000, 999999) + pick(["!", "中文", ""]);
    const stored = await hashPassword(pw);
    assert.ok(await verifyPassword(pw, stored));
    assert.ok(!(await verifyPassword(pw + "x", stored)));
    assert.ok(!(await verifyPassword("", stored)));
  }
});

test("属性·图标只透传位图且带安全头，非位图恒 404（SVG 同源脚本）", async () => {
  const { env, cookie } = await setupEnv();
  for (const type of ["image/svg+xml", "application/octet-stream", "text/html", "image/pngx", ""]) {
    const restore = mockFetch(async () => new Response("<svg/>", { headers: { "content-type": type } }));
    try {
      const res = await call(env, "/api/icon?domain=example.com", { cookie });
      assert.equal(res.status, 404, type);
    } finally { restore(); }
  }
  for (const type of ["image/png", "image/jpeg", "image/webp", "image/x-icon"]) {
    const restore = mockFetch(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": type } }));
    try {
      const res = await call(env, "/api/icon?domain=example.com", { cookie });
      assert.equal(res.status, 200, type);
      assert.equal(res.headers.get("content-security-policy"), "sandbox");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    } finally { restore(); }
  }
});

test("属性·渠道业务失败不判成功（Telegram ok:false 等）", async () => {
  const cases = [
    [{ channel: "telegram", bot_token: "t", chat_id: "1" }, { ok: false, description: "bad" }, false],
    [{ channel: "telegram", bot_token: "t", chat_id: "1" }, { ok: true }, true],
    [{ channel: "pushplus", token: "t" }, { code: 500, msg: "x" }, false],
    [{ channel: "pushplus", token: "t" }, { code: 200 }, true],
    [{ channel: "serverchan", sendkey: "t" }, { code: 40001, message: "x" }, false],
    [{ channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/x" }, { errcode: 93000, errmsg: "x" }, false],
    [{ channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/x" }, { errcode: 0 }, true],
    [{ channel: "bark", bark_key: "k" }, { code: 400, message: "bad key" }, false],
    [{ channel: "bark", bark_key: "k" }, { code: 200, message: "success" }, true],
  ];
  for (const [config, payload, ok] of cases) {
    const restore = mockFetch(async () => Response.json(payload));
    try { assert.equal((await sendNotification(config, "t", "b")).ok, ok, JSON.stringify(payload)); }
    finally { restore(); }
  }
  const restore = mockFetch(async () => { throw new Error("连不上"); });
  try { assert.equal((await sendNotification({ channel: "webhook", webhook: "https://example.com" }, "t", "b")).ok, false); }
  finally { restore(); }
  // 已知渠道返回 200 但正文不是 JSON（反代错误页等）不能判成功，否则提醒标记已发后丢失；
  // JSON 里缺成功标志同样算失败。通用 webhook 没有统一标志，2xx 就算送达。
  const rawCases = [
    [{ channel: "telegram", bot_token: "t", chat_id: "1" }, "<html>ok</html>", false],
    [{ channel: "pushplus", token: "t" }, "<html>ok</html>", false],
    [{ channel: "serverchan", sendkey: "t" }, "<html>ok</html>", false],
    [{ channel: "serverchan", sendkey: "t" }, "{}", false],
    [{ channel: "serverchan", sendkey: "t" }, '{"code":0}', true],
    [{ channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/x" }, "<html>ok</html>", false],
    [{ channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/x" }, "{}", false],
    [{ channel: "bark", bark_key: "k" }, "<html>ok</html>", false],
    [{ channel: "webhook", webhook: "https://example.com" }, "<html>ok</html>", true],
  ];
  for (const [config, text, ok] of rawCases) {
    const restoreRaw = mockFetch(async () => new Response(text));
    try { assert.equal((await sendNotification(config, "t", "b")).ok, ok, config.channel + " " + text); }
    finally { restoreRaw(); }
  }
});

test("属性·部署查加密钥匙失败时中止，不覆盖已有钥匙", async () => {
  const { readFileSync } = await import("node:fs");
  const deploy = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8");
  assert.ok(deploy.includes('if ! secrets_json="$(npx --no-install wrangler secret list --format json)"'),
    "先单独查已有钥匙并检查退出码");
  assert.ok(!deploy.includes("wrangler secret list --format json | grep"),
    "不能用管道判断钥匙存无，查询失败会被误判没钥匙");
});

test("属性·提醒分片每片不超渠道上限且每条恰好送达一次，失败只重试失败片", async () => {
  const today = todayInTimezone();
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=a" } });
  const count = 90;
  for (let i = 0; i < count; i++) {
    await call(env, "/api/subscriptions", {
      method: "POST", cookie,
      body: { name: "应用" + i + "订".repeat(int(0, 20)), type: "subscription", start_date: addDaysStr(today, -30), expiry_date: today, cycle_months: 1, price: int(1, 99), reminder_days: "0" },
    });
  }
  const sent = [];
  let failNext = true;
  const restore = mockFetch(async (url, opts) => {
    const content = JSON.parse(opts.body).text.content;
    if (failNext) { failNext = false; return new Response("err", { status: 500 }); }
    sent.push(content);
    return Response.json({ errcode: 0 });
  });
  try {
    const first = await runReminders(env);
    assert.equal(first.ok, false);
    const second = await runReminders(env);
    assert.equal(second.ok, true);
    const third = await runReminders(env);
    assert.equal(third.sent, 0);
  } finally { restore(); }
  for (const content of sent) assert.ok(new TextEncoder().encode(content).length <= 2048);
  const lines = sent.flatMap((c) => c.split("\n").filter((l) => l.startsWith("•")));
  assert.equal(lines.length, count);
  assert.equal(new Set(lines).size, count);
});

test("属性·http 恒 308 跳 https 且路径不变，localhost 不跳", async () => {
  const env = makeEnv();
  for (let i = 0; i < 20; i++) {
    const path = pick(["/", "/api/status", "/api/subscriptions", "/x?y=" + int(1, 99)]);
    const res = await worker.fetch(new Request(`http://sub.example.com${path}`), env);
    assert.equal(res.status, 308);
    assert.equal(res.headers.get("location"), `https://sub.example.com${path}`);
  }
  const local = await worker.fetch(new Request("http://localhost/api/status"), env);
  assert.notEqual(local.status, 308);
});

test("属性·老库币种符号迁移为代码，迁移后冷请求只查一次版本标记", async () => {
  const a = await setupEnv();
  const today = todayInTimezone();
  await call(a.env, "/api/subscriptions", { method: "POST", cookie: a.cookie, body: { name: "旧", start_date: today, expiry_date: addDaysStr(today, 30), price: 10, currency: "CNY" } });
  a.env.DB.db.prepare("UPDATE subscriptions SET currency = '¥'").run();
  a.env.DB.db.prepare("DELETE FROM settings WHERE key = 'schema_version'").run();
  resetSchemaCacheForTests(); // 清缓存，模拟冷启动迁移
  const res = await call(a.env, "/api/subscriptions", { cookie: a.cookie });
  assert.equal(res.data.subscriptions[0].currency, "CNY");
  const stored = a.env.DB.db.prepare("SELECT currency FROM subscriptions").get();
  assert.equal(stored.currency, "CNY");
});

test("速度预算·热请求 D1 往返不超标（首页列表/增删改/登录）", async () => {
  const today = todayInTimezone();
  const { env, cookie } = await setupEnv();
  const created = (await call(env, "/api/subscriptions", {
    method: "POST", cookie, body: { name: "测速", start_date: today, expiry_date: addDaysStr(today, 30), price: 10 },
  })).data.subscription;
  const measure = async (fn) => { env.DB.rounds = 0; await fn(); return env.DB.rounds; };
  // rounds 按语句数计，不等于 D1 往返次数
  assert.ok(await measure(() => call(env, "/api/subscriptions", { cookie })) <= 2, "列表");
  assert.ok(await measure(() => call(env, "/api/status", { cookie })) <= 2, "状态");
  assert.ok(await measure(() => call(env, `/api/subscriptions/${created.id}`, { method: "PUT", cookie, body: { notes: "x" } })) <= 3, "编辑");
  assert.ok(await measure(() => call(env, `/api/subscriptions/${created.id}/renew`, { method: "POST", cookie, body: {} })) <= 3, "续费");
  assert.ok(await measure(() => call(env, "/api/login", { method: "POST", body: { password: "wrong" } })) <= 1, "登录失败");
  assert.ok(await measure(() => call(env, `/api/subscriptions/${created.id}`, { method: "DELETE", cookie })) <= 2, "删除");
});

test("属性·月末锚点续费不漂移（1月31日续两次回3月31日）", () => {
  for (let i = 0; i < 200; i++) {
    const y = int(2024, 2032), anchor = int(28, 31), cycle = pick([1, 3, 6, 12]);
    let date = `${y}-01-${pad(Math.min(anchor, 31))}`;
    for (let step = 0; step < 24; step++) {
      date = addMonths(date, cycle, anchor);
      const [yy, mm, dd] = date.split("-").map(Number);
      const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      assert.equal(dd, Math.min(anchor, last), `${date} anchor=${anchor}`);
    }
  }
  assert.equal(addMonths("2027-01-31", 1, 31), "2027-02-28");
  assert.equal(addMonths("2027-02-28", 1, 31), "2027-03-31");
});

test("属性·乐观锁：旧 updated_at 的编辑/续费/删除恒 409 且不改数据", async () => {
  const today = todayInTimezone();
  const { env, cookie } = await setupEnv();
  const created = (await call(env, "/api/subscriptions", {
    method: "POST", cookie,
    body: { name: "锁", start_date: today, expiry_date: addDaysStr(today, 30), price: 10 },
  })).data.subscription;
  const stale = created.updated_at - 1000;
  for (const attempt of [
    () => call(env, `/api/subscriptions/${created.id}`, { method: "PUT", cookie, body: { notes: "旧", expected_updated_at: stale } }),
    () => call(env, `/api/subscriptions/${created.id}/renew`, { method: "POST", cookie, body: { expected_updated_at: stale } }),
    () => call(env, `/api/subscriptions/${created.id}`, { method: "DELETE", cookie, body: { expected_updated_at: stale } }),
  ]) {
    assert.equal((await attempt()).status, 409);
  }
  const after = (await call(env, "/api/subscriptions", { cookie })).data.subscriptions[0];
  assert.equal(after.expiry_date, created.expiry_date);
  assert.equal(after.notes, "");
  // 正确版本可续费；删除后返回 404
  const ok = await call(env, `/api/subscriptions/${created.id}/renew`, {
    method: "POST", cookie, body: { expected_updated_at: created.updated_at },
  });
  assert.equal(ok.status, 200);
  await call(env, `/api/subscriptions/${created.id}`, { method: "DELETE", cookie });
  assert.equal((await call(env, `/api/subscriptions/${created.id}`, {
    method: "PUT", cookie, body: { notes: "x", expected_updated_at: ok.data.subscription.updated_at },
  })).status, 404);
  assert.equal((await call(env, `/api/subscriptions/${created.id}/renew`, { method: "POST", cookie, body: {} })).status, 404);
});

test("属性·校验严格化：对象名字/大小写枚举/小数周期/年份9999 恒拒绝", () => {
  const base = { name: "x", start_date: "2026-12-14", expiry_date: "2027-01-14", cycle_months: 1, price: 1 };
  for (const bad of [
    { ...base, name: {} }, { ...base, name: [] }, { ...base, category: {} },
    { ...base, type: "BUYOUT" }, { ...base, status: "Cancelled" },
    { ...base, cycle_months: 1.9 }, { ...base, cycle_months: "1abc" },
    { ...base, expiry_date: "9999-12-01" }, { ...base, start_date: "1999-01-01" },
    { ...base, icon_domain: {} }, { ...base, notes: true },
  ]) {
    assert.ok(validateSubscription(bad, "2026-12-14").error, JSON.stringify(bad));
  }
  assert.equal(validateSubscription({ ...base, cycle_months: "3" }, "2026-12-14").value.cycle_months, 3);
});

test("属性·超大请求体恒 413，密码超长不进哈希", async () => {
  const { env, cookie } = await setupEnv();
  const big = JSON.stringify({ name: "x".repeat(70 * 1024) });
  assert.equal((await call(env, "/api/subscriptions", { method: "POST", cookie, rawBody: big })).status, 413);
  assert.equal((await call(env, "/api/login", { method: "POST", body: { password: "x".repeat(300) } })).status, 401);
});

test("属性·改密码猜当前密码限速，改密后旧会话恒失效", async () => {
  const { env, cookie } = await setupEnv();
  let last;
  for (let i = 0; i < 12; i++) {
    last = await call(env, "/api/password", {
      method: "POST", cookie,
      body: { current_password: "wrong-" + i, new_password: "newsecret123" },
      headers: { "cf-connecting-ip": "2001:db8:1:2::" + i.toString(16) },
    });
  }
  assert.equal(last.status, 429); // IPv6 同 /64 换地址也算同一来源
  const { env: env2, cookie: cookie2 } = await setupEnv();
  const changed = await call(env2, "/api/password", {
    method: "POST", cookie: cookie2,
    body: { current_password: "secret123", new_password: "newsecret123" },
  });
  assert.equal(changed.status, 200);
  assert.equal((await call(env2, "/api/subscriptions", { cookie: cookie2 })).status, 401);
  assert.equal((await call(env2, "/api/subscriptions", { cookie: changed.cookie })).status, 200);
  assert.equal((await call(env2, "/api/login", { method: "POST", body: { password: "secret123" } })).status, 401);
});

test("属性·旧 SHA-256 哈希登录后自动升级为 PBKDF2", async () => {
  const { env } = await setupEnv();
  const salt = "abcd1234";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":secret123"));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  env.DB.db.prepare("UPDATE settings SET value = ? WHERE key = 'password_hash'").run(`${salt}:${hex}`);
  assert.equal((await call(env, "/api/login", { method: "POST", body: { password: "secret123" } })).status, 200);
  const stored = env.DB.db.prepare("SELECT value FROM settings WHERE key = 'password_hash'").get().value;
  assert.ok(stored.startsWith("pbkdf2$"), stored.slice(0, 20));
  assert.equal(await verifyPassword("secret123", "pbkdf2$abc$zz$yy"), false);
  assert.equal(await verifyPassword("secret123", "pbkdf2$100000$abc$" + "0".repeat(64)), false);
});

test("属性·通知配置加密存储：库里无明文密钥，读回一致，丢钥匙明确报错", async () => {
  const { env, cookie } = await setupEnv();
  env.NOTIFY_ENCRYPTION_KEY = "test-key-please-rotate";
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "telegram", bot_token: "123456:SECRET-TOKEN", chat_id: "-1001", notify_time: "10:00" },
  });
  const raw = env.DB.db.prepare("SELECT value FROM settings WHERE key = 'notify_config'").get().value;
  assert.ok(raw.startsWith("enc:v1:"), raw.slice(0, 20));
  assert.ok(!raw.includes("SECRET-TOKEN"));
  const got = await call(env, "/api/settings", { cookie });
  assert.equal(got.data.notify.has_bot_token, true);
  assert.equal(got.data.notify.notify_time, "10:00");
  delete env.NOTIFY_ENCRYPTION_KEY;
  const lost = await call(env, "/api/settings", { cookie });
  assert.equal(lost.status, 500);
  assert.match(lost.data.error, /NOTIFY_ENCRYPTION_KEY/);
});

test("属性·通知配置损坏恒明确报错，不静默变不提醒", async () => {
  const { env, cookie } = await setupEnv();
  env.DB.db.prepare("INSERT INTO settings (key, value) VALUES ('notify_config', 'null') ON CONFLICT(key) DO UPDATE SET value = 'null'").run();
  const res = await call(env, "/api/settings", { cookie });
  assert.equal(res.status, 500);
  assert.match(res.data.error, /损坏/);
  const save = await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "none" } });
  assert.equal(save.status, 500);
});

test("属性·并发导入同一备份不翻倍（导入锁）", async () => {
  const today = todayInTimezone();
  const { env, cookie } = await setupEnv();
  const list = Array.from({ length: 5 }, (_, i) => ({
    name: "并发" + i, start_date: today, expiry_date: addDaysStr(today, 30), price: 10,
  }));
  const [a, b] = await Promise.all([
    call(env, "/api/import", { method: "POST", cookie, body: { subscriptions: list } }),
    call(env, "/api/import", { method: "POST", cookie, body: { subscriptions: list } }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.ok(statuses[0] === 200 && (statuses[1] === 200 || statuses[1] === 409), statuses.join(","));
  const subs = (await call(env, "/api/subscriptions", { cookie })).data.subscriptions;
  assert.equal(subs.length, 5);
});

test("属性·提醒占位崩溃回收：未确认占位超15分钟重发，已确认不重发", async () => {
  const { env, cookie } = await setupEnv();
  const today = todayInTimezone();
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "webhook", webhook: "https://example.com/hook", notify_time: "09:00" },
  });
  const created = (await call(env, "/api/subscriptions", {
    method: "POST", cookie,
    body: { name: "回收", start_date: today, expiry_date: addDaysStr(today, 3), price: 1, reminder_days: "3" },
  })).data.subscription;
  // 造一条超时未确认的提醒占位
  env.DB.db.prepare(
    "INSERT INTO reminder_log (subscription_id, expiry_date, days_left, sent_date, claimed_at, sent) VALUES (?, ?, 3, ?, ?, 0)"
  ).run(created.id, created.expiry_date, today, Date.now() - 20 * 60000);
  let sent = 0;
  const restore = mockFetch(async () => { sent++; return new Response("{}", { status: 200 }); });
  try {
    const first = await runReminders(env);
    assert.equal(first.sent, 1);
    const second = await runReminders(env);
    assert.equal(second.sent, 0);
    assert.equal(sent, 1);
  } finally { restore(); }
});

test("属性·CSP 哈希与内联脚本恒一致（改内联脚本必须同步 _headers）", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1);
  for (const script of scripts) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
    const hash = "sha256-" + Buffer.from(digest).toString("base64");
    assert.ok(headers.includes(hash), `CSP 缺哈希 ${hash}`);
  }
  assert.ok(!/ on(load|error|click)=/.test(html), "页面不许有内联事件处理器");
  const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(!/ on(load|error)=/.test(appJs), "app.js 不许拼内联事件处理器");
});

test("属性·前端 logic 与后端 addMonths/币种恒一致", async () => {
  const logic = await import("../public/logic.js");
  for (let i = 0; i < 300; i++) {
    const date = randomDate(), months = int(1, 36), anchor = int(0, 31);
    assert.equal(logic.addMonths(date, months, anchor), addMonths(date, months, anchor), `${date}+${months}@${anchor}`);
    const currency = pick(["CNY", "USD", "JPY", "¥", "$", "JP¥", "xxx", ""]);
    assert.equal(logic.normalizeCurrency(currency), normalizeCurrency(currency), currency);
  }
});

test("属性·启用加密后明文配置读到即自动加密，内容不变", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "telegram", bot_token: "123456:PLAIN-TOKEN", chat_id: "-1001", notify_time: "10:00" },
  });
  let raw = env.DB.db.prepare("SELECT value FROM settings WHERE key = 'notify_config'").get().value;
  assert.ok(raw.includes("PLAIN-TOKEN"));
  env.NOTIFY_ENCRYPTION_KEY = "auto-generated-key";
  const got = await call(env, "/api/settings", { cookie });
  assert.equal(got.data.notify.has_bot_token, true);
  raw = env.DB.db.prepare("SELECT value FROM settings WHERE key = 'notify_config'").get().value;
  assert.ok(raw.startsWith("enc:v1:") && !raw.includes("PLAIN-TOKEN"));
});

test("属性·支出趋势跟随所选币种，不锁死主币种", async () => {
  const { readFileSync } = await import("node:fs");
  const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const trendBlock = appJs.slice(appJs.indexOf("const now = new Date();"), appJs.indexOf("const total = allCats.reduce"));
  assert.ok(trendBlock.includes("!== selectedCurrency"));
  assert.ok(!trendBlock.includes("primary"), "趋势计算不许再引用主币种");
  assert.ok(appJs.includes("近 6 个月每月支出（${selectedLabel}）"), "趋势副标题要标所选币种");
});

test("属性·编辑/停订/删除直接在卡片上，不藏更多菜单", async () => {
  const { readFileSync } = await import("node:fs");
  const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(!appJs.includes("more-menu") && !appJs.includes("data-more"));
  for (const action of ["edit", "cancel", "delete"]) {
    assert.ok(appJs.includes(`data-action="${action}"`), `卡片上要有 ${action} 按钮`);
  }
});

test("属性·登录框不拦老短密码，8位只管新设", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const authInput = html.match(/<input[^>]*id="authPassword"[^>]*>/)[0];
  assert.ok(!authInput.includes("minlength"), "登录密码框写死 minlength 会锁死 6 位老密码");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(app.includes('$("authPassword").minLength = initialized ? 0 : 8'));
});

test("属性·添加表单名字分类一排、更多信息不折叠", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="fName"') < html.indexOf('<select id="fCategory"'), "分类下拉要在软件名字后面");
  assert.ok(html.indexOf('<select id="fCategory"') < html.indexOf('name="fType"'), "分类下拉要在类型前面");
  assert.ok(html.includes('class="name-category-row"'), "软件名字和分类一排");
  assert.ok(!html.includes("moreToggle"), "更多信息不折叠");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.ok(css.includes("#editDialog .dialog-actions.sticky"), "手机端取消/保存不吸底");
});

test("属性·改密码要确认新密码，设置保存不悬浮、渠道时间一排", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="sNewPasswordConfirm"'), "要有确认新密码框");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(app.includes('$("sNewPassword").value !== $("sNewPasswordConfirm").value'), "两次不一致不许改");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.ok(!css.includes("#settingsDialog .dialog-actions.sticky"), "设置保存不悬浮");
  assert.ok(html.includes('class="notify-row"') && css.includes(".notify-row { display:grid; grid-template-columns:1fr 1fr;"), "通知渠道和通知时间一排");
  assert.ok(css.includes('input[type="time"] { -webkit-appearance:none;'), "iOS 时间框与下拉框同高对齐");
});

test("属性·表单框框统一 48 高、两列等宽对齐", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.ok(css.includes("width:100%; height:48px"), "输入框统一 48 高");
  assert.ok(css.includes(".name-category-row { display:grid; grid-template-columns:1fr 1fr;"), "名字分类等宽");
  assert.ok(!css.includes("flex:1.5"), "不许名字分类不等宽");
});

test("属性·iPhone 日期框文字上下居中", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.ok(css.includes("::-webkit-date-and-time-value"), "日期值要单独对齐");
  assert.ok(css.includes("line-height:46px"), "日期文字行高撑满 48 框高");
});

test("属性·新版骨架: 手机底栏、电脑侧边栏与右侧抽屉", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(css.includes("--bg:#f2f2f7"), "翡翠绿底色保留");
  assert.ok(css.includes(".tab-bar"), "手机底部标签栏样式");
  assert.ok(html.includes('class="tab-bar" id="pageNav"'), "同一套导航 DOM");
  assert.ok(css.includes("width:244px"), "电脑端导航变 244px 左侧栏");
  assert.ok(css.includes("dialog#editDialog"), "电脑端编辑变右侧抽屉");
  assert.ok(!html.includes("page-nav"), "顶栏页签已移除");
});

test("属性·分类支出跟随所选币种不混币种", async () => {
  const { readFileSync } = await import("node:fs");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(app.includes("normalizeCurrency(s.currency) !== selectedCurrency"));
});

test("属性·时长选择最长 1 年、币种下拉多币种才显示", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const cycle = html.slice(html.indexOf('id="fCycle"'), html.indexOf("</select>", html.indexOf('id="fCycle"')));
  assert.ok(cycle.includes('value="12"'), "有 1 年选项");
  assert.ok(!/value="(24|36|48|60)"/.test(cycle), "没有超过 1 年的选项");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(app.includes('$("currencyPicker").hidden = allCurrencies.length < 2'), "单币种不显示币种下拉");
});

test("属性·电脑端内容放宽但不拉满屏", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.ok(css.includes("max-width: 1120px"), "桌面最宽 1120");
  assert.ok(!css.includes("max-width: 1160px") && !css.includes("max-width: 1220px"), "不再拉到 1160/1220");
});

test("属性·币种下拉切换且标签不重复币种名", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(html.includes('id="currencyMenuBtn"') && html.includes('id="currencyMenu"'), "有币种下拉");
  assert.ok(app.includes('closest("[data-currency]")'), "点下拉选项切换");
  assert.ok(app.includes('allCurrencies.length >= 2\n    ? "每月支出"'), "多币种时标签不重复币种名");
});

test("属性·全站统一可商用字体 Inter+Noto Sans SC", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.ok(css.includes('"Inter Variable", "Noto Sans SC Variable", sans-serif'));
  assert.ok(!css.includes("PingFang") && !css.includes("SF Pro"), "不用专有系统字体");
  assert.ok(existsSync(new URL("../public/fonts/fonts.css", import.meta.url)));
  assert.ok(existsSync(new URL("../public/fonts/LICENSE-Inter.txt", import.meta.url)));
  assert.ok(existsSync(new URL("../public/fonts/LICENSE-NotoSansSC.txt", import.meta.url)));
});

test("属性·首页近期到期续费不依赖列表筛选、分类精确筛选", async () => {
  const { readFileSync } = await import("node:fs");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="upcomingCard"') && html.includes('id="cadenceWrap"'), "首页有近期到期与扣费节奏");
  assert.ok(app.includes("async function renewSub(sub)"), "续费逻辑共用一份");
  assert.ok(!app.includes("listBtn.click()"), "首页续费不借道可能被筛选掉的列表按钮");
  assert.ok(app.includes('(s.category || "未分类") !== categoryFilter'), "分类按精确值筛，未分类对应空分类");
  assert.ok(app.includes("categoryFilter = row.dataset.catJump"), "点分类条走分类筛选不塞搜索框");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.ok(app.includes('" is-empty"') && css.includes(".cadence-bar.is-empty"), "空柱条不用 empty 类名，避免撞上空状态卡片的内边距");
  assert.ok(css.includes(".avatar-img {") && css.includes("position:absolute; inset:0"), "真实图标绝对定位盖住首字，不被挤裁切");
  assert.ok(html.includes('id="attentionBanner"') && app.includes("项订阅已过期"), "有过期订阅时首页出红色横幅");
  assert.ok(css.includes("[hidden] { display: none !important; }"), "没过期时横幅真隐藏");
  assert.ok(html.includes('data-view-mode="table"') && html.includes('data-view-mode="card"'), "订阅页有表格/卡片切换");
  assert.ok(app.includes("sm-view-mode") && app.includes("renderTable"), "表格/卡片选择记住并渲染表格");
  assert.ok(html.includes('data-page="calendar"') && html.includes('id="calendarView"'), "导航有日历页");
  assert.ok(app.includes("renderCalendar") && app.includes("#calendar"), "日历渲染并支持地址直达");
  assert.ok(app.includes("其他 ${restCats.length} 个分类") && app.includes("data-cat-expand"), "分类多了前 5 个加其他合并行，可展开");
  assert.ok(html.includes('id="statBuyout"') && html.includes('data-stat-filter="buyout"'), "概览统计有买断格，点跳买断筛选");
});

test("属性·样式文件括号配平", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/"[^"]*"/g, '""');
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
});

test("属性·fonts.css 引用的分片文件齐全", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/fonts/fonts.css", import.meta.url), "utf8");
  const refs = [...css.matchAll(/url\(\.?\/?([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(refs.length > 50, "应有上百个分片引用");
  for (const ref of refs) {
    assert.ok(existsSync(new URL("../public/fonts/" + ref, import.meta.url)), "缺字体分片 " + ref);
  }
});

test("属性·月均容差只容多出来的天数", () => {
  assert.equal(periodMonths("2026-02-01", "2026-03-04"), 1); // 31 天跨度按整月
  assert.equal(periodMonths("2026-12-14", "2027-01-15"), 1);
  assert.ok(periodMonths("2026-01-01", "2026-01-29") < 1); // 28 天短周期按比例
  assert.ok(periodMonths("2026-03-01", "2026-03-29") < 1);
});

test("属性·桌面版式修复不回退", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  // 表格长名称截断、操作列吸右，不横向溢出截断按钮
  assert.ok(css.includes("table-layout:fixed"), "表格固定布局按列宽分配");
  assert.ok(css.includes(".subs-table .cell-title") && css.includes("text-overflow:ellipsis"), "长名称省略号截断");
  assert.ok(css.includes("position:sticky; right:0"), "操作列吸右");
  assert.ok(app.includes("<colgroup>"), "表格有列宽定义");
  // 搜索框只留一个清除钮
  assert.ok(css.includes("::-webkit-search-cancel-button"), "隐藏原生搜索清除钮");
  // 抽屉成对等宽、取消有描边、复选框放大
  assert.ok(css.includes(".name-category-row { display:grid; grid-template-columns:1fr 1fr;"), "名字分类等宽");
  assert.ok(css.includes(".price-row { display:grid; grid-template-columns:1fr 1fr;"), "币种价格等宽");
  assert.ok(html.includes('class="btn" type="button" id="editCancel"'), "取消按钮有描边");
  assert.ok(css.includes("label.check input { width:20px; height:20px;"), "复选框放大");
  assert.ok(html.includes(">保存设置</button>"), "保存按钮文案");
  // 桌面顶栏不重复品牌、内容放宽、指示条内缩
  assert.ok(css.includes("max-width: 1120px"), "桌面内容放宽到 1120");
  assert.ok(css.includes("body.has-app .brand { display:none; }"), "桌面登录后顶栏不重复品牌");
  assert.ok(css.includes("left:6px; top:50%;"), "侧栏指示条内缩");
  // 卡片按钮统一、头像取首个有效字符
  assert.ok(css.includes(".item-actions .btn { min-height:40px;"), "卡片按钮统一高度");
  assert.ok(app.includes("\\p{L}\\p{N}"), "头像跳过括号等符号取首个有效字符");
  // 筛选空状态恢复全部且重置搜索/筛选/分类
  assert.ok(app.includes("恢复全部"), "筛选空状态有恢复全部");
  assert.ok(app.includes('$("searchInput").value = ""; setFilter("all"); categoryFilter = "";'), "恢复全部联动重置");
  // 日历箭头加大、空月降行高
  assert.ok(css.includes(".cal-nav-btn { min-height:42px;"), "月份箭头加大");
  assert.ok(css.includes(".cal-grid.is-empty-month .cal-cell { min-height:62px; }"), "空月降行高");
  assert.ok(app.includes("is-empty-month"), "空月状态由渲染标记");
});

test("属性·占位符省略号统一、分类与搜索状态可叠加", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  // 占位符统一中文省略号，不用三个英文句点
  assert.ok(html.includes('placeholder="如爱奇艺、iCloud…"'), "名称占位符用中文省略号");
  assert.ok(!/placeholder="[^"]*\.\.\."/.test(html), "占位符不用三个英文句点");
  // 搜索输入与清除搜索不清除分类，分类可与搜索叠加
  const searchInput = app.slice(app.indexOf('$("searchInput").addEventListener("input"'), app.indexOf('$("searchInput").addEventListener("compositionend"'));
  assert.ok(!searchInput.includes('categoryFilter = ""'), "搜索输入保留分类");
  const searchClear = app.slice(app.indexOf('$("searchClear").addEventListener("click"'), app.indexOf('$("sortNote").addEventListener("click"'));
  assert.ok(!searchClear.includes('categoryFilter = ""'), "清除搜索只清搜索、保留分类");
  // 状态筛选切换保留分类
  const filterTabs = app.slice(app.indexOf('$("filterTabs").addEventListener("click"'), app.indexOf('$("emptyHint").addEventListener("click"'));
  assert.ok(!filterTabs.includes('categoryFilter = ""'), "状态筛选保留分类");
  // 既有联动不改坏：概览分类跳订阅页设分类、恢复全部清三者、URL 同步带分类
  assert.ok(app.includes("categoryFilter = row.dataset.catJump"), "概览分类跳订阅页仍设分类");
  assert.ok(app.includes('$("searchInput").value = ""; setFilter("all"); categoryFilter = "";'), "恢复全部清搜索筛选分类");
  assert.ok(app.includes('params.set("category", categoryFilter)'), "URL 同步保留分类参数");
  // 列表过滤三者同时生效（叠加而非互斥）
  assert.ok(app.includes('(s.category || "未分类") !== categoryFilter'), "分类过滤生效");
  assert.ok(app.includes('filter === "soon"') && app.includes("includes(keyword)"), "状态与搜索过滤同时生效");
});
