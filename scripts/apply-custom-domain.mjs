// 部署前把 CUSTOM_DOMAIN（GitHub Variables 或 Secrets 里填的域名）写进 wrangler.toml，
// 这样 wrangler deploy 会自动把域名绑到 Worker（custom_domain，HTTPS 自动配）。
// 没填就什么都不做，照常部署到 workers.dev 地址。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function normalizeCustomDomain(raw) {
  let domain = String(raw || "").trim().toLowerCase();
  if (!domain) return "";
  domain = domain.replace(/^https?:\/\//, "").replace(/\/$/, "").replace(/\.$/, "");
  if (domain.includes("/")) {
    throw new Error(`CUSTOM_DOMAIN「${raw}」带了路径，请只填域名本身，如 sub.example.com。`);
  }
  // 只接受普通域名（子域名或裸域名），不接受通配符、IP、带端口或路径的写法。
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) {
    throw new Error(`CUSTOM_DOMAIN「${raw}」不是合法域名，请只填域名本身，如 sub.example.com（不要带 https:// 和路径）。`);
  }
  return domain;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const domain = normalizeCustomDomain(process.env.CUSTOM_DOMAIN);
  if (!domain) {
    console.log("未配置 CUSTOM_DOMAIN，跳过自定义域名绑定。");
  } else {
    const path = new URL("../wrangler.toml", import.meta.url);
    const toml = readFileSync(path, "utf8");
    if (toml.includes("[[routes]]")) {
      throw new Error("wrangler.toml 里已有 [[routes]]，为避免重复绑定已停止。请删掉旧的 routes 配置再部署。");
    }
    writeFileSync(path, `${toml.trimEnd()}\n\n# 由 GitHub Actions 按 CUSTOM_DOMAIN 自动写入，本地不用改。\n[[routes]]\npattern = "${domain}"\ncustom_domain = true\n`);
    console.log(`已写入自定义域名绑定：${domain}`);
  }
}
