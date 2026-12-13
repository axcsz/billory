// 部署前用 Cloudflare API 找到（或创建）D1 数据库，并把真实 database_id 写进 wrangler.toml。
// 需要环境变量：CLOUDFLARE_API_TOKEN、CLOUDFLARE_ACCOUNT_ID
// 可选：D1_DATABASE_NAME（默认 subscription-manager）
import { readFileSync, writeFileSync } from "node:fs";

const token = process.env.CLOUDFLARE_API_TOKEN;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const dbName = process.env.D1_DATABASE_NAME || "subscription-manager";

if (!token || !accountId) {
  console.error("缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID，请在 GitHub 仓库 Settings → Secrets and variables → Actions 里添加。");
  process.exit(1);
}

const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database`;
const headers = { Authorization: `Bearer ${token}`, "content-type": "application/json" };

async function cfApi(url, options = {}) {
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const msg = data.errors?.map((e) => `${e.code}: ${e.message}`).join("; ") || `HTTP ${res.status}`;
    throw new Error(`Cloudflare API 调用失败：${msg}`);
  }
  return data.result;
}

// 列出已有数据库，找同名的
let database = null;
for (let page = 1; page <= 10 && !database; page++) {
  const list = await cfApi(`${base}?per_page=100&page=${page}`);
  if (!Array.isArray(list) || list.length === 0) break;
  database = list.find((db) => db.name === dbName) || null;
  if (list.length < 100) break;
}

if (!database) {
  console.log(`D1 数据库「${dbName}」不存在，正在创建…`);
  database = await cfApi(base, { method: "POST", body: JSON.stringify({ name: dbName }) });
  console.log("创建成功。");
} else {
  console.log(`找到已有 D1 数据库「${dbName}」。`);
}

const configPath = new URL("../wrangler.toml", import.meta.url);
let config = readFileSync(configPath, "utf8");
config = config.replace(
  /database_id\s*=\s*"[^"]*"/,
  `database_id = "${database.uuid}"`
);
config = config.replace(
  /database_name\s*=\s*"[^"]*"/,
  `database_name = "${dbName}"`
);
// 替换没命中（配置格式变了）就报错退出，别拿着占位符去部署、报看不懂的错
if (!config.includes(`database_id = "${database.uuid}"`) || !config.includes(`database_name = "${dbName}"`)) {
  console.error("wrangler.toml 里没找到 database_id / database_name，没法写入 D1 数据库信息，请检查 wrangler.toml 格式。");
  process.exit(1);
}
writeFileSync(configPath, config);
console.log(`wrangler.toml 已更新：database_name=${dbName}`);
