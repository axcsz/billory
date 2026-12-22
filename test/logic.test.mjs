import { test } from "node:test";
import assert from "node:assert/strict";
import { addMonths, diffDays, hashPassword, normalizeIconDomain, pickAppStoreIcon, parseReminderDays, reminderLine, todayInTimezone, validateSubscription, verifyPassword } from "../src/index.js";

test("addMonths 普通月份", () => {
  assert.equal(addMonths("2026-01-15", 1), "2026-02-15");
  assert.equal(addMonths("2026-01-15", 12), "2027-01-15");
});

test("addMonths 月末自动收尾", () => {
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(addMonths("2026-03-31", 6), "2026-09-30");
});

test("diffDays", () => {
  assert.equal(diffDays("2026-12-13", "2026-12-20"), 7);
  assert.equal(diffDays("2026-12-13", "2026-12-13"), 0);
  assert.equal(diffDays("2026-12-13", "2026-12-10"), -3);
});

test("parseReminderDays", () => {
  assert.deepEqual(parseReminderDays("7,3,1,0"), [7, 3, 1, 0]);
  assert.deepEqual(parseReminderDays("3，7，3"), [7, 3]);
  assert.deepEqual(parseReminderDays(""), []);
});

test("todayInTimezone 北京时间", () => {
  // UTC 2026-12-12 22:00 = 北京时间 2026-12-13 06:00
  assert.equal(todayInTimezone("Asia/Shanghai", new Date("2026-12-12T22:00:00Z")), "2026-12-13");
});

test("reminderLine 文案", () => {
  const sub = { name: "爱奇艺", price: 25, currency: "¥", expiry_date: "2026-12-20", auto_renew: 0 };
  assert.match(reminderLine(sub, 7), /还有 7 天到期/);
  assert.match(reminderLine({ ...sub, auto_renew: 1 }, 0), /自动续费扣款/);
  assert.match(reminderLine(sub, -2), /已过期 2 天/);
});


test("密码哈希 PBKDF2 往返", async () => {
  const stored = await hashPassword("correct horse");
  assert.match(stored, /^pbkdf2\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.equal(await verifyPassword("correct horse", stored), true);
  assert.equal(await verifyPassword("wrong", stored), false);
});

test("normalizeIconDomain", () => {
  assert.equal(normalizeIconDomain("iqiyi.com"), "iqiyi.com");
  assert.equal(normalizeIconDomain("https://www.iqiyi.com/vip"), "www.iqiyi.com");
  assert.equal(normalizeIconDomain("pan.baidu.com"), "pan.baidu.com");
  assert.equal(normalizeIconDomain("192.168.1.1"), "");
  assert.equal(normalizeIconDomain("localhost"), "");
  assert.equal(normalizeIconDomain("不是域名"), "");
  assert.equal(normalizeIconDomain(""), "");
});

test("pickAppStoreIcon 只挑名字对得上的", () => {
  const results = [
    { trackName: "小红书 - 你的生活兴趣社区", artworkUrl100: "https://x/100x100bb.jpg" },
    { trackName: "网易云音乐-数亿音乐畅听", artworkUrl100: "https://x/a/100x100bb.jpg" },
  ];
  assert.equal(pickAppStoreIcon("网易云音乐", results), "https://x/a/256x256bb.jpg");
  assert.equal(pickAppStoreIcon("iCloud+", [{ trackName: "文件", artworkUrl100: "https://x/100x100bb.jpg" }]), "");
  assert.equal(pickAppStoreIcon("", results), "");
});

test("pickAppStoreIcon 带会员后缀也能对上", () => {
  const results = [{ trackName: "爱奇艺-《两京十五日》独播", artworkUrl100: "https://x/a/100x100bb.jpg" }];
  assert.equal(pickAppStoreIcon("爱奇艺会员", results), "https://x/a/256x256bb.jpg");
  assert.equal(pickAppStoreIcon("爱奇艺VIP", results), "https://x/a/256x256bb.jpg");
});

test("normalizeIconDomain 尾点与超长", () => {
  assert.equal(normalizeIconDomain("iqiyi.com."), "iqiyi.com");
  assert.equal(normalizeIconDomain("a".repeat(101) + ".com"), "");
  assert.equal(normalizeIconDomain("example.com:8080/path"), "example.com");
});

test("validateSubscription 边界", () => {
  const base = { name: "测试", start_date: "2026-12-13", expiry_date: "2027-01-13", cycle_months: 1, price: 25 };
  assert.match(validateSubscription({ ...base, expiry_date: "2026-12-01" }, "2026-12-13").error, /到期日不能比开始日早/);
  assert.match(validateSubscription({ ...base, price: Infinity }, "2026-12-13").error, /价格/);
  assert.match(validateSubscription({ ...base, price: 1e15 }, "2026-12-13").error, /价格/);
  assert.equal(validateSubscription({ ...base, price: 19.999 }, "2026-12-13").value.price, 20);
  assert.match(validateSubscription({ ...base, price: -5 }, "2026-12-13").error, /价格/);
  assert.equal(validateSubscription({ ...base, reminder_days: "" }, "2026-12-13").value.reminder_days, "");
  assert.equal(validateSubscription(base, "2026-12-13").value.reminder_days, "7,3,1,0");
  assert.equal(validateSubscription({ ...base, name: "长".repeat(150) }, "2026-12-13").value.name.length, 100);
});

test("addMonths 闰年与跨年", () => {
  assert.equal(addMonths("2024-02-29", 12), "2025-02-28");
  assert.equal(addMonths("2026-12-31", 1), "2027-01-31");
  assert.equal(addMonths("2026-01-31", 13), "2027-02-28");
});

import { presentSubscription, reminderDue } from "../src/index.js";

test("买断校验：不要求到期日，到期相关字段归零", () => {
  const { value, error } = validateSubscription(
    { name: "某软件", type: "buyout", start_date: "2026-12-13", price: 128, auto_renew: true, reminder_days: "7,3" },
    "2026-12-13");
  assert.equal(error, undefined);
  assert.equal(value.type, "buyout");
  assert.equal(value.expiry_date, "2026-12-13");
  assert.equal(value.cycle_months, 1);
  assert.equal(value.auto_renew, 0);
  assert.equal(value.reminder_days, "");
  assert.equal(value.status, "active");
  // 买断忽略传入的到期日
  assert.equal(validateSubscription({ name: "x", type: "buyout", start_date: "2026-01-01", expiry_date: "不是日期" }, "2026-12-13").error, undefined);
});

test("无 type 按订阅；未知 type 严格报错（旧备份兼容在导入口做）", () => {
  const base = { name: "旧", start_date: "2026-12-13", expiry_date: "2027-01-13", cycle_months: 1, price: 25 };
  assert.equal(validateSubscription(base, "2026-12-13").value.type, "subscription");
  assert.match(validateSubscription({ ...base, type: "whatever" }, "2026-12-13").error, /类型不对/);
  assert.match(validateSubscription({ name: "旧", start_date: "2026-12-13" }, "2026-12-13").error, /到期日期/);
});

test("买断不计入月均花费，days_left 为 null", () => {
  const buyout = presentSubscription(
    { name: "x", type: "buyout", price: 128, cycle_months: 1, expiry_date: "2026-12-13", auto_renew: 0 }, "2026-12-13");
  assert.equal(buyout.monthly_cost, 0);
  assert.equal(buyout.days_left, null);
  const sub = presentSubscription(
    { name: "y", price: 120, cycle_months: 12, start_date: "2025-12-20", expiry_date: "2026-12-20", auto_renew: 1 }, "2026-12-13");
  assert.equal(sub.type, "subscription");
  assert.equal(sub.monthly_cost, 10);
  assert.equal(sub.days_left, 7);
});

test("提醒跳过买断和已停订", () => {
  const due = { type: "subscription", status: "active", expiry_date: "2026-12-20", reminder_days: "7,3,1,0" };
  assert.deepEqual(reminderDue(due, "2026-12-13"), { daysLeft: 7, tier: 7 });
  assert.equal(reminderDue({ ...due, type: "buyout" }, "2026-12-13"), null);
  assert.equal(reminderDue({ ...due, status: "cancelled" }, "2026-12-13"), null);
  assert.equal(reminderDue({ ...due, reminder_days: "" }, "2026-12-13"), null);
});

test("reminderDue 错过提醒日补发：取不小于剩余天数的最小一档", () => {
  const sub = { type: "subscription", status: "active", expiry_date: "2026-12-20", reminder_days: "7,3,1,0" };
  assert.deepEqual(reminderDue(sub, "2026-12-14"), { daysLeft: 6, tier: 7 });
  assert.deepEqual(reminderDue(sub, "2026-12-18"), { daysLeft: 2, tier: 3 });
  assert.deepEqual(reminderDue(sub, "2026-12-21"), { daysLeft: -1, tier: 0 });
  assert.deepEqual(reminderDue(sub, "2027-01-19"), { daysLeft: -30, tier: 0 });
  assert.equal(reminderDue(sub, "2026-12-12"), null);
  const custom = { ...sub, reminder_days: "3,1" };
  assert.deepEqual(reminderDue(custom, "2026-12-18"), { daysLeft: 2, tier: 3 });
  assert.equal(reminderDue(custom, "2026-12-16"), null); // 剩 4 天，自定义档位还没到
});

test("pickAppStoreIcon 不拿错：QQ音乐不匹配 QQ", () => {
  const results = [
    { trackName: "QQ", artworkUrl100: "https://x/qq/100x100bb.jpg" },
    { trackName: "QQ音乐 - 让生活充满音乐", artworkUrl100: "https://x/qqmusic/100x100bb.jpg" },
  ];
  assert.equal(pickAppStoreIcon("QQ音乐", results), "https://x/qqmusic/256x256bb.jpg");
  assert.equal(pickAppStoreIcon("Apple Music", [{ trackName: "Apple", artworkUrl100: "https://x/a/100x100bb.jpg" }]), "");
});

import { formatPrice, normalizeCurrency } from "../src/index.js";

test("币种归一化：代码/旧符号/中文名，未知归人民币", () => {
  assert.equal(normalizeCurrency("USD"), "USD");
  assert.equal(normalizeCurrency("usd"), "USD");
  assert.equal(normalizeCurrency("¥"), "CNY");
  assert.equal(normalizeCurrency("$"), "USD");
  assert.equal(normalizeCurrency("€"), "EUR");
  assert.equal(normalizeCurrency("£"), "GBP");
  assert.equal(normalizeCurrency("JP¥"), "JPY");
  assert.equal(normalizeCurrency("HK$"), "HKD");
  assert.equal(normalizeCurrency("NT$"), "TWD");
  assert.equal(normalizeCurrency("港币"), "HKD");
  assert.equal(normalizeCurrency(""), "CNY");
  assert.equal(normalizeCurrency(undefined), "CNY");
  assert.equal(normalizeCurrency("KRW"), "CNY"); // 不在白名单：归人民币，不丢条目
  assert.equal(normalizeCurrency("乱填的"), "CNY");
});

test("formatPrice 按币种符号显示，日元无小数且与人民币区分", () => {
  assert.equal(formatPrice("CNY", 30), "¥30");
  assert.equal(formatPrice("USD", 15.99), "$15.99");
  assert.equal(formatPrice("EUR", 9.99), "€9.99");
  assert.equal(formatPrice("GBP", 7.5), "£7.5");
  assert.equal(formatPrice("JPY", 1280), "JP¥1,280");
  assert.equal(formatPrice("JPY", 1280.6), "JP¥1,281");
  assert.equal(formatPrice("HKD", 78), "HK$78");
  assert.equal(formatPrice("TWD", 330), "NT$330");
  assert.equal(formatPrice("¥", 25), "¥25"); // 老数据符号也能显示
});

test("validateSubscription 币种存代码，买断同样适用", () => {
  const base = { name: "Netflix", start_date: "2026-12-13", expiry_date: "2027-01-13", cycle_months: 1, price: 15.99 };
  assert.equal(validateSubscription({ ...base, currency: "USD" }, "2026-12-13").value.currency, "USD");
  assert.equal(validateSubscription(base, "2026-12-13").value.currency, "CNY");
  assert.ok(validateSubscription({ ...base, currency: "₩" }, "2026-12-13").error, "不支持的币种报错不静默改人民币");
  const buyout = validateSubscription(
    { name: "某软件", type: "buyout", start_date: "2026-12-13", price: 49.99, currency: "USD" }, "2026-12-13");
  assert.equal(buyout.value.currency, "USD");
});

test("reminderLine 价格带对币种符号", () => {
  const usd = { name: "Netflix", price: 15.99, currency: "USD", expiry_date: "2026-12-20", auto_renew: 0 };
  assert.match(reminderLine(usd, 7), /（\$15\.99）/);
  const jpy = { name: "某日服", price: 1280, currency: "JPY", expiry_date: "2026-12-20", auto_renew: 1 };
  assert.match(reminderLine(jpy, 3), /（JP¥1,280）/);
});

// 接口测试：假 D1 + Worker 入口（harness 见 helpers.mjs）
import { createServer } from "node:http";
import worker, { runReminders, normalizeNotifyTime, isNotifyTimeDue, resetSchemaCacheForTests } from "../src/index.js";
import { addDays, call, fixedNow, makeEnv, mockFetch, rawCall, setupEnv } from "./helpers.mjs";

async function addSub(env, cookie, fields) {
  const today = todayInTimezone();
  const { status, data } = await call(env, "/api/subscriptions", {
    method: "POST", cookie,
    body: { name: "测试订阅", start_date: addDays(today, -30), expiry_date: addDays(today, 30), cycle_months: 1, price: 25, ...fields },
  });
  assert.equal(status, 201, JSON.stringify(data));
  return data.subscription;
}

// 本地 Webhook 接收端：记录收到的推送，可切换成功/失败
async function webhookReceiver() {
  const received = [];
  let failMode = false;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      received.push(JSON.parse(raw || "{}"));
      res.writeHead(failMode ? 500 : 200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}/hook`,
    received,
    setFail(v) { failMode = v; },
    close: () => server.close(),
  };
}

test("提醒补发：错过档位补发、过期只补一次、买断/停订/留空不提醒", async () => {
  const { env, cookie } = await setupEnv();
  const hook = await webhookReceiver();
  try {
    await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", webhook: hook.url } });
    const today = todayInTimezone();
    await addSub(env, cookie, { name: "剩6天", expiry_date: addDays(today, 6) });
    await addSub(env, cookie, { name: "过期1天", expiry_date: addDays(today, -1) });
    await addSub(env, cookie, { name: "过期30天", expiry_date: addDays(today, -30) });
    await addSub(env, cookie, { name: "还没到档", expiry_date: addDays(today, 20) });
    await addSub(env, cookie, { name: "留空不提醒", expiry_date: addDays(today, 1), reminder_days: "" });
    await addSub(env, cookie, { name: "买断的", type: "buyout", start_date: today, price: 128 });
    const stopped = await addSub(env, cookie, { name: "已停订", expiry_date: addDays(today, 1) });
    await call(env, `/api/subscriptions/${stopped.id}`, { method: "PUT", cookie, body: { status: "cancelled" } });

    const first = await runReminders(env, { now: fixedNow(today) });
    assert.equal(first.ok, true);
    assert.equal(first.sent, 3);
    assert.equal(hook.received.length, 1);
    assert.match(hook.received[0].body, /剩6天/);
    assert.match(hook.received[0].body, /过期1天.*已过期 1 天/);
    assert.match(hook.received[0].body, /过期30天.*已过期 30 天/);
    assert.doesNotMatch(hook.received[0].body, /还没到档|留空不提醒|买断的|已停订/);

    // 同一档位不重复发送
    assert.equal((await runReminders(env, { now: fixedNow(today) })).sent, 0);
    assert.equal((await runReminders(env, { now: fixedNow(today) })).sent, 0);
    assert.equal(hook.received.length, 1);
  } finally { hook.close(); }
});

test("提醒推送失败释放占位，下次检查可重试", async () => {
  const { env, cookie } = await setupEnv();
  const hook = await webhookReceiver();
  try {
    await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", webhook: hook.url } });
    const today = todayInTimezone();
    await addSub(env, cookie, { name: "剩6天", expiry_date: addDays(today, 6) });
    hook.setFail(true);
    const failed = await runReminders(env, { now: fixedNow(today) });
    assert.equal(failed.ok, false);
    hook.setFail(false);
    const retried = await runReminders(env, { now: fixedNow(today) });
    assert.equal(retried.ok, true);
    assert.equal(retried.sent, 1);
    assert.equal((await runReminders(env, { now: fixedNow(today) })).sent, 0);
  } finally { hook.close(); }
});

test("续费顺延并更新开始日：未过期从原到期日起、已过期从今天起", async () => {
  const { env, cookie } = await setupEnv();
  const today = todayInTimezone();
  const future = await addSub(env, cookie, {
    name: "月付", start_date: addDays(addMonths(addDays(today, 10), -1), 0), expiry_date: addDays(today, 10), cycle_months: 1,
  });
  const r1 = await call(env, `/api/subscriptions/${future.id}/renew`, { method: "POST", cookie, body: {} });
  assert.equal(r1.data.subscription.start_date, addDays(today, 10));
  assert.equal(r1.data.subscription.expiry_date, addMonths(addDays(today, 10), 1));

  const expired = await addSub(env, cookie, {
    name: "过期月付", start_date: addMonths(addDays(today, -5), -1), expiry_date: addDays(today, -5), cycle_months: 1,
  });
  const r2 = await call(env, `/api/subscriptions/${expired.id}/renew`, { method: "POST", cookie, body: {} });
  // 容忍用例跨零点：服务端今天可能是 today 或次日，开始日与到期日须同基准
  assert.ok([today, addDays(today, 1)].includes(r2.data.subscription.start_date), r2.data.subscription.start_date);
  assert.equal(r2.data.subscription.expiry_date, addMonths(r2.data.subscription.start_date, 1));

  const manual = await addSub(env, cookie, {
    name: "45天", start_date: addDays(today, -35), expiry_date: addDays(today, 10), cycle_months: 1,
  });
  const rManual = await call(env, `/api/subscriptions/${manual.id}/renew`, { method: "POST", cookie, body: {} });
  assert.equal(rManual.data.subscription.expiry_date, addDays(today, 55)); // 按实际 45 天跨度顺延

  const buyout = await addSub(env, cookie, { name: "买断的", type: "buyout", start_date: today, price: 128 });
  const r3 = await call(env, `/api/subscriptions/${buyout.id}/renew`, { method: "POST", cookie, body: {} });
  assert.equal(r3.status, 400);
  assert.match(r3.data.error, /买断/);
});

test("PUT 部分更新：只传 status 不覆盖其他字段，校验对合并结果做", async () => {
  const { env, cookie } = await setupEnv();
  const sub = await addSub(env, cookie, { name: "原价25", price: 25 });
  const stopped = await call(env, `/api/subscriptions/${sub.id}`, { method: "PUT", cookie, body: { status: "cancelled" } });
  assert.equal(stopped.data.subscription.status, "cancelled");
  assert.equal(stopped.data.subscription.price, 25);
  assert.equal(stopped.data.subscription.name, "原价25");
  // 部分更新仍校验完整记录
  const bad = await call(env, `/api/subscriptions/${sub.id}`, { method: "PUT", cookie, body: { price: 1e15 } });
  assert.equal(bad.status, 400);
  const badDate = await call(env, `/api/subscriptions/${sub.id}`, {
    method: "PUT", cookie, body: { expiry_date: addDays(sub.start_date, -1) },
  });
  assert.equal(badDate.status, 400);
});

test("登录限速：先计数再验密码，10 次后锁定，并行也绕不过", async () => {
  const { env } = await setupEnv();
  for (let i = 0; i < 10; i++) {
    const r = await call(env, "/api/login", { method: "POST", body: { password: "wrong" } });
    assert.equal(r.status, 401, `第 ${i + 1} 次应为密码不对`);
  }
  const locked = await call(env, "/api/login", { method: "POST", body: { password: "secret123" } });
  assert.equal(locked.status, 429);

  // 并行错误密码最多验 10 次，其余返回 429
  const fresh = await setupEnv();
  const results = await Promise.all(
    Array.from({ length: 20 }, () => call(fresh.env, "/api/login", { method: "POST", body: { password: "wrong" } }))
  );
  assert.ok(results.filter((r) => r.status === 401).length <= 10);
  assert.ok(results.filter((r) => r.status === 429).length >= 10);

  // 登录成功后清尝试记录
  const third = await setupEnv();
  for (let i = 0; i < 9; i++) await call(third.env, "/api/login", { method: "POST", body: { password: "wrong" } });
  assert.equal((await call(third.env, "/api/login", { method: "POST", body: { password: "secret123" } })).status, 200);
  assert.equal((await call(third.env, "/api/login", { method: "POST", body: { password: "wrong" } })).status, 401);
});

test("设置：企业微信与通用 Webhook 分开存，null 清除、留空不修改", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc" },
  });
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "webhook", webhook: "https://example.com/hook", sendkey: "SCT123" },
  });
  let got = (await call(env, "/api/settings", { cookie })).data.notify;
  assert.equal(got.has_wecom_webhook, true);
  assert.equal(got.has_webhook, true);
  assert.equal(got.has_sendkey, true);
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", webhook: "", sendkey: "" } });
  got = (await call(env, "/api/settings", { cookie })).data.notify;
  assert.equal(got.has_webhook, true);
  assert.equal(got.has_sendkey, true);
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", wecom_webhook: null, sendkey: null } });
  got = (await call(env, "/api/settings", { cookie })).data.notify;
  assert.equal(got.has_wecom_webhook, false);
  assert.equal(got.has_sendkey, false);
  assert.equal(got.has_webhook, true);
});

test("设置老数据迁移：共用 webhook 按域名归到企业微信字段", async () => {
  const { env, cookie } = await setupEnv();
  env.DB.db.prepare("INSERT INTO settings (key, value) VALUES ('notify_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ channel: "serverchan", sendkey: "SCT1", webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=old" }));
  const got = (await call(env, "/api/settings", { cookie })).data.notify;
  assert.equal(got.has_wecom_webhook, true);
  assert.equal(got.has_webhook, false);
  assert.equal(got.has_sendkey, true);
});

test("导入去重：同一备份导两次不翻倍", async () => {
  const { env, cookie } = await setupEnv();
  const today = todayInTimezone();
  const backup = { subscriptions: [
    { name: "爱奇艺", start_date: today, expiry_date: addDays(today, 30), cycle_months: 1, price: 25 },
    { name: "买断软件", type: "buyout", start_date: today, price: 128 },
  ] };
  const first = await call(env, "/api/import", { method: "POST", cookie, body: backup });
  assert.equal(first.data.imported, 2);
  const second = await call(env, "/api/import", { method: "POST", cookie, body: backup });
  assert.equal(second.data.imported, 0);
  assert.equal(second.data.duplicates, 2);
});

test("reminderDue 档位边界逐项", () => {
  const mk = (days) => ({ type: "subscription", status: "active", expiry_date: "2026-12-20", reminder_days: days });
  assert.deepEqual(reminderDue(mk("7,3"), "2026-12-20"), { daysLeft: 0, tier: 3 });
  assert.equal(reminderDue(mk("7,3"), "2026-12-21"), null);
  assert.equal(reminderDue(mk("7,3"), "2026-12-25"), null);
  assert.equal(reminderDue(mk("7"), "2026-12-25"), null);
  assert.deepEqual(reminderDue(mk("7,3,1,0"), "2026-12-25"), { daysLeft: -5, tier: 0 });
  assert.deepEqual(reminderDue(mk("7,3"), "2026-12-14"), { daysLeft: 6, tier: 7 });
});

test("pickAppStoreIcon 完全同名优先、双后缀剥干净", () => {
  const wechat = [
    { trackName: "微信读书", artworkUrl100: "https://x/read/100x100bb.jpg" },
    { trackName: "微信", artworkUrl100: "https://x/wx/100x100bb.jpg" },
  ];
  assert.equal(pickAppStoreIcon("微信", wechat), "https://x/wx/256x256bb.jpg");
  const iqiyi = [{ trackName: "爱奇艺-独播", artworkUrl100: "https://x/a/100x100bb.jpg" }];
  assert.equal(pickAppStoreIcon("爱奇艺会员年卡", iqiyi), "https://x/a/256x256bb.jpg");
  assert.equal(pickAppStoreIcon("爱奇艺VIP年卡", iqiyi), "https://x/a/256x256bb.jpg");
});

test("validateSubscription 静默改值改报错：域名/周期/auto_renew", () => {
  const base = { name: "测试", start_date: "2026-12-13", expiry_date: "2027-01-13", cycle_months: 1, price: 25 };
  assert.match(validateSubscription({ ...base, icon_domain: "不是域名!!" }, "2026-12-13").error, /官网域名/);
  assert.equal(validateSubscription({ ...base, icon_domain: "iqiyi.com" }, "2026-12-13").value.icon_domain, "iqiyi.com");
  assert.equal(validateSubscription({ ...base, icon_domain: "" }, "2026-12-13").error, undefined);
  assert.match(validateSubscription({ ...base, cycle_months: 120 }, "2026-12-13").error, /订阅时长/);
  assert.match(validateSubscription({ ...base, cycle_months: 0 }, "2026-12-13").error, /订阅时长/);
  assert.equal(validateSubscription({ ...base, auto_renew: "false" }, "2026-12-13").value.auto_renew, 0);
  assert.equal(validateSubscription({ ...base, auto_renew: true }, "2026-12-13").value.auto_renew, 1);
  assert.equal(validateSubscription({ ...base, auto_renew: 1 }, "2026-12-13").value.auto_renew, 1);
  assert.equal(validateSubscription({ ...base, auto_renew: 0 }, "2026-12-13").value.auto_renew, 0);
});

test("日元价格上限放宽且入库取整到元", () => {
  const base = { name: "贵软件", type: "buyout", start_date: "2026-12-13", currency: "JPY" };
  assert.equal(validateSubscription({ ...base, price: 1280000 }, "2026-12-13").value.price, 1280000);
  assert.equal(validateSubscription({ ...base, price: 1280.6 }, "2026-12-13").value.price, 1281);
  assert.match(validateSubscription({ ...base, price: 200000000 }, "2026-12-13").error, /价格/);
  assert.match(validateSubscription({ ...base, currency: "CNY", price: 1280000 }, "2026-12-13").error, /价格/);
});

test("买断 presentSubscription 不发占位到期日", () => {
  const buyout = presentSubscription(
    { name: "x", type: "buyout", price: 128, cycle_months: 1, expiry_date: "2026-01-01", auto_renew: 0 }, "2026-12-13");
  assert.equal(buyout.expiry_date, null);
});

test("买断转订阅、买断停订报错、续费价格校验、设置密钥类型校验", async () => {
  const { env, cookie } = await setupEnv();
  const today = todayInTimezone();
  const buyout = await addSub(env, cookie, { name: "买断软件", type: "buyout", start_date: addDays(today, -200), price: 128 });
  assert.equal(buyout.expiry_date, null);
  // 买断不能停订
  const cancel = await call(env, `/api/subscriptions/${buyout.id}`, { method: "PUT", cookie, body: { status: "cancelled" } });
  assert.equal(cancel.status, 400);
  assert.match(cancel.data.error, /买断/);
  // 转回订阅后恢复到期与提醒
  const back = await call(env, `/api/subscriptions/${buyout.id}`, {
    method: "PUT", cookie,
    body: { type: "subscription", expiry_date: addMonths(today, 1), reminder_days: "7,3,1,0", cycle_months: 1 },
  });
  assert.equal(back.status, 200);
  assert.equal(back.data.subscription.type, "subscription");
  assert.equal(back.data.subscription.days_left > 0, true);
  assert.equal(back.data.subscription.reminder_days, "7,3,1,0");
  const toBuyout = await call(env, `/api/subscriptions/${buyout.id}`, { method: "PUT", cookie, body: { type: "buyout" } });
  assert.equal(toBuyout.data.subscription.type, "buyout");
  assert.equal(toBuyout.data.subscription.expiry_date, null);

  // 续费价格校验
  const sub = await addSub(env, cookie, { name: "月付", price: 25 });
  const badRenew = await call(env, `/api/subscriptions/${sub.id}/renew`, { method: "POST", cookie, body: { price: 1e15 } });
  assert.equal(badRenew.status, 400);
  const okRenew = await call(env, `/api/subscriptions/${sub.id}/renew`, { method: "POST", cookie, body: { price: 19.999 } });
  assert.equal(okRenew.data.subscription.price, 20);

  // 设置密钥只接受字符串和数字
  const badSecret = await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "serverchan", sendkey: { x: 1 } } });
  assert.equal(badSecret.status, 400);
  const okSecret = await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "telegram", chat_id: 12345 } });
  assert.equal(okSecret.status, 200);
});

test("提醒档位端到端：设 7,3 过期不发，含 0 过期只补一次", async () => {
  const { env, cookie } = await setupEnv();
  const hook = await webhookReceiver();
  try {
    await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", webhook: hook.url } });
    const today = todayInTimezone();
    await addSub(env, cookie, { name: "不要过期提醒", expiry_date: addDays(today, -5), reminder_days: "7,3" });
    await addSub(env, cookie, { name: "要过期提醒", expiry_date: addDays(today, -5), reminder_days: "7,3,1,0" });
    await addSub(env, cookie, { name: "剩6天补发", expiry_date: addDays(today, 6), reminder_days: "7,3" });
    const first = await runReminders(env, { now: fixedNow(today) });
    assert.equal(first.sent, 2);
    assert.doesNotMatch(hook.received[0].body, /不要过期提醒/);
    assert.match(hook.received[0].body, /要过期提醒/);
    assert.match(hook.received[0].body, /剩6天补发/);
    assert.equal((await runReminders(env, { now: fixedNow(today) })).sent, 0);
  } finally { hook.close(); }
});

test("导入超 1000 条如实报告 over_limit，坏条目跳过不整批失败", async () => {
  const { env, cookie } = await setupEnv();
  const today = todayInTimezone();
  const list = Array.from({ length: 1005 }, (_, i) => ({
    name: `软件${i}`, start_date: today, expiry_date: addDays(today, 30), cycle_months: 1, price: 10,
  }));
  list[0] = { name: "坏域名", start_date: today, expiry_date: addDays(today, 30), cycle_months: 1, price: 10, icon_domain: "不是域名!!" };
  const r = await call(env, "/api/import", { method: "POST", cookie, body: { subscriptions: list } });
  assert.equal(r.data.over_limit, 5);
  assert.equal(r.data.skipped, 1);
  assert.equal(r.data.imported, 999);
});

test("会话令牌库里只存哈希，登出后失效", async () => {
  const { env, cookie } = await setupEnv();
  const token = cookie.split("=")[1];
  const rows = env.DB.db.prepare("SELECT token FROM sessions").all();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token, token);
  assert.match(rows[0].token, /^[0-9a-f]{64}$/);
  assert.equal((await call(env, "/api/subscriptions", { cookie })).status, 200);
  await call(env, "/api/logout", { method: "POST", cookie });
  assert.equal((await call(env, "/api/subscriptions", { cookie })).status, 401);
  const again = await call(env, "/api/login", { method: "POST", body: { password: "secret123" } });
  assert.equal(again.status, 200);
  assert.equal((await call(env, "/api/subscriptions", { cookie: again.cookie })).status, 200);
});

import {
  pickPrimaryCurrency, categorySelection, isExpiryManual, changedFields, matchesFilters,
  priceText as logicPriceText, addMonths as logicAddMonths,
} from "../public/logic.js";

test("前端纯逻辑：概览主币种选择", () => {
  const m = (obj) => new Map(Object.entries(obj));
  assert.equal(pickPrimaryCurrency(m({ CNY: { monthly: 100, count: 2 }, USD: { monthly: 15, count: 1 } })), "CNY");
  assert.equal(pickPrimaryCurrency(m({ USD: { monthly: 15, count: 1 }, EUR: { monthly: 9, count: 3 } })), "EUR");
  assert.equal(pickPrimaryCurrency(m({ CNY: { monthly: 0, count: 1 }, USD: { monthly: 15, count: 1 } })), "USD");
  assert.equal(pickPrimaryCurrency(m({})), "CNY");
});

test("前端纯逻辑：分类回显、编辑联动判断、只发改动字段", () => {
  const cats = ["视频", "音乐", "工具"];
  assert.deepEqual(categorySelection("视频", cats), { select: "视频", custom: "" });
  assert.deepEqual(categorySelection("", cats), { select: "", custom: "" });
  assert.deepEqual(categorySelection("我自己的分类", cats), { select: "__custom__", custom: "我自己的分类" });
  assert.equal(isExpiryManual({ type: "subscription", start_date: "2026-12-13", cycle_months: 1, expiry_date: "2027-01-13" }), false);
  assert.equal(isExpiryManual({ type: "subscription", start_date: "2026-12-13", cycle_months: 1, expiry_date: "2027-02-01" }), true);
  assert.equal(isExpiryManual({ type: "buyout", start_date: "2026-12-13", cycle_months: 1, expiry_date: null }), false);
  assert.deepEqual(changedFields({ name: "a", price: 25 }, { name: "a", price: 30 }), { price: 30 });
  assert.deepEqual(changedFields({ name: "a" }, { name: "a" }), {});
  assert.equal(logicPriceText(1280, "JPY"), "JP¥1,280");
  assert.equal(logicAddMonths("2026-01-31", 1), "2026-02-28");
});

test("前端纯逻辑：matchesFilters 状态/分类/关键词叠加", () => {
  const base = { name: "爱奇艺", category: "视频", notes: "年卡", payment_method: "支付宝",
    type: "subscription", status: "active", days_left: 10 };
  assert.equal(matchesFilters(base), true);
  assert.equal(matchesFilters(base, { filter: "all" }), true);
  // 状态
  assert.equal(matchesFilters(base, { filter: "soon" }), true);
  assert.equal(matchesFilters({ ...base, days_left: 30 }, { filter: "soon" }), true);
  assert.equal(matchesFilters({ ...base, days_left: 31 }, { filter: "soon" }), false);
  assert.equal(matchesFilters({ ...base, days_left: -1 }, { filter: "soon" }), false);
  assert.equal(matchesFilters({ ...base, days_left: -1 }, { filter: "expired" }), true);
  assert.equal(matchesFilters(base, { filter: "expired" }), false);
  assert.equal(matchesFilters({ ...base, status: "cancelled" }, { filter: "cancelled" }), true);
  assert.equal(matchesFilters({ ...base, status: "cancelled", days_left: 5 }, { filter: "soon" }), false);
  // 买断不进 soon/expired，只进 buyout
  const buyout = { ...base, type: "buyout", days_left: null };
  assert.equal(matchesFilters(buyout, { filter: "buyout" }), true);
  assert.equal(matchesFilters(buyout, { filter: "soon" }), false);
  assert.equal(matchesFilters({ ...buyout, days_left: -5 }, { filter: "expired" }), false);
  assert.equal(matchesFilters(base, { filter: "buyout" }), false);
  // 分类精确筛，未分类对应空分类
  assert.equal(matchesFilters(base, { categoryFilter: "视频" }), true);
  assert.equal(matchesFilters(base, { categoryFilter: "视" }), false);
  assert.equal(matchesFilters({ ...base, category: "" }, { categoryFilter: "未分类" }), true);
  assert.equal(matchesFilters({ ...base, category: null }, { categoryFilter: "未分类" }), true);
  // 关键词查名称/分类/备注/支付方式，不分大小写、去首尾空格
  for (const kw of ["爱奇", "视频", "年卡", "支付", " 爱奇 "]) {
    assert.equal(matchesFilters(base, { keyword: kw }), true, kw);
  }
  assert.equal(matchesFilters({ ...base, name: "Netflix" }, { keyword: "netflix" }), true);
  assert.equal(matchesFilters(base, { keyword: "不存在" }), false);
  assert.equal(matchesFilters({ ...base, notes: null, payment_method: null }, { keyword: "爱奇" }), true);
  // 三者叠加：任一不满足就排除
  assert.equal(matchesFilters(base, { filter: "soon", categoryFilter: "视频", keyword: "爱奇" }), true);
  assert.equal(matchesFilters(base, { filter: "soon", categoryFilter: "音乐", keyword: "爱奇" }), false);
  assert.equal(matchesFilters(base, { filter: "expired", categoryFilter: "视频", keyword: "爱奇" }), false);
  assert.equal(matchesFilters(base, { filter: "soon", categoryFilter: "视频", keyword: "不存在" }), false);
});

import { normalizeCustomDomain } from "../scripts/apply-custom-domain.mjs";

test("CUSTOM_DOMAIN 域名校验", () => {
  assert.equal(normalizeCustomDomain(""), "");
  assert.equal(normalizeCustomDomain("sub.example.com"), "sub.example.com");
  assert.equal(normalizeCustomDomain("https://Sub.Example.com/"), "sub.example.com");
  assert.throws(() => normalizeCustomDomain("*.example.com"));
  assert.throws(() => normalizeCustomDomain("192.168.1.1"));
  assert.throws(() => normalizeCustomDomain("不是域名"));
});

test("1 图标只收位图：SVG/octet-stream 拒绝，PNG 带 CSP sandbox 与 nosniff", async () => {
  const { env, cookie } = await setupEnv();
  const svg = new Response("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
    { headers: { "content-type": "image/svg+xml" } });
  let restore = mockFetch(async (url) => {
    const u = String(url);
    if (u.includes("itunes.apple.com")) {
      return Response.json({ results: [{ trackName: "TestApp", artworkUrl100: "https://img.example/100x100bb.jpg" }] });
    }
    return svg.clone();
  });
  try {
    // SVG 图标不透传
    const bad = await rawCall(env, "http://localhost/api/icon?name=TestApp&domain=example.com", { cookie });
    assert.equal(bad.status, 404);
  } finally { restore(); }

  restore = mockFetch(async () => new Response(new Uint8Array([137, 80, 78, 71]),
    { headers: { "content-type": "application/octet-stream" } }));
  try {
    const octet = await rawCall(env, "http://localhost/api/icon?domain=example.com", { cookie });
    assert.equal(octet.status, 404);
  } finally { restore(); }

  restore = mockFetch(async () => new Response(new Uint8Array([137, 80, 78, 71]),
    { headers: { "content-type": "image/png" } }));
  try {
    const ok = await rawCall(env, "http://localhost/api/icon?domain=example.com", { cookie });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.equal(ok.headers.get("content-security-policy"), "sandbox");
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  } finally { restore(); }
});

test("2 CSRF：异源 Origin 改设置被拒，同源与无 Origin 放行", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", webhook: "https://example.com/hook" } });
  const evil = await rawCall(env, "http://localhost/api/settings", {
    method: "POST", cookie,
    headers: { "content-type": "text/plain", origin: "https://evil.axcs.top" },
    body: JSON.stringify({ channel: "none" }),
  });
  assert.equal(evil.status, 403);
  assert.equal((await call(env, "/api/settings", { cookie })).data.notify.channel, "webhook");
  const same = await rawCall(env, "http://localhost/api/settings", {
    method: "POST", cookie,
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body: JSON.stringify({ channel: "webhook" }),
  });
  assert.equal(same.status, 200);
  const noOrigin = await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook" } });
  assert.equal(noOrigin.status, 200);
});

test("3 导入去重按出现次数：同名同价仅备注不同不丢，重复导入不翻倍", async () => {
  const { env, cookie } = await setupEnv();
  const today = todayInTimezone();
  const item = (notes) => ({ name: "iCloud", start_date: today, expiry_date: addDays(today, 30), cycle_months: 1, price: 21, notes });
  const backup = { subscriptions: [item("我的"), item("家人的")] };
  const first = await call(env, "/api/import", { method: "POST", cookie, body: backup });
  assert.equal(first.data.imported, 2);
  const second = await call(env, "/api/import", { method: "POST", cookie, body: backup });
  assert.equal(second.data.imported, 0);
  assert.equal(second.data.duplicates, 2);
  const list = (await call(env, "/api/subscriptions", { cookie })).data.subscriptions;
  assert.deepEqual(list.map((s) => s.notes).sort(), ["家人的", "我的"]);

  // 同键记录只补缺失数量
  const fresh = await setupEnv();
  await addSub(fresh.env, fresh.cookie, { name: "iCloud", start_date: today, expiry_date: addDays(today, 30), price: 21, notes: "我的" });
  const partial = await call(fresh.env, "/api/import", { method: "POST", cookie: fresh.cookie, body: backup });
  assert.equal(partial.data.imported, 1);
  assert.equal(partial.data.duplicates, 1);
});

test("4 提醒天数/价格填错报错，不静默吞掉；导入坏价格计入 skipped", async () => {
  const base = { name: "测试", start_date: "2026-12-13", expiry_date: "2027-01-13", cycle_months: 1, price: 25 };
  for (const bad of ["abc", "7;3", "400", "3.5", "-1", "7,abc"]) {
    assert.match(validateSubscription({ ...base, reminder_days: bad }, "2026-12-13").error, /提醒天数/, bad);
  }
  assert.equal(validateSubscription({ ...base, reminder_days: "7, 3，1 0" }, "2026-12-13").value.reminder_days, "7,3,1,0");
  assert.equal(validateSubscription({ ...base, reminder_days: "" }, "2026-12-13").value.reminder_days, "");
  for (const bad of [-5, "abc", "25元", true, [25]]) {
    assert.match(validateSubscription({ ...base, price: bad }, "2026-12-13").error, /价格/, String(bad));
  }
  assert.equal(validateSubscription({ ...base, price: "25.5" }, "2026-12-13").value.price, 25.5);
  assert.equal(validateSubscription({ ...base, price: "" }, "2026-12-13").value.price, 0);

  const { env, cookie } = await setupEnv();
  const today = todayInTimezone();
  const r = await call(env, "/api/import", {
    method: "POST", cookie,
    body: { subscriptions: [
      { name: "坏价格", start_date: today, expiry_date: addDays(today, 30), cycle_months: 1, price: "25元" },
      { name: "好价格", start_date: today, expiry_date: addDays(today, 30), cycle_months: 1, price: 25 },
    ] },
  });
  assert.equal(r.data.imported, 1);
  assert.equal(r.data.skipped, 1);

  const sub = await addSub(env, cookie, { name: "月付", price: 25 });
  assert.equal((await call(env, `/api/subscriptions/${sub.id}/renew`, { method: "POST", cookie, body: { price: -5 } })).status, 400);
  assert.equal((await call(env, `/api/subscriptions/${sub.id}/renew`, { method: "POST", cookie, body: { price: "abc" } })).status, 400);
});

test("5 http 跳 https（308），localhost 不跳", async () => {
  const env = makeEnv();
  const page = await rawCall(env, "http://sub.example.com/?a=1");
  assert.equal(page.status, 308);
  assert.equal(page.headers.get("location"), "https://sub.example.com/?a=1");
  const api = await rawCall(env, "http://sub.example.com/api/login", { method: "POST", body: "{}" });
  assert.equal(api.status, 308);
  assert.equal(api.headers.get("location"), "https://sub.example.com/api/login");
  assert.equal((await rawCall(env, "http://localhost/")).status, 200);
  assert.equal((await rawCall(env, "http://127.0.0.1/api/status")).status, 200);
  assert.equal((await rawCall(env, "http://[::1]/")).status, 200);
});

function insertDue(env, count) {
  const today = todayInTimezone();
  const stmt = env.DB.db.prepare(
    `INSERT INTO subscriptions (name, category, start_date, expiry_date, cycle_months, price, currency,
      auto_renew, status, reminder_days, payment_method, notes, icon_domain, type, created_at, updated_at)
     VALUES (?, '', ?, ?, 1, 25, 'CNY', 0, 'active', '7,3,1,0', '', '', '', 'subscription', 0, 0)`);
  for (let i = 0; i < count; i++) stmt.run(`到期软件${i}`, addDays(today, -30), today);
  return today;
}

test("8 提醒超长分片：120 条企业微信每片不超 2048 字节且全部送达", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x" },
  });
  const today = insertDue(env, 120);
  const contents = [];
  const restore = mockFetch(async (url, opts) => {
    contents.push(JSON.parse(opts.body).text.content);
    return Response.json({ errcode: 0, errmsg: "ok" });
  });
  try {
    const r = await runReminders(env, { now: fixedNow(today) });
    assert.equal(r.ok, true);
    assert.equal(r.sent, 120);
    assert.ok(contents.length > 1, "应分片发送");
    for (const c of contents) assert.ok(new TextEncoder().encode(c).length <= 2048, `分片超长 ${c.length}`);
    const names = contents.flatMap((c) => [...c.matchAll(/到期软件\d+/g)].map((m) => m[0]));
    assert.equal(new Set(names).size, 120);
    assert.equal((await runReminders(env, { now: fixedNow(today) })).sent, 0);
  } finally { restore(); }
});

test("8 分片中途失败：已发不重复，失败片重试补发", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "wecom", wecom_webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x" },
  });
  const today = insertDue(env, 60);
  const contents = [];
  let callNo = 0;
  let failSecond = true;
  const restore = mockFetch(async (url, opts) => {
    callNo++;
    contents.push(JSON.parse(opts.body).text.content);
    if (failSecond && callNo === 2) return Response.json({ errcode: 93000, errmsg: "invalid webhook" });
    return Response.json({ errcode: 0, errmsg: "ok" });
  });
  try {
    const first = await runReminders(env, { now: fixedNow(today) });
    assert.equal(first.ok, false);
    assert.ok(first.sent > 0 && first.sent < 60, `部分成功 sent=${first.sent}`);
    const firstNames = contents.flatMap((c) => [...c.matchAll(/到期软件\d+/g)].map((m) => m[0]));
    const failedNames = [...contents[1].matchAll(/到期软件\d+/g)].map((m) => m[0]);
    const okNames = firstNames.filter((n) => !failedNames.includes(n));
    contents.length = 0;
    failSecond = false;
    const retry = await runReminders(env, { now: fixedNow(today) });
    assert.equal(retry.ok, true);
    assert.equal(retry.sent, failedNames.length);
    const retryNames = contents.flatMap((c) => [...c.matchAll(/到期软件\d+/g)].map((m) => m[0]));
    assert.deepEqual(retryNames.sort(), failedNames.sort());
    assert.equal(retryNames.some((n) => okNames.includes(n)), false);
    assert.equal((await runReminders(env, { now: fixedNow(today) })).sent, 0);
  } finally { restore(); }
});

test("9 坏 JSON/空对象保存设置报错且不改已存设置；坏 JSON 续费不生效", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "webhook", webhook: "https://example.com/hook" } });
  const badJson = await rawCall(env, "http://localhost/api/settings", {
    method: "POST", cookie, headers: { "content-type": "application/json" }, body: "{bad json",
  });
  assert.equal(badJson.status, 400);
  assert.equal((await call(env, "/api/settings", { cookie })).data.notify.channel, "webhook");
  const empty = await call(env, "/api/settings", { method: "POST", cookie, body: {} });
  assert.equal(empty.status, 400);
  assert.equal((await call(env, "/api/settings", { cookie })).data.notify.channel, "webhook");
  const bogus = await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "bogus" } });
  assert.equal(bogus.status, 400);
  assert.equal((await call(env, "/api/settings", { cookie })).data.notify.channel, "webhook");

  const sub = await addSub(env, cookie, { name: "月付" });
  const badRenew = await rawCall(env, `http://localhost/api/subscriptions/${sub.id}/renew`, {
    method: "POST", cookie, headers: { "content-type": "application/json" }, body: "{bad",
  });
  assert.equal(badRenew.status, 400);
  const list = (await call(env, "/api/subscriptions", { cookie })).data.subscriptions;
  assert.equal(list.find((s) => s.id === sub.id).expiry_date, sub.expiry_date);
});

test("10 Telegram ok:false 判失败并释放占位，修好后可重试", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "telegram", bot_token: "123:abc", chat_id: "42" },
  });
  const today = insertDue(env, 1);
  let ok = false;
  const restore = mockFetch(async () => Response.json(
    ok ? { ok: true, result: {} } : { ok: false, description: "Bad Request: chat not found" }));
  try {
    const failed = await runReminders(env, { now: fixedNow(today) });
    assert.equal(failed.ok, false);
    assert.equal(failed.sent, 0);
    assert.match(failed.error, /chat not found/);
    ok = true;
    const retried = await runReminders(env, { now: fixedNow(today) });
    assert.equal(retried.ok, true);
    assert.equal(retried.sent, 1);
    assert.equal((await runReminders(env, { now: fixedNow(today) })).sent, 0);
  } finally { restore(); }
});

test("通知密钥输入框默认打码（type=password）", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["sSendkey", "sToken", "sWecomWebhook", "sWebhook"]) {
    assert.match(html, new RegExp(`<input type="password" id="${id}"`), id);
    assert.match(html, new RegExp(`data-toggle="${id}"`), id);
  }
  // Bot Token 用 text 框加星号掩码，点显示看完整值
  assert.match(html, /<input type="text" id="sBotToken"/);
  assert.match(html, /data-toggle="sBotToken"/);
});

test("推送时间校验：整 5 分钟才合法", () => {
  assert.equal(normalizeNotifyTime("09:00"), "09:00");
  assert.equal(normalizeNotifyTime("20:30"), "20:30");
  assert.equal(normalizeNotifyTime("23:55"), "23:55");
  assert.equal(normalizeNotifyTime("09:03"), null);
  assert.equal(normalizeNotifyTime("24:00"), null);
  assert.equal(normalizeNotifyTime("9点"), null);
  assert.equal(normalizeNotifyTime(""), null);
});

test("推送时间窗口：到点后 1 小时内发，之前和之后不发（北京时间）", () => {
  // 2026-12-13T01:00Z = 北京时间 09:00
  assert.equal(isNotifyTimeDue(new Date("2026-12-13T00:55:00Z"), "Asia/Shanghai", "09:00"), false);
  assert.equal(isNotifyTimeDue(new Date("2026-12-13T01:00:00Z"), "Asia/Shanghai", "09:00"), true);
  assert.equal(isNotifyTimeDue(new Date("2026-12-13T01:59:00Z"), "Asia/Shanghai", "09:00"), true);
  assert.equal(isNotifyTimeDue(new Date("2026-12-13T02:00:00Z"), "Asia/Shanghai", "09:00"), false);
  assert.equal(isNotifyTimeDue(new Date("2026-12-13T12:30:00Z"), "Asia/Shanghai", "20:30"), true);
});

test("推送时间可保存/读取，填错报错且不改已存值", async () => {
  const { env, cookie } = await setupEnv();
  let r = await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "telegram", notify_time: "20:30" } });
  assert.equal(r.status, 200);
  r = await call(env, "/api/settings", { cookie });
  assert.equal(r.data.notify.notify_time, "20:30");
  r = await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "telegram", notify_time: "20:33" } });
  assert.equal(r.status, 400);
  r = await call(env, "/api/settings", { cookie });
  assert.equal(r.data.notify.notify_time, "20:30");
});

test("定时触发没到推送时间不发且不占位，到点才发；手动检查不受限制", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", {
    method: "POST", cookie,
    body: { channel: "telegram", bot_token: "123:abc", chat_id: "42", notify_time: "20:30" },
  });
  const today = insertDue(env, 1);
  const restore = mockFetch(async () => Response.json({ ok: true, result: {} }));
  try {
    // 未到推送时间不发送
    const today = todayInTimezone();
    const early = await runReminders(env, { scheduled: true, now: new Date(`${today}T01:00:00Z`) });
    assert.equal(early.sent, 0);
    // 到点发送；提前触发不占位
    const due = await runReminders(env, { scheduled: true, now: new Date(`${today}T12:30:00Z`) });
    assert.equal(due.sent, 1);
  } finally { restore(); }
});

test("月均按开始日到到期日的实际跨度算，时长只是定位到期日", () => {
  // 月均按手改后的实际跨度计算
  const manual = presentSubscription(
    { name: "m", price: 60, cycle_months: 1, start_date: "2026-12-14", expiry_date: "2027-02-14", auto_renew: 0 }, "2026-12-14");
  assert.equal(manual.monthly_cost, 30);
  const span45 = presentSubscription(
    { name: "n", price: 45, cycle_months: 1, start_date: "2026-12-14", expiry_date: "2027-01-28", auto_renew: 0 }, "2026-12-14");
  assert.equal(span45.monthly_cost, +(45 / (1 + 14 / 31)).toFixed(2));
  const year = presentSubscription(
    { name: "y", price: 43.05, cycle_months: 12, start_date: "2026-02-21", expiry_date: "2027-02-21", auto_renew: 0 }, "2026-12-14");
  assert.equal(year.monthly_cost, +(43.05 / 12).toFixed(2));
});

test("月均整月容差：31 天制与实际月份差几天都按整月", () => {
  // 31 天跨度按整月
  const by31 = presentSubscription(
    { name: "a", price: 60, cycle_months: 1, start_date: "2026-02-01", expiry_date: "2026-03-04", auto_renew: 0 }, "2026-02-01");
  assert.equal(by31.monthly_cost, 60);
  const off1 = presentSubscription(
    { name: "b", price: 60, cycle_months: 1, start_date: "2026-12-14", expiry_date: "2027-01-15", auto_renew: 0 }, "2026-12-14");
  assert.equal(off1.monthly_cost, 60);
});

test("撤销删除往返：删后列表不见、restore 回原条目、重复 restore 404", async () => {
  const { env, cookie } = await setupEnv();
  const sub = await addSub(env, cookie, { name: "误删的", notes: "备注还在" });
  assert.equal((await call(env, `/api/subscriptions/${sub.id}`, { method: "DELETE", cookie })).status, 200);
  assert.equal((await call(env, "/api/subscriptions", { cookie })).data.subscriptions.length, 0);
  const restored = await call(env, `/api/subscriptions/${sub.id}/restore`, { method: "POST", cookie, body: {} });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.subscription.id, sub.id);
  assert.equal(restored.data.subscription.name, "误删的");
  assert.equal(restored.data.subscription.notes, "备注还在");
  assert.equal(restored.data.subscription.expiry_date, sub.expiry_date);
  const list = (await call(env, "/api/subscriptions", { cookie })).data.subscriptions;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, sub.id);
  // 没删的条目和不存在的 id 都不能 restore
  assert.equal((await call(env, `/api/subscriptions/${sub.id}/restore`, { method: "POST", cookie, body: {} })).status, 404);
  assert.equal((await call(env, "/api/subscriptions/99999/restore", { method: "POST", cookie, body: {} })).status, 404);
  // 未登录不能 restore
  await call(env, `/api/subscriptions/${sub.id}`, { method: "DELETE", cookie });
  assert.equal((await call(env, `/api/subscriptions/${sub.id}/restore`, { method: "POST", body: {} })).status, 401);
});

test("scheduled 入口：走 waitUntil，内部出错被吞不抛", async () => {
  const { env, cookie } = await setupEnv();
  await call(env, "/api/settings", { method: "POST", cookie, body: { channel: "none" } });
  let waited = null;
  const ctx = { waitUntil(p) { waited = p; } };
  await worker.scheduled({}, env, ctx);
  assert.ok(waited instanceof Promise, "scheduled 必须把工作交给 waitUntil");
  await waited; // 正常路径不抛
  // 配置损坏时 runReminders 抛错，scheduled 应记录日志而不是把异常抛给运行时
  env.DB.db.prepare(
    "INSERT INTO settings (key, value) VALUES ('notify_config', 'null') ON CONFLICT(key) DO UPDATE SET value = 'null'"
  ).run();
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    let waited2 = null;
    await worker.scheduled({}, env, { waitUntil(p) { waited2 = p; } });
    await waited2;
  } finally { console.error = originalError; }
  assert.ok(errors.some((e) => e.includes("reminders_failed")), "出错应记 reminders_failed 日志");
});

test("部署脚本：apply-custom-domain 写 routes、重复 routes 拒绝；ensure-d1 缺配置明确报错", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const run = promisify(execFile);
  const dir = mkdtempSync(join(tmpdir(), "billory-scripts-"));
  try {
    mkdirSync(join(dir, "scripts"));
    copyFileSync(new URL("../scripts/apply-custom-domain.mjs", import.meta.url), join(dir, "scripts/apply-custom-domain.mjs"));
    copyFileSync(new URL("../scripts/ensure-d1.mjs", import.meta.url), join(dir, "scripts/ensure-d1.mjs"));
    const tomlPath = join(dir, "wrangler.toml");
    const script = join(dir, "scripts/apply-custom-domain.mjs");
    // 写 routes
    writeFileSync(tomlPath, 'name = "subscription-manager"\nworkers_dev = true\n');
    await run(process.execPath, [script], { env: { ...process.env, CUSTOM_DOMAIN: "sub.example.com" } });
    const written = readFileSync(tomlPath, "utf8");
    assert.ok(written.includes("[[routes]]"), "应写入 routes 段");
    assert.ok(written.includes('pattern = "sub.example.com"'), "routes 应带域名");
    assert.ok(written.includes("custom_domain = true"), "应标 custom_domain");
    // 已有 routes 再跑应拒绝且不改文件
    await assert.rejects(
      run(process.execPath, [script], { env: { ...process.env, CUSTOM_DOMAIN: "other.example.com" } }),
      /已有 \[\[routes\]\]/);
    assert.equal(readFileSync(tomlPath, "utf8"), written);
    // ensure-d1 缺密钥/库名不合法时明确报错退出，不碰网络
    const ensure = join(dir, "scripts/ensure-d1.mjs");
    await assert.rejects(
      run(process.execPath, [ensure], { env: { PATH: process.env.PATH } }),
      (err) => err.code === 1 && /缺少 CLOUDFLARE_API_TOKEN/.test(err.stderr));
    await assert.rejects(
      run(process.execPath, [ensure], {
        env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: "x", CLOUDFLARE_ACCOUNT_ID: "y", D1_DATABASE_NAME: "坏名字!" },
      }),
      (err) => err.code === 1 && /D1_DATABASE_NAME/.test(err.stderr));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("假 D1 batch 原子性：第二条失败第一条也回滚", async () => {
  const { FakeD1 } = await import("./helpers.mjs");
  const db = new FakeD1();
  await db.prepare("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)").run();
  await assert.rejects(db.batch([
    db.prepare("INSERT INTO t (id, v) VALUES (1, 'a')"),
    db.prepare("INSERT INTO t (id, v) VALUES (1, 'dup')"),
  ]));
  const rows = await db.prepare("SELECT * FROM t").all();
  assert.equal(rows.results.length, 0, "batch 失败不应留部分成功");
  // 成功 batch 全部落库，语句计数逐条计
  db.rounds = 0;
  await db.batch([
    db.prepare("INSERT INTO t (id, v) VALUES (1, 'a')"),
    db.prepare("INSERT INTO t (id, v) VALUES (2, 'b')"),
  ]);
  assert.equal(db.rounds, 2);
  assert.equal((await db.prepare("SELECT * FROM t").all()).results.length, 2);
});
