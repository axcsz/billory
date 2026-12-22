// 两份测试共用的假 D1 与接口调用工具。
import { DatabaseSync } from "node:sqlite";
import worker, { resetSchemaCacheForTests, todayInTimezone } from "../src/index.js";

export class FakeD1 {
  constructor() { this.db = new DatabaseSync(":memory:"); this.rounds = 0; this.batchQueue = Promise.resolve(); }
  prepare(sql) {
    const db = this.db, self = this;
    let params = [];
    const stmt = {
      bind(...p) { params = p; return stmt; },
      // rounds 按实际执行的语句数计：first/all/run 各算一条，batch 内逐条计。
      async first() { self.rounds++; const row = db.prepare(sql).get(...params); return row ? { ...row } : null; },
      async all() { self.rounds++; return { results: db.prepare(sql).all(...params).map((r) => ({ ...r })) }; },
      async run() {
        self.rounds++;
        // 模拟 D1 的 results 返回格式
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
  // 与真实 D1 一样全有全无：任一条失败整批回滚。
  async batch(stmts) {
    // 并发请求共用一个 SQLite 连接，batch 排队执行，避免事务嵌套；
    // 真实 D1 里各请求独立，batch 内部仍是全有全无。
    const runBatch = async () => {
      this.db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        this.db.exec("COMMIT");
        return out;
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    };
    const result = this.batchQueue.then(runBatch, runBatch);
    this.batchQueue = result.catch(() => {});
    return result;
  }
}

export function makeEnv() {
  resetSchemaCacheForTests(); // 新假数据库要重新建表
  return { DB: new FakeD1(), TIMEZONE: "Asia/Shanghai", ASSETS: { fetch: async () => new Response("ok") } };
}

export async function call(env, path, { method = "GET", body, cookie, headers = {}, rawBody } = {}) {
  const res = await worker.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  }), env);
  const data = await res.clone().json().catch(() => ({}));
  const setCookie = res.headers.get("set-cookie") || "";
  return { status: res.status, data, headers: res.headers, cookie: setCookie.split(";")[0] || cookie };
}

export async function rawCall(env, url, { method = "GET", body, cookie, headers = {} } = {}) {
  const res = await worker.fetch(new Request(url, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    body,
  }), env);
  const data = await res.clone().json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

export async function setupEnv() {
  const env = makeEnv();
  const { cookie } = await call(env, "/api/setup", { method: "POST", body: { password: "secret123" } });
  return { env, cookie };
}

export function mockFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; };
}

export function addDaysStr(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const addDays = addDaysStr;

// 固定在某日北京时间中午，避免用例跨零点时建数据与断言不在同一天。
export function fixedNow(dateStr = todayInTimezone()) {
  return new Date(`${dateStr}T04:00:00Z`);
}
