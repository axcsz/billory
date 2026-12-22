# Billory · 订阅助手

Billory 用来记录个人 app 和软件会员，统计支出，并在到期前发送提醒。每位用户部署到自己的 Cloudflare 账号，数据保存在自己的 D1 数据库中。

## 功能

- 记录订阅和买断，填写价格、到期日、分类、支付方式、备注和自动续费状态。自动续费只是标记，Billory 不会替你续费或关闭平台续费。
- 点「续费」按原周期顺延到期日，月末日期不会逐月漂移。删除后可在提示中撤销。
- 月均价按开始日到到期日的实际跨度计算；时长选择只用于快速填写到期日。
- 首页按币种显示每月支出、一年约多少、自动/手动续费占比、未来 12 个月扣费节奏、近 6 个月趋势、分类支出和近期到期，不做汇率换算。支持人民币、美元、欧元、英镑、日元、港币和台币；多币种时用下拉切换，点分类支出可跳到订阅页按该分类筛选。
- 订阅页可搜索，并按全部、30 天内、已过期、已停订、买断筛选。电脑端用左侧栏导航、右侧抽屉编辑，手机端用底部导航。
- 每条订阅可设置提前 30、14、7、3、1 天或当天提醒，也可以关闭。提醒时间按北京时间计算，默认 09:00，可在设置中修改。同一档只发一次；错过档位时，下一次检查会补发。已过期提醒需要选中「当天」档。
- 提醒渠道支持 Server酱、PushPlus、企业微信群机器人、Telegram、Bark 和通用 Webhook。
- 图标优先取 App Store，查不到再按官网域名取 favicon；都取不到时显示首字头像。
- 设置中可导出、导入 JSON 备份。备份包含未删除的订阅，不含登录密码和提醒密钥；重复条目会跳过，单次最多导入 1000 条。
- 提供翡翠绿、蜜橘橙、海盐蓝主题，以及舒适/紧凑布局和浅色/深色/跟随系统模式。

## 部署

需要 GitHub 和 Cloudflare 账号。GitHub Actions 会把代码部署到你的 Cloudflare 账号，本地不用安装软件。

### 1. 准备 Cloudflare API Token 和 Account ID

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，打开右上角头像菜单，进入 **My Profile → API Tokens**。
2. 点 **Create Token → Create Custom Token**。
3. 添加三条 Account 级别权限：**Workers Scripts：Edit**、**D1：Edit**、**Account Settings：Read**。
4. Account Resources 选择 **Include → 你的账号**，并给 Token 设置过期时间。记下到期日提前续期：在控制台重新生成 Token 后更新 GitHub Secret 里的 `CLOUDFLARE_API_TOKEN`。Token 过期只会让部署失败，线上站点照常运行，别等急需部署时才发现。
5. 创建后复制 Token。它只显示一次。
6. 回到 **Workers & Pages** 页面，复制右侧的 Account ID。

> 这个 Token 可以部署 Worker，也可以读写 D1。只把它放进 GitHub Secrets，不要提交到仓库，也不要发给别人。

绑定自己的域名时，还要给 Token 添加 Zone 级别权限 **Workers Routes：Edit** 和 **DNS：Edit**，Zone Resources 选择你的域名。

### 2. 把代码放到你的 GitHub 仓库

Fork 本仓库，并在 Fork 的 Actions 页面启用工作流；也可以把代码推到自己的新仓库。

### 3. 添加 GitHub Secrets

打开仓库的 **Settings → Secrets and variables → Actions**，点 **New repository secret**，添加：

| 名字 | 值 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 第 1 步复制的 Token |
| `CLOUDFLARE_ACCOUNT_ID` | 第 1 步复制的 Account ID |

可选配置：

- `CUSTOM_DOMAIN`：要绑定的子域名或裸域名，如 `sub.example.com`，不要带 `https://`。可放在 Variables 或 Secrets 中。不填则使用 `workers.dev` 地址；填了之后部署会关闭 `workers.dev` 入口，只能通过自定义域名访问。域名要先托管在同一个 Cloudflare 账号里。
- `D1_DATABASE_NAME`：自定义 D1 数据库名，放在 Variables 里。只能在第一次部署前设置；已有数据后改名会切换到另一个数据库。
- `NOTIFY_ENCRYPTION_KEY`：自备提醒配置加密钥匙，放在 Secrets 里，值用随机字符串，如 `openssl rand -base64 32` 生成。不填时，工作流会在第一次部署时自动生成并写入 Worker Secret。

> 不要删除或更换 Worker 上的 `NOTIFY_ENCRYPTION_KEY`，否则已加密的提醒配置无法读取。确需恢复时应写回原钥匙，或重新填写提醒设置。

### 4. 开始部署

向 `main` 分支推送代码，或打开 **Actions → Deploy to Cloudflare → Run workflow** 手动运行（手动部署也只允许 `main` 分支）。

工作流会运行测试、创建或复用 D1、部署 Worker，并写入通知加密钥匙。部署日志末尾会显示访问地址。没绑域名时，地址通常是：

```text
https://subscription-manager.<你的子域>.workers.dev
```

### 5. 第一次打开

部署完成后马上打开地址，设置登录密码。还没设置密码时，第一个打开页面的人可以设置密码，所以先设好密码，再把地址发给别人。

设好后进入「设置」，选择提醒渠道，填好信息并保存。先点「测试提醒」，确认手机能收到，再开始添加订阅。

## 更新

只改 Markdown、`LICENSE`、Dependabot 配置、测试或 CI 工作流时不部署。Fork 的仓库可以在 GitHub 点 **Sync fork** 同步上游，包含代码改动时会自动部署新版。

更新前先在设置里导出一份备份。数据库结构迁移只能向前，不能自动回退。

部署后工作流会冒烟检查首页、版本标记和状态接口；写加密钥匙或冒烟失败时，会自动回滚到部署前的上一版（首次部署没有上一版则不回滚）。也可以在 Cloudflare 控制台的 Workers 页面手动回滚，或在本地运行 `npx wrangler rollback`（本地需要先装好依赖并登录 Cloudflare）。

回滚只回 Worker 代码版本，不回滚这些：D1 里的数据和已执行的数据库结构迁移、Worker Secret（包括 `NOTIFY_ENCRYPTION_KEY`）、自定义域名绑定。也就是说新版若改了表结构，回滚后旧代码要能读新结构；拿不准时先导出备份再更新。

取消自定义域名：删掉 `CUSTOM_DOMAIN` 配置再部署，只会重新打开 `workers.dev` 入口，不会自动解绑域名。还要到 Cloudflare 控制台的 Workers 设置里删掉这个 Worker 的自定义域名（Custom Domains），域名才真正解绑。

## 本地开发

需要 Node.js 22.19 或更高版本。

```bash
npm ci
npm run dev    # 本地运行，打开终端提示的地址
npm run check  # 语法检查和全部测试
```

本地运行时不用改 `wrangler.toml` 里的 `database_id`，数据库表会自动建好。

## 常见问题

### 忘了登录密码

打开 Cloudflare 控制台，进入 **Workers & Pages → D1 → subscription-manager**。如果你在第一次部署前改过 `D1_DATABASE_NAME`，就打开你改的名字。

在 Console 里执行：

```sql
DELETE FROM settings WHERE key = 'password_hash';
DELETE FROM sessions;
```

然后重新打开 Billory，设置新密码。订阅数据不受影响。

### 没收到提醒

先到设置里点「测试提醒」。测试能收到，但到期时没提醒，检查：

- 这条订阅的「到期前提醒」是不是关掉了。
- 这条订阅是不是已经停订。
- 设置里的通知渠道和通知时间对不对。

仍找不到原因时，查看 Cloudflare 的 Workers Logs；发送失败和定时任务异常会记录在那里。

### 备份里有什么

换 Cloudflare 账号或重新部署时，用「导入备份」恢复。备份文件里有你的订阅记录，不要随便发给别人。

安全说明见 [SECURITY.md](SECURITY.md)，许可为 [MIT](LICENSE)。
