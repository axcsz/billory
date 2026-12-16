// 部署前查找或创建 D1 数据库，并把 database_id 写入 wrangler.toml。
// 需要 CLOUDFLARE_API_TOKEN、CLOUDFLARE_ACCOUNT_ID；D1_DATABASE_NAME 可选。
import { readFileSync, writeFileSync } from "node:fs";

const token = process.env.CLOUDFLARE_API_TOKEN;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const dbName = process.env.D1_DATABASE_NAME || "subscription-manager";
if (!/^[A-Za-z0-9_-]+$/.test(dbName)) {
  console.error(`D1_DATABASE_NAME「${dbName}」不合法，只能用字母、数字、下划线和连字符。`);
  process.exit(1);
}

if (!token || !accountId) {
  console.error("缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID，请在 GitHub 仓库 Settings → Secrets and variables → Actions 里添加。");
  process.exit(1);
}

const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database`;
const headers = { Authorization: `Bearer ${token}`, "content-type": "application/json" };

async function cfApi(url, options = {}) {
  // 请求超时或瞬时错误时退避重试。
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    try {
      const res = await fetch(url, { ...options, headers, signal: AbortSignal.timeout(15000) });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success !== false) return data;
      const msg = data.errors?.map((e) => `${e.code}: ${e.message}`).join("; ") || `HTTP ${res.status}`;
      lastError = new Error(`Cloudflare API 调用失败：${msg}`);
      if (res.status !== 429 && res.status < 500) throw lastError;
    } catch (err) {
      if (err === lastError) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

let database = null;
for (let page = 1; !database; page++) {
  const data = await cfApi(`${base}?per_page=100&page=${page}`);
  const list = Array.isArray(data.result) ? data.result : [];
  database = list.find((db) => db.name === dbName) || null;
  const totalPages = data.result_info?.total_pages || 1;
  if (!list.length || page >= totalPages) break;
}

if (!database) {
  console.log(`D1 数据库「${dbName}」不存在，正在创建…`);
  database = (await cfApi(base, { method: "POST", body: JSON.stringify({ name: dbName }) })).result;
  console.log("创建成功。");
} else {
  console.log(`找到已有 D1 数据库「${dbName}」。`);
}

const configPath = new URL("../wrangler.toml", import.meta.url);
let config = readFileSync(configPath, "utf8");
// 从 [[d1_databases]] 段开始替换首个 database_id 和 database_name。
const d1Section = config.indexOf("[[d1_databases]]");
if (d1Section >= 0) {
  const head = config.slice(0, d1Section);
  let tail = config.slice(d1Section);
  tail = tail.replace(/database_id\s*=\s*"[^"]*"/, `database_id = "${database.uuid}"`);
  tail = tail.replace(/database_name\s*=\s*"[^"]*"/, `database_name = "${dbName}"`);
  config = head + tail;
}
// 未找到待替换字段时报错，避免用占位符部署。
if (!config.includes(`database_id = "${database.uuid}"`) || !config.includes(`database_name = "${dbName}"`)) {
  console.error("wrangler.toml 里没找到 database_id / database_name，没法写入 D1 数据库信息，请检查 wrangler.toml 格式。");
  process.exit(1);
}
writeFileSync(configPath, config);
console.log(`wrangler.toml 已更新：database_name=${dbName}（此修改是部署时自动写入的，不要提交到 git）`);
