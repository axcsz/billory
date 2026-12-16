# Billory · 订阅助手

[![CI](https://github.com/axcsz/billory/actions/workflows/ci.yml/badge.svg)](https://github.com/axcsz/billory/actions/workflows/ci.yml)
[![Deploy](https://github.com/axcsz/billory/actions/workflows/deploy.yml/badge.svg)](https://github.com/axcsz/billory/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/github/license/axcsz/billory)](LICENSE)

Billory 用来记自己买的 app 和软件会员。把订阅、价格和到期日填进去，快到期时它会发消息提醒你。

它不是公共服务。每个人把代码部署到自己的 Cloudflare 账号，数据也只存在自己的账号里。个人使用时，用量通常在 Cloudflare 免费额度内。

[功能](#功能) · [部署](#部署) · [更新](#更新) · [本地开发](#本地开发) · [常见问题](#常见问题)

## 功能

### 记录订阅

- 订阅和买断分开记。买断只记购买日期和价格，没有到期提醒，也不算进每月支出。
- 每条记录可以填分类、支付方式和备注，也可以标明是否开了自动续费。这个标记只用来提醒，Billory 不会替你续费，也不会替你关掉平台的自动续费。
- 到期日可以直接改。订阅时长只是帮你快速填日期，月均价按开始日到到期日的实际跨度计算。按 31 天算一个月的会员，多出的几天不会把月均价摊薄。
- 点「续费」会把到期日顺延一个周期。1 月 31 日开始的月付订阅，续到 2 月末以后，下一次仍回到 3 月 31 日。删错了可以在提示里撤销。

### 看支出

首页显示每月支出、一年约多少、近 6 个月的支出趋势和分类支出。点首页的「订阅中」「7 天内到期」「已过期」，会跳到订阅页并按对应状态筛选。

支持人民币、美元、欧元、英镑、日元、港币和台币。不同币种分开计算，不做汇率换算。点某个币种，首页金额和两张图会一起切换。

订阅页可以按名字搜索，也可以筛选全部、30 天内到期、已过期、已停订和买断。列表默认按到期日排，快到期的在前面。

### 到期提醒

每条订阅默认在到期前 7 天、3 天、1 天和当天提醒。也可以改成提前 30 天或 14 天，或者关掉这条的提醒。

提醒时间按北京时间计算，默认早上 9 点，可以在设置里改。同一档只发一次。当天没发成，之后检查时会补发，不会因为错过一天就丢掉。

可用渠道：

- Server酱
- PushPlus
- 企业微信群机器人
- Telegram
- Bark（服务器留空时使用官方 `api.day.app`，也可以填自建服务器地址）
- 通用 Webhook

### 外观和数据

- 主题有翡翠绿、蜜橘橙、海盐蓝。列表可以选舒适或紧凑，色彩模式可以选浅色、深色或跟随系统。
- 软件图标会先查 App Store，查不到再取官网图标。都取不到时显示首字头像。图标不对，可以在编辑页填写官网域名。
- 新设置的登录密码至少 8 位。登录和修改密码都有尝试限速。
- 设置里可以导出和导入 JSON 备份。重复导入同一份备份时，已有条目会自动跳过。
- 手机和电脑都能用。手机浏览器打开后，也可以添加到桌面。

## 部署

部署需要 GitHub 和 Cloudflare 账号。不用在自己的电脑上安装软件，GitHub Actions 会把代码部署到你的 Cloudflare 账号。

### 1. 准备 Cloudflare API Token 和 Account ID

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，打开右上角头像菜单，进入 **My Profile → API Tokens**。
2. 点 **Create Token → Create Custom Token**。
3. 添加下面三条 Account 级别权限：
   - **Workers Scripts：Edit**
   - **D1：Edit**
   - **Account Settings：Read**
4. Account Resources 选择 **Include → 你的账号**。建议给 Token 设置过期时间，比如 1 年。
5. 创建后复制 Token。它只显示一次。
6. 回到控制台的 **Workers & Pages** 页面，复制右侧的 Account ID。

> 这个 Token 可以部署 Worker，也可以读写 D1。只把它放进 GitHub Secrets，不要提交到仓库，也不要发给别人。

如果要绑定自己的域名，还要给 Token 添加两条 Zone 级别权限：**Workers Routes：Edit** 和 **DNS：Edit**。Zone Resources 选择你的域名。不绑域名就不用加。

### 2. 把代码放到你的 GitHub 仓库

Fork 本仓库，或者新建仓库后把代码推上去。

Fork 后打开仓库的 **Actions** 页面，确认工作流已经启用。

### 3. 添加 GitHub Secrets

打开仓库的 **Settings → Secrets and variables → Actions**，点 **New repository secret**，添加：

| 名字 | 值 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 第 1 步复制的 Token |
| `CLOUDFLARE_ACCOUNT_ID` | 第 1 步复制的 Account ID |

#### 绑定自己的域名（可选）

域名要先托管在同一个 Cloudflare 账号里。然后在 **Variables** 页签添加：

| 名字 | 值 |
|---|---|
| `CUSTOM_DOMAIN` | 子域名，如 `sub.example.com` |

只填域名，不要带 `https://`。部署时会自动绑定域名并配置 HTTPS。不填这个变量，就使用 Cloudflare 提供的 `workers.dev` 地址。

国内访问 `workers.dev` 有时会不稳定。能绑自己的域名，建议绑。

#### 提醒密钥的加密钥匙

提醒渠道的 Token、Key 和 Webhook 地址会加密存进 D1。第一次部署时，GitHub Actions 会自动生成一把钥匙，写进 Worker Secret。整个过程不需要你保存或填写。

如果你想自己保管钥匙，可以在第一次部署前添加 GitHub Secret `NOTIFY_ENCRYPTION_KEY`，值用随机字符串，例如运行 `openssl rand -base64 32` 生成。

> 钥匙写进 Worker 后，不要删除 Worker 上的 `NOTIFY_ENCRYPTION_KEY`。删掉以后，已经加密的提醒配置读不出来，只能重新填写。

### 4. 开始部署

向 `main` 分支推送一次代码，或者打开 **Actions → Deploy to Cloudflare → Run workflow** 手动运行。

工作流会先跑测试，再创建或复用 D1 数据库，最后部署 Worker。数据库表会在第一次打开页面时建好。

部署完成后，日志末尾会显示访问地址。没绑域名时，地址通常是：

```text
https://subscription-manager.<你的子域>.workers.dev
```

### 5. 第一次打开

部署完成后马上打开地址，设置登录密码。

还没设置密码时，第一个打开页面的人可以设置密码。所以先设好密码，再把地址发给别人。

设好后进入「设置」，选择提醒渠道，填好对应信息并保存。先点「测试提醒」，确认手机能收到，再开始添加订阅。

## 更新

代码推到 `main` 后会自动重新部署，D1 里的数据不会丢。只改 README、LICENSE 等文档时，不会触发部署。

Fork 的仓库可以在 GitHub 点 **Sync fork** 同步上游。同步后会自动部署新版。

同步前先在设置里导出一份备份。数据库结构迁移只能向前，不能自动回退。新版有问题时，可以在 Cloudflare 控制台的 Workers 页面回滚到上一版本，也可以在本地运行：

```bash
npx wrangler rollback
```

想改数据库名，在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Variables** 里添加 `D1_DATABASE_NAME`。

仓库自带 Dependabot，每周检查依赖和 GitHub Actions 更新。不要这个提醒，可以在仓库设置里关掉，或者删除 `.github/dependabot.yml`。

## 本地开发

需要 Node.js 22 或更高版本。测试使用了 Node 内置的 SQLite。

```bash
npm install
npm run dev    # 本地运行，打开终端提示的地址
npm run check  # 语法检查和全部测试
```

本地运行时不用改 `wrangler.toml` 里的 `database_id`。本地模式不校验这个值，数据库表也会自动建好。

## 常见问题

### 忘了登录密码

打开 Cloudflare 控制台，进入 **Workers & Pages → D1 → subscription-manager**。如果你改过 `D1_DATABASE_NAME`，就打开你改的名字。

在 Console 里执行：

```sql
DELETE FROM settings WHERE key = 'password_hash';
DELETE FROM sessions;
```

然后重新打开 Billory，设置新密码。订阅数据不受影响。

### 没收到提醒

先到设置里点「测试提醒」。

测试能收到，但到期时没提醒，检查这几处：

- 这条订阅的「到期前提醒」是不是关掉了。
- 这条订阅是不是已经停订。
- 设置里的通知渠道和通知时间对不对。

还是找不到原因，就打开 Cloudflare 控制台的 **Workers & Pages → subscription-manager → Logs**。定时检查和发送失败都会留下日志。

### 备份里有什么

导出的 JSON 包含全部订阅，不包含登录密码和提醒渠道密钥。

换 Cloudflare 账号或重新部署时，用「导入备份」恢复。备份文件里有你的订阅记录，不要随便发给别人。

## 安全和许可

密码存储、提醒密钥加密和图标请求等细节写在 [SECURITY.md](SECURITY.md)。

本项目使用 [MIT License](LICENSE)。
