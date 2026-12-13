# 订阅管家（Cloudflare 版）

[![CI](https://github.com/axcsz/subscription-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/axcsz/subscription-manager/actions/workflows/ci.yml)
[![Deploy](https://github.com/axcsz/subscription-manager/actions/workflows/deploy.yml/badge.svg)](https://github.com/axcsz/subscription-manager/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/github/license/axcsz/subscription-manager)](LICENSE)
[![Stars](https://img.shields.io/github/stars/axcsz/subscription-manager)](https://github.com/axcsz/subscription-manager/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/axcsz/subscription-manager)](https://github.com/axcsz/subscription-manager/commits/main)
[![Language](https://img.shields.io/github/languages/top/axcsz/subscription-manager)](https://github.com/axcsz/subscription-manager)

记自己 app / 软件会员订阅的小工具。录入订阅和到期时间，快到期时发消息提醒你续费，或者提醒你关掉自动续费。

跑在 Cloudflare 上（Workers + D1），个人用基本免费。每个人部署到自己的 Cloudflare 账号，数据只在自己账号里。

## 功能

- 添加、编辑、删除订阅：软件名、分类（可下拉选，也可自己填）、开始日、时长、价格、自动续费开关、支付方式、备注。到期日按开始日和时长算。价格可选币种（人民币/美元/欧元/英镑/日元/港币/台币），概览按币种分开算月费，不做汇率换算。
- 买断的软件也能记：添加时选「买断」，填购买日期和一次性价格就行。买断没有到期日，不发提醒，也不算进每月花费，列表里有单独的「买断」筛选。
- 首页按到期从近到远排，7 天内到期标黄、已过期标红，每条显示折合每月花费和本周期进度条。续费点一下，到期日就往后顺延一个周期。
- app 图标自己找：先按名字查苹果 App Store 的图标，查不到再取官网图标（内置 40 多个常见 app 的对照）。都取不到就显示彩色首字头像，也可以在编辑里手填官网域名。
- 每天北京时间 9 点检查一次，在到期前 7 / 3 / 1 / 0 天汇总发一条提醒，天数可以改，留空就是这条不提醒。同一档只发一次。某天没检查成或推送失败，第二天会补发。
- 提醒渠道：Server酱、PushPlus（推到微信）、企业微信群机器人、Telegram、通用 Webhook。
- 登录密码保护。数据可导出备份、导入恢复，重复导入同一份备份会跳过已有的条目。
- 手机上单列卡片，电脑宽屏两到三列排布。手机浏览器打开就能用，也可以加到桌面。

## 部署步骤（GitHub Actions 自动部署）

不用在自己电脑上装东西。代码推到 GitHub 后，Actions 会部署到你的 Cloudflare。

### 第 1 步：拿到 Cloudflare API Token 和 Account ID

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，右上角头像 → **My Profile** → **API Tokens** → **Create Token** → **Create Custom Token**。
2. 权限加这三条（都是 Account 级别）：
   - **Workers Scripts** → **Edit**
   - **D1** → **Edit**
   - **Account Settings** → **Read**
3. 想绑自己的域名（第 3 步填 `CUSTOM_DOMAIN`）的话，再加两条 Zone 级别权限：
   - **Workers Routes** → **Edit**
   - **DNS** → **Edit**

   Zone Resources 选 **Include → 你的域名**。不绑域名可以不加。
4. Account Resources 选 **Include → 你的账号**，然后 Continue → Create Token，复制生成的 Token（只显示一次）。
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

### 第 4 步：触发部署

往 `main` 分支推一次代码，或者去 **Actions → Deploy to Cloudflare → Run workflow** 手动运行。

工作流会用 CF API 创建 D1 数据库（已有同名就复用），再部署 Worker。数据库表在第一次打开页面时建好。跑完后在日志最后能看到访问地址，形如 `https://subscription-manager.<你的子域>.workers.dev`。

> 国内访问 workers.dev 偶尔不稳定，建议按第 3 步填 `CUSTOM_DOMAIN` 绑自己的域名。

### 第 5 步：第一次打开

> 升级说明：会话令牌改为哈希存储后，旧的登录状态会失效，升级后重新登录一次即可，数据不受影响。

部署完成后立刻打开地址设置登录密码。还没设密码时，第一个打开页面的人就能设置，所以不要先把地址发给别人。设好后点右上角「设置」配置提醒渠道，点「保存并发送测试提醒」确认手机能收到，最后开始添加你的订阅。

## 以后更新

改完代码推到 `main` 就会重新部署，数据在 D1 里不会丢。想改数据库名，在 GitHub 仓库 **Settings → Secrets and variables → Actions → Variables** 里加 `D1_DATABASE_NAME`。

## 本地开发

```bash
npm install
npm run dev             # 本地运行，打开提示的地址（本地数据库表自动建好）
npm test                # 跑逻辑测试
```

本地开发时 `wrangler.toml` 里的 `database_id` 不用改，本地模式不校验。

## 常见问题

**忘了登录密码怎么办？**
到 Cloudflare 控制台 → Workers & Pages → D1 → subscription-manager → Console，执行：

```sql
DELETE FROM settings WHERE key = 'password_hash';
DELETE FROM sessions;
```

然后重新打开页面设置新密码。订阅数据不受影响。

**提醒没收到？**
先在设置里点「保存并发送测试提醒」。测试能收到但到期没提醒，检查订阅的「提前提醒」是否被留空（留空 = 不提醒），以及订阅状态是不是「已停订」。

**数据备份**
设置里点「导出备份」得到 JSON 文件。换账号部署后用「导入备份」恢复。
