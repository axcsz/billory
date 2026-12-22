# 安全说明

Billory 是单人自部署工具，订阅数据存在部署者自己的 Cloudflare 账号里；取图标时会把订阅名或域名发给外部服务，见下面图标一条。

- **登录**：密码用 PBKDF2（10 万次迭代）哈希存储；会话令牌在库里只存 SHA-256。Cookie 为 HttpOnly + SameSite=Lax，HTTPS 下带 `__Host-` 前缀防兄弟子域名覆盖。登录与改密码都有 15 分钟 10 次的尝试限速，IPv6 按 /64 网段计。
- **提醒渠道密钥**：通过 GitHub Actions 部署时，工作流会生成 `NOTIFY_ENCRYPTION_KEY` 并写入 Worker Secret，提醒配置随后用 AES-GCM 加密存入 D1。不要删除或更换这把钥匙，否则已加密配置无法读取；确需恢复时应写回原钥匙，或重新填写提醒设置。本地或手动部署若没配钥匙，提醒配置会明文保存。
- **图标**：显示图标时，服务端会把订阅名发给 Apple iTunes 搜索接口；查不到时，会把手填或按名称匹配的域名发给官网、DuckDuckGo 或 Google 的 favicon 服务。当前没有关闭图标请求的开关。图标响应只接受限长位图，并限制重定向。
- **传输与页面**：非本地 HTTP 请求会跳转 HTTPS。页面设置 CSP、HSTS 和 `frame-ancestors 'none'`；带异源 Origin 的非 GET/HEAD API 请求会被拒绝。
- **备份文件**：导出的 JSON 含未删除的订阅数据，不含登录密码和提醒密钥，请当私人文件保管。
- **Workers Logs**：`wrangler.toml` 开启了全采样日志，记录请求路径、状态和错误信息，只有 Cloudflare 账号持有者能看。排查问题时不要把完整日志公开贴出，里面可能带请求路径等细节。

发现漏洞时，优先使用 GitHub 的私密漏洞报告；若仓库未启用，再私下联系维护者。不要在公开 issue 里附带漏洞细节、真实密钥或数据。
