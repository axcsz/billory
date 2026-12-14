# Billory · 订阅助手

**Your Personal Subscription Ledger** — 把周期性支出、订阅费用和一次性购买统一记在一本账上。

[![CI](https://github.com/axcsz/billory/actions/workflows/ci.yml/badge.svg)](https://github.com/axcsz/billory/actions/workflows/ci.yml)
[![Deploy](https://github.com/axcsz/billory/actions/workflows/deploy.yml/badge.svg)](https://github.com/axcsz/billory/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/github/license/axcsz/billory)](LICENSE)
[![Stars](https://img.shields.io/github/stars/axcsz/billory)](https://github.com/axcsz/billory/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/axcsz/billory)](https://github.com/axcsz/billory/commits/main)
[![Language](https://img.shields.io/github/languages/top/axcsz/billory)](https://github.com/axcsz/billory)

记自己 app / 软件会员订阅的小工具。录入订阅和到期时间，快到期时发消息提醒你续费，或者提醒你关掉自动续费。

跑在 Cloudflare 上（Workers + D1），个人用基本免费。每个人部署到自己的 Cloudflare 账号，数据只在自己账号里。

## 功能

- 添加、编辑、删除订阅：软件名、分类（可下拉选，也可自己填）、开始日、时长、价格、自动续费开关、支付方式、备注。到期日按开始日和时长算。价格可选币种（人民币/美元/欧元/英镑/日元/港币/台币），概览按币种分开算月费，不做汇率换算。
- 买断的软件也能记：添加时选「买断」，填购买日期和一次性价格就行。买断没有到期日，不发提醒，也不算进每月花费，列表里有单独的「买断」筛选。
- 首页按到期从近到远排，7 天内到期标黄、已过期标红，每条显示折合每月花费和本周期进度条。续费点一下，到期日就往后顺延一个周期（月末续费不漂移：1月31日月付续两次回到3月31日）。
- 首页有每月支出、一年约、支出趋势（近 6 个月）和分类支出图，多币种时下拉切换看各币种金额（图表只算主币种并标注）。顶部「订阅中 / 7 天内到期 / 已过期」胶囊点一下就能筛选。
- 外观可调：清爽现代 / 活泼暖色 / 极简黑白三套配色 × 舒适 / 紧凑两种布局 × 浅色 / 深色 / 跟随系统。
- app 图标自己找：先按名字查苹果 App Store 的图标，查不到再取官网图标（内置 40 多个常见 app 的对照）。都取不到就显示彩色首字头像，也可以在编辑里手填官网域名。
- 每天按设置里选定的时间（北京时间，默认 9 点）检查一次，在到期前 7 / 3 / 1 / 0 天汇总发一条提醒，天数可以改，留空就是这条不提醒。同一档只发一次。某天没检查成或推送失败，第二天会补发；推送时间设在 23 点档也能跨午夜补发满 1 小时。
- 提醒渠道：Server酱、PushPlus、企业微信群机器人、Telegram、Bark（iPhone 推送，服务器留空用官方 api.day.app，自建服务器填自己的地址）、通用 Webhook。
- 登录密码保护（至少 8 位，登录和改密码都有尝试限速）。数据可导出备份、导入恢复，重复导入同一份备份会跳过已有的条目；双设备同时编辑同一条会明确提示冲突，不互相覆盖。
- 手机上单列卡片，电脑宽屏两到三列排布。手机浏览器打开就能用，也可以加到桌面。

## 部署步骤（GitHub Actions 自动部署）

不用在自己电脑上装东西。代码推到 GitHub 后，Actions 会部署到你的 Cloudflare。

### 第 1 步：拿到 Cloudflare API Token 和 Account ID

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，右上角头像 → **My Profile** → **API Tokens** → **Create Token** → **Create Custom Token**，只给部署需要的最小权限（Account 级别）：
   - **Workers Scripts** → **Edit**
   - **D1** → **Edit**
   - **Account Settings** → **Read**（wrangler 部署时要读账号信息）
2. 想绑自己的域名（第 3 步填 `CUSTOM_DOMAIN`）的话，再加两条 Zone 级别权限：
   - **Workers Routes** → **Edit**
   - **DNS** → **Edit**

   Zone Resources 选 **Include → 你的域名**。不绑域名可以不加。
3. Account Resources 选 **Include → 你的账号**；建议给 Token 设一个过期时间（比如 1 年），到期前换新。然后 Continue → Create Token，复制生成的 Token（只显示一次）。
   > 这个 Token 能部署 Worker、读写 D1，请当密码保管：只放 GitHub Secrets，不要提交进仓库或发给别人。
5. Account ID 在控制台 **Workers & Pages** 页面右侧能看到，复制下来。

### 第 2 步：把代码放到你的 GitHub 仓库

Fork 本仓库，或者新建一个仓库把代码推上去。Fork 的话记得去仓库的 **Actions** 页点一下启用工作流。

### 第 3 步：在 GitHub 仓库里添加 Secrets

仓库 **Settings → Secrets and variables → Actions → New repository secret**，添加两个：

| 名字 | 值 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 第 1 步复制的 Token |
| `CLOUDFLARE_ACCOUNT_ID` | 第 1 步复制的 Account ID |

想绑自己的域名，再到 **Variables** 页签（或同样加成 Secret）添加一个：

| 名字 | 值 |
|---|---|
| `CUSTOM_DOMAIN` | 你域名下的子域名，如 `sub.example.com`（只填域名，不要带 `https://`） |

填了之后每次部署都会把这个域名绑到 Worker，HTTPS 会配好。不填就只用 workers.dev 地址。域名要先在同一个 Cloudflare 账号里托管。

提醒渠道的密钥（Bot Token 等）默认加密存储：首次部署时流水线会自动生成一把加密钥匙写入 Worker（不经过任何人手里），已有明文配置会在下次读取时自动加密。想自己保管钥匙的，可在首次部署前加一个 Secret `NOTIFY_ENCRYPTION_KEY`（随机串，如 `openssl rand -base64 32` 生成），流水线会用它而不是自动生成的。**钥匙一旦写入就不要删 Worker 上的这个 Secret**，删了已加密的提醒配置读不出来，只能重新填写。

### 第 4 步：触发部署

往 `main` 分支推一次代码，或者去 **Actions → Deploy to Cloudflare → Run workflow** 手动运行。

工作流会用 CF API 创建 D1 数据库（已有同名就复用），再部署 Worker。数据库表在第一次打开页面时建好。跑完后在日志最后能看到访问地址，形如 `https://subscription-manager.<你的子域>.workers.dev`。

> 国内访问 workers.dev 偶尔不稳定，建议按第 3 步填 `CUSTOM_DOMAIN` 绑自己的域名。

### 第 5 步：第一次打开

部署完成后立刻打开地址设置登录密码。还没设密码时，第一个打开页面的人就能设置，所以不要先把地址发给别人。设好后点右上角「设置」配置提醒渠道，点「保存并发送测试提醒」确认手机能收到，最后开始添加你的订阅。

## 以后更新

改完代码推到 `main` 就会重新部署（只改 README/LICENSE 等文档不会触发部署），数据在 D1 里不会丢。部署后工作流会自动冒烟检查接口是否正常，失败会红掉提醒你。
想改数据库名，在 GitHub 仓库 **Settings → Secrets and variables → Actions → Variables** 里加 `D1_DATABASE_NAME`。

Fork 的更新方式：在你的仓库点 **Sync fork** 同步上游，同步后会自动部署新版。数据库结构迁移只往前走、不能自动回退，**同步前先在设置里导出一份备份**。新版部署后出问题，可在 Cloudflare 控制台 Workers 页面回滚到上一版本，或本地 `npx wrangler rollback`。

仓库自带 Dependabot，每周检查依赖和 Actions 更新并发 PR；不想收可以在仓库 Settings 里关掉，或删掉 `.github/dependabot.yml`。

## 本地开发

需要 Node.js ≥ 22（测试用了 Node 内置的 SQLite）。

```bash
npm install
npm run dev             # 本地运行，打开提示的地址（本地数据库表自动建好）
npm run check           # 语法检查 + 全部测试
```

本地开发时 `wrangler.toml` 里的 `database_id` 不用改，本地模式不校验。

## 常见问题

**忘了登录密码怎么办？**
到 Cloudflare 控制台 → Workers & Pages → D1 → subscription-manager（改过 `D1_DATABASE_NAME` 的找你改的名字）→ Console，执行：

```sql
DELETE FROM settings WHERE key = 'password_hash';
DELETE FROM sessions;
```

然后重新打开页面设置新密码。订阅数据不受影响。

**提醒没收到？**
先在设置里点「保存并发送测试提醒」。测试能收到但到期没提醒，检查订阅的「提前提醒」是否被留空（留空 = 不提醒），以及订阅状态是不是「已停订」。还查不到原因时，去 Cloudflare 控制台 → Workers & Pages → subscription-manager → Logs，定时检查和发送失败都会留日志。

**数据备份**
设置里点「导出备份」得到 JSON 文件。换账号部署后用「导入备份」恢复。
