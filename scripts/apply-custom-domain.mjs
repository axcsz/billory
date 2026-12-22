// 部署前把 CUSTOM_DOMAIN 写入 wrangler.toml 以绑定自定义域名；未设置则跳过。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function normalizeCustomDomain(raw) {
  let domain = String(raw || "").trim().toLowerCase();
  if (!domain) return "";
  domain = domain.replace(/^https?:\/\//, "").replace(/\/$/, "").replace(/\.$/, "");
  if (domain.includes("/")) {
    throw new Error(`CUSTOM_DOMAIN「${raw}」带了路径，请只填域名本身，如 sub.example.com。`);
  }
  // 只接受普通域名。
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) {
    throw new Error(`CUSTOM_DOMAIN「${raw}」不是合法域名，请只填域名本身，如 sub.example.com（不要带 https:// 和路径）。`);
  }
  return domain;
}

// 绑了自定义域名就关掉 workers.dev 入口，免得绕过域名上的外层防护直达 Worker；没绑保持开。
export function setWorkersDev(toml, enabled) {
  if (/^workers_dev\s*=\s*(true|false)\s*$/m.test(toml)) {
    return toml.replace(/^workers_dev\s*=\s*(true|false)\s*$/m, `workers_dev = ${enabled}`);
  }
  return toml.replace(/^(name\s*=.*)$/m, `$1\nworkers_dev = ${enabled}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const domain = normalizeCustomDomain(process.env.CUSTOM_DOMAIN);
  const path = new URL("../wrangler.toml", import.meta.url);
  const toml = readFileSync(path, "utf8");
  if (!domain) {
    writeFileSync(path, setWorkersDev(toml, true));
    console.log("未配置 CUSTOM_DOMAIN，跳过自定义域名绑定，workers.dev 入口保持开启。");
  } else {
    if (toml.includes("[[routes]]")) {
      throw new Error("wrangler.toml 里已有 [[routes]]，为避免重复绑定已停止。请删掉旧的 routes 配置再部署。");
    }
    writeFileSync(path, `${setWorkersDev(toml, false).trimEnd()}\n\n# 由 GitHub Actions 按 CUSTOM_DOMAIN 自动写入，本地不用改。\n[[routes]]\npattern = "${domain}"\ncustom_domain = true\n`);
    console.log(`已写入自定义域名绑定：${domain}，并关闭 workers.dev 入口。`);
  }
}
