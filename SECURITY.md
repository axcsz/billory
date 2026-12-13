# 安全说明

Billory 是单人自部署工具，数据只在部署者自己的 Cloudflare 账号里。设计取舍写清楚，方便部署前判断：

- **登录**：密码用 PBKDF2（10 万次迭代）哈希存储；会话令牌在库里只存 SHA-256，Cookie 为 HttpOnly + SameSite=Lax，https 下带 `__Host-` 前缀防兄弟子域名覆盖。登录与改密码都有 15 分钟 10 次的尝试限速（IPv6 按 /64 网段计）。
- **提醒渠道密钥**（Bot Token、SendKey、Webhook 地址等）：整份配置 AES-GCM 加密存在 D1 的 settings 表里，钥匙只在 Worker Secret 里、不进数据库（首次部署时流水线自动生成，或部署者自备 GitHub Secret `NOTIFY_ENCRYPTION_KEY`）。D1 数据单独泄露读不出密钥；但 Cloudflare Token 泄露仍能部署 Worker 读到钥匙，请按 README 给 Token 最小权限并设过期时间。
- **图标**：为了显示 app 图标，服务端会把订阅名字发给 Apple iTunes 搜索接口、把域名请求到对应官网的 favicon。介意的话可以在编辑里留空域名并改个不含真实 app 名的名字，或不用图标功能（取不到就显示首字头像）。图标响应只接受位图类型并限长、限重定向。
- **传输与页面**：http 自动跳 https；页面带 CSP（只放行本站资源）、frame-ancestors 'none'、HSTS；API 有 Origin 检查防兄弟子站 CSRF。
- **备份文件**：导出的 JSON 含全部订阅数据（不含登录密码和提醒密钥），请当私人文件保管。

发现漏洞请在 GitHub 仓库开 issue（不要附带真实密钥/数据），或私下联系仓库维护者。
