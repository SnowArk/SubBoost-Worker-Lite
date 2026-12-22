<!-- markdownlint-disable MD033 MD041 -->
<p align="center">
  <img src="./docs/assets/logo.svg" width="88" alt="SubBoost 图标">
</p>

<h1 align="center">SubBoost Worker Lite</h1>

<p align="center">
  将多个上游订阅与手动节点聚合成一条 Clash / Mihomo 链接。<br>
  仅运行在 Cloudflare Workers 与 Workers KV 上，无需服务器、数据库或容器。
</p>

<p align="center">
  <a href="./README.en.md">English</a> · <a href="./README.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Cloudflare%20Workers%20%2B%20KV-4B5563?style=flat-square" alt="平台：Cloudflare Workers + KV">
  <img src="https://img.shields.io/badge/version-1.32.0-F59E0B?style=flat-square" alt="Version 1.32.0">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-22C55E?style=flat-square" alt="License: AGPL-3.0-only"></a>
  <img src="https://img.shields.io/badge/Node-%3E%3D22.23.4-3776AB?style=flat-square" alt="Node 版本要求">
</p>

<p align="center">
  <a href="#核心特性">核心特性</a> ·
  <a href="#架构与数据流">架构与数据流</a> ·
  <a href="#部署到-cloudflare">部署指南</a> ·
  <a href="#订阅交付方式">订阅交付</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="#延伸文档">延伸文档</a>
</p>
<!-- markdownlint-enable MD033 MD041 -->

**SubBoost Worker Lite** 是 [SubBoost](https://github.com/SubBoost/subboost) 的精简无服务器部署形态。所有逻辑打包在单个 Cloudflare Worker 中，状态与缓存存放在 Workers KV；管理端 SPA 内置在同域下，适合个人或小团队长期自托管，只需要维护一条对外订阅地址。

## 核心特性

### 聚合、清洗与节点编排

- **多源合并与去重**：统一聚合多个远程订阅与手动节点，由 `@subboost/core` 自动解析常见协议（SS / SSR / VMess / VLESS / Trojan / Hysteria / Hysteria2 / TUIC / WireGuard / Snell / AnyTLS 等）并跨源去重。
- **订阅源绑定模式**：每条订阅可绑定全部启用源或指定子集；删除上游源后绑定范围自动收敛，不会意外放宽为全量节点。
- **节点命名模板与地区识别**：支持源级命名模板变量 `{name}`、`{protocol}`、`{ip}`、`{domain}`、`{server}`、`{port}`、`{sourceName}`、`{flag}`、`{region}`、`{regionCode}`、`{index}`（写 `{index:2}` 左补零成 `01`）；其中 `{flag}`、中文 `{region}` 与 `{regionCode}` 由 Worker 内置离线 IPv4 地区库查询补齐，并支持单节点覆写改名。服务器监控源另有 `{monitorName}`、`{monitorUsed}`、`{monitorTotal}`、`{monitorLeft}`、`{monitorPercent}`，改名时名字结尾的「｜ 已用/总量」始终保留。
- **可视化生成配置**：内置 SPA 提供 **概览 / 上游源 / 订阅链接 / 刷新状态 / 生成配置** 五个视图。生成配置支持分流规则与自定义域名、拖拽式节点排序画布（支持交换落点与位置锁定）、链式代理编排，以及实时联动校验的高级 JSON 编辑；保存前会校验字段类型，把明显写错的配置直接挡在写入之前。
- **按订阅单独设置生成配置**：所有订阅共用一份「默认配置」，每条订阅也可以打开自定义配置，从一份默认配置的副本开始单独修改；关闭后回到默认配置。
- **刷新状态可见性**：刷新状态页除「最近刷新」外还给出「上次成功」时间，最近一次刷新失败或超过 24 小时没有成功刷新时会显示告警并带上失败原因，定时任务连续失败不再看起来像正常运行。

### 安全与零运维运行

- **KV 静态加密**：订阅 token、上游凭据，以及解析出的节点快照与生成的配置缓存都以 AES-256-GCM 加密存储，密钥由 `ENCRYPTION_KEY` 经 HKDF-SHA256 派生；密文带 key id，支持新旧密钥并存轮换。
- **出站抓取防护**：抓取上游前校验协议、端口与地址，拦截私网与保留网段，重定向逐跳复核（默认上限 3 跳、整链共享超时与字节预算、单次最大 10 MB）。
- **边缘防护与限流**：管理 API 使用 `ADMIN_TOKEN` Bearer 鉴权，鉴权失败按 IP 锁定为每分钟 5 次（第 6 次起返回 `429` + `Retry-After`，正确 token 不受影响）：锁定计数以 KV 为准，独立 `RATE_LIMITER_AUTH` binding 只做提前拒绝；binding 抛错时记一条 `rate-limit-degraded` 日志并继续用 KV 计数，不会静默放行。业务请求另有每分钟 60 次/IP 的配额，优先用 Workers 原生 Rate Limiting binding，其次是 isolate 内部计数。`/sub/*` 与 `/s/*` 另有按 IP 与按凭据两层限流，未命中结果走 60 秒负缓存。Workers Observability 关闭了 invocation logs：爆破尝试的 401/429 不会刷满日志面板，Worker 自身仍按「5xx / 慢请求」输出结构化日志，需要逐请求排查时在 `wrangler.jsonc` 临时改回 `invocation_logs: true`，攻击量与状态码分布看 Workers Analytics；想在边缘直接拦爆破，可在 Cloudflare 控制台对 `/api/*` 加一条 WAF 速率规则（该配置不随仓库走）。全站输出 HSTS、CSP 与 `X-Content-Type-Options: nosniff` 等安全响应头；管理端页面的 CSP 与 `X-Frame-Options` 由构建产物里的 `_headers` 下发（已在真实部署上验证生效，因此文档路径不会交给 Worker 处理）。
- **定时预热缓存**：内置 Cron `0 */12 * * *` 每 12 小时自动刷新上游并写入 KV，客户端请求多数直接命中缓存并支持 `ETag` / `304`。
- **界面与更新感知**：管理端支持深色 / 浅色主题与拓扑流动背景切换，页头自动比对仓库主干版本并在有新版本时提示；刷新按钮右侧的「更新日志」图标点开是更新日志弹窗，按版本列出各次发布里用户可见的改动，并可跳转对应的 GitHub 发布页。

## 架构与数据流

```text
        ┌──────────────────┐                      ┌──────────────────────┐
        │  Clash / Mihomo  │                      │      Admin SPA       │
        │      Client      │                      │     worker/dist      │
        └────────┬─────────┘                      └──────────┬───────────┘
                 │ GET /sub/<token>                          │ /api/* + Bearer token
                 │ GET /s/<code>                             │ 60 req / 60s per IP
                 │ ?format= | ?target=                       │
                 ▼                                           ▼
┌────────────────────────────────────────────────────────────────────────┐
│                    Cloudflare Worker · worker/src                      │
│  ADMIN_TOKEN Auth · Rate Limit · SSRF Safe Fetch · YAML / age Output   │
│  API: Cache-Control no-store · Sub: private, no-cache + ETag / 304     │
└────────────────┬───────────────────────────────────────────┬───────────┘
                 │ read / write                              │ fetch upstream
                 ▼                                           ▼
┌─────────────────────────────────┐          ┌───────────────────────────┐
│     Workers KV · SUBBOOST_KV    │          │  Upstream Subscriptions   │
│     AES-256-GCM at rest         │          │  SSRF checks · <= 3 hops  │
└────────────────▲────────────────┘          └───────────────────────────┘
                 │ write (pre-warm cache)
┌────────────────┴────────────────┐
│       Cron: 0 */12 * * *        │
└─────────────────────────────────┘
```

客户端不会直接访问上游机场或订阅源：由 Worker 定时或按需抓取、清洗并生成配置后写入 KV，`/sub/<token>` 与 `/s/<code>` 直接从缓存交付。

## 部署到 Cloudflare

以下三种方式最终都会落到同一个由 `SUBBOOST_KV` 支撑的 Worker 上，任选一种即可。

### 方式一：Fork + Workers Builds（推荐）

适合长期使用、希望方便跟随上游更新的场景：在你的 Fork 仓库点一次 **Sync fork** 即可触发 Cloudflare 自动重建并重新部署，已有 KV 数据与 Secret 均会保留。

1. 将本仓库 Fork 到你的 GitHub 账号。
2. 在 Cloudflare Dashboard 进入 **Workers & Pages → Create → Import a repository**，选择你的 Fork，Production branch 填 `main`。
3. 保持 **Root directory** 为 `/`，**Build command** 留空（安装依赖时的 `prepare` 会自动构建管理端），**Deploy command** 填写：
   ```bash
   npm run deploy
   ```
4. 部署完成后，按下方 [环境变量与密钥配置](#环境变量与密钥配置) 添加 `ADMIN_TOKEN` 与 `ENCRYPTION_KEY` 两个 Secret。

### 方式二：一键部署按钮

<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/G1oow/SubBoost-Worker-Lite"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" height="32"></a>

1. 点击按钮并授权 GitHub，Cloudflare 会将仓库复制一份到你的账号下新建仓库，并按 `wrangler.jsonc` 自动创建 Worker 与 `SUBBOOST_KV`。
2. 部署完成后，按下方 [环境变量与密钥配置](#环境变量与密钥配置) 添加 `ADMIN_TOKEN` 与 `ENCRYPTION_KEY` 两个 Secret。

> [!NOTE]
> 一键部署创建的是独立副本仓库，**不会**自动跟随上游仓库更新，也没有 GitHub 的 **Sync fork** 按钮；如需持续升级新版本，优先使用方式一。

### 方式三：本机命令行部署

需要本机已安装 Node.js（见 `.nvmrc`）并登录 Cloudflare：

```bash
npx wrangler login

# Linux / macOS
ADMIN_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")" \
ENCRYPTION_KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")" \
npm run worker:deploy
```

```powershell
# Windows PowerShell
$env:ADMIN_TOKEN = node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
$env:ENCRYPTION_KEY = node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
npm run worker:deploy
```

> [!IMPORTANT]
> 请始终通过 `npm run deploy` 或 `npm run worker:deploy` 部署，**不要直接运行 `npx wrangler deploy`**。
> 仓库中的 `wrangler.jsonc` 刻意只保留占位符 `REPLACE_WITH_KV_NAMESPACE_ID`；部署脚本会自动按标题复用或新建 `SUBBOOST_KV`，将真实 ID 注入临时配置并在部署后立即清理，防止资源标识进入版本库。

> [!TIP]
> Cloudflare Workers Free 计划单请求 CPU 约 10 ms，节点数较多时现场生成配置可能触达上限；建议日常依赖 Cron 预生成缓存，或使用 Workers Paid 计划。

## 环境变量与密钥配置

在 Cloudflare Dashboard 的 **Worker → Settings → Variables and Secrets** 中添加以下配置：

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `ADMIN_TOKEN` | Secret | 是 | 管理端登录与 `/api/*` 访问凭证，至少 32 位随机字符串 |
| `ENCRYPTION_KEY` | Secret | 是 | KV 敏感字段（源凭据、订阅 token、节点快照与生成的配置缓存）的静态加密主密钥，至少 32 位随机字符串；支持多值以平滑轮换，第一把用于加密 |
| `AGE_RECIPIENT` | Variable | 否 | age 收件公钥（全小写 `age1…` 或 `age1pq1…`，不可混用），逗号或空白分隔最多 8 把；留空则不启用加密输出 |
| `AGE_ONLY` | Variable | 否 | 设为 `1` 或 `true` 时禁用全部非 AGE 订阅入口（`/sub/*` 与 `/s/*` 返回 `403`），仅保留 `/age/<ageToken>` |
| `APP_NAME` | Variable | 否 | 自定义管理端展示名称，默认 `SubBoost Lite` |
| `DEFAULT_USER_AGENT` | Variable | 否 | 覆盖抓取上游订阅时的默认 `User-Agent` |
| `CF_ACCESS_CLIENT_ID` | Secret | 否 | 人机认证处理服务（FlareSolverr 或 Byparr）端点受 Cloudflare Access 保护时的 Service Token Client ID，与 `CF_ACCESS_CLIENT_SECRET` 成对配置后随每个认证处理服务请求发送认证头 |
| `CF_ACCESS_CLIENT_SECRET` | Secret | 否 | 人机认证处理服务端点受 Cloudflare Access 保护时的 Service Token Client Secret |
| `FLOWERCLOUD_FETCHER_TOKEN` | Secret | 否 | 自建 flowercloud-fetcher 服务的共享 token。远程源的「Cloudflare 人机认证处理」选择 flowercloud-fetcher 时必须配置，SubBoost 用它调用该服务完成花云登录与激活 |

生成 32 字节随机密钥的通用命令：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

> [!WARNING]
> - 缺少 `ADMIN_TOKEN` 或 `ENCRYPTION_KEY` 时，管理接口会按 fail-closed 策略返回 `503`；两者必须是 **Worker Runtime Secret**，不要只填在 Workers Builds 的 Build Variables 里。
> - 两个密钥都支持**多值**（逗号或空白分隔）：`ADMIN_TOKEN` 任一匹配即通过，可在不停机的情况下轮换；`ENCRYPTION_KEY` **第一把用于加密、全部用于解密**，密文里带 key id，把新密钥写在最前即可平滑轮换（旧密文仍可读，新写入自动用新密钥）。
> - 只保留一把 `ENCRYPTION_KEY` 就直接替换它，会让 KV 中的存量密文无法解密，需要重新录入源与订阅。

## 订阅交付方式

同一条订阅支持五种访问形态，完整链接 `/sub/<token>` 与 16 字符短链 `/s/<code>`（兼容早期 8 字符短码）行为完全一致：

| 请求路径 | 返回内容 | 适用场景 |
| --- | --- | --- |
| `GET /sub/<token>` | Clash / Mihomo YAML（带 `ETag`，支持 `304`） | 客户端常规自动更新 |
| `GET /age/<ageToken>` | age v1 二进制密文（`application/octet-stream`） | 独立凭据的离线加密分发（永不出明文） |
| `GET /age/<ageToken>?format=armor` | age v1 ASCII armor 文本 | 邮件 / 剪贴板传输密文 |
| `GET /sub/<token>?target=<app>` | 浏览器返回导入落地页；客户端 / `curl` 返回 `302` 深链 | 跨设备快速拉起客户端 |
| `GET /s/<code>` | 与 `/sub/<token>` 输出一致，可随时取消或轮换，且不影响原链接 | 扫码或分享短链接 |

### 客户端深链导入

`<app>` 支持 `clash`、`mihomo`、`stash`、`shadowrocket`、`singbox`、`v2rayng`、`hiddify`：

```text
https://<your-worker>/sub/<token>?target=clash
```

在浏览器中打开带 `target` 的链接时，服务端只校验订阅是否存在（不生成 YAML）并返回一个无脚本的极简导入页，点击主按钮即可在用户手势下唤起对应客户端；非浏览器请求仍返回 `302` 跳转到同一深链。深链内的目标 URL 会自动剥离 `target` 参数，未知 `target` 值会被忽略并回退输出普通 YAML。

> [!NOTE]
> 微信、QQ 等应用内浏览器通常会拦截自定义 URL Scheme；无法拉起时，直接在导入页复制明文订阅链接即可。

### age 端到端加密交付

配置 `AGE_RECIPIENT` 公钥后，Worker 会用收件公钥将 YAML 加密为标准 age v1 密文，私钥始终保存在用户本机：

```bash
curl -o sub.yaml.age 'https://<your-worker>/age/<ageToken>'
age -d -i key.txt -o config.yaml sub.yaml.age
```

多公钥配置、纯密文模式（`AGE_ONLY=1`）与 Windows 命令示例见 [docs/age-encryption.md](./docs/age-encryption.md)。

## 本地开发

本地运行无需 Cloudflare 账号。环境要求：Node.js `24.22.1`（见 `.nvmrc`；`engines` 支持 `>=22.23.4 <23 || >=24.22.1`）与 npm。

```bash
# 1. 安装依赖
npm ci

# 2. 创建本地密钥文件（Windows PowerShell 使用 Copy-Item .dev.vars.example .dev.vars）
cp .dev.vars.example .dev.vars

# 3. 构建管理端产物到 worker/dist
npm run worker:build

# 4. 启动本地 Worker（默认监听 http://127.0.0.1:8787）
npm run worker:dev
```

打开 `http://127.0.0.1:8787`，使用 `.dev.vars` 中配置的 `ADMIN_TOKEN` 登录即可添加上游源、编辑配置并创建订阅。

### 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run worker:dev` | 本地运行 Worker 与管理端（端口 `8787`） |
| `npm run worker:dev:ui` | 单独启动管理端 Vite 开发服务（带 `/api`、`/sub` 代理） |
| `npm run worker:build` | 构建管理端 SPA 到 `worker/dist` |
| `npm run worker:deploy` | 构建管理端、复用/新建 KV、上传 Secret 并部署 |
| `npm run worker:deploy:dry-run` | 仅校验部署配置与绑定，不执行上传 |
| `npm run worker:typecheck` | Worker 后端与管理端 TypeScript 类型检查 |
| `npm run test:unit` | 运行全量单元与回归测试 |
| `npm run test:core` | 仅运行 `@subboost/core` 核心逻辑测试 |
| `npm run lint` | ESLint、UI 一致性、仓库卫生与版本号一致性检查 |

### 纯静态演示站（Vercel 预览）

仓库根目录自带 `vercel.json`，可直接部署一套无密钥、无 Worker 依赖的界面展示站：构建脚本 `node scripts/build-vercel-demo.cjs` 会在编译期开启演示模式并校验产物，将 `/api/*` 路由交由浏览器内存中的演示后端处理（禁用远程抓取，刷新即重置），无需在 Vercel 控制台配置环境变量。

本地预览演示构建：

```powershell
$env:VITE_SUBBOOST_DEMO='1'
npx vite --config worker/ui/vite.config.ts --configLoader runner --port 5273
```

## 仓库结构

```text
.
├── worker/                # Cloudflare Worker 后端（src/）与管理端 React SPA（ui/ -> dist/）
├── packages/
│   ├── core/              # 订阅解析、节点清洗、命名模板、离线 IP 地区库与 Clash YAML 生成
│   ├── server-core/       # 响应头、客户端导入落地页、age 加密与版本比对等共享逻辑
│   └── ui/                # 共享 React 组件、主题变量与动效样式
├── scripts/               # 部署配置注入、Vercel 演示构建、仓库卫生与版本同步脚本
├── test/                  # 跨模块回归测试与工具链守护测试
└── docs/                  # 架构方案、加密文档、前端规范与贡献指南
```

## 延伸文档

| 文档 | 内容说明 |
| --- | --- |
| [worker/README.md](./worker/README.md) | 手动部署流程、部署后验证、Workers Builds 排障与常见问题 |
| [docs/age-encryption.md](./docs/age-encryption.md) | age 密钥对生成、多公钥配置、本地解密与互操作说明 |
| [docs/custom-rules-api.md](./docs/custom-rules-api.md) | 自定义规则与分流组对外 HTTP API 对接文档（供浏览器扩展等使用） |
| [docs/implementation/cf-worker-lite-plan.md](./docs/implementation/cf-worker-lite-plan.md) | Workers-only 精简形态的架构设计与取舍 |
| [docs/implementation/cf-worker-lite-build.md](./docs/implementation/cf-worker-lite-build.md) | 移植记录、冲突处理与验收说明 |
| [docs/frontend-guidelines.md](./docs/frontend-guidelines.md) | 管理端分层、主题令牌、组件规范与动效约束 |
| [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | Issue / PR 规范与本地质量门检查 |
| [docs/upstream-sync.md](./docs/upstream-sync.md) | 上游仓库同步基线（已同步至的提交号）与适配记录 |
| [docs/THIRD_PARTY_NOTICES.md](./docs/THIRD_PARTY_NOTICES.md) | 第三方依赖与生态归属声明 |

## 社区与致谢

- 使用问题、缺陷反馈与功能建议欢迎提交 [GitHub Issue](https://github.com/G1oow/SubBoost-Worker-Lite/issues)。
- 核心订阅解析、清洗与配置生成逻辑基于上游项目 [SubBoost](https://github.com/SubBoost/subboost)。
- 感谢 [linux.do](https://linux.do) 社区在讨论与反馈中提出的大量实用建议。

[![Star History Chart](https://api.star-history.com/svg?repos=G1oow%2FSubBoost-Worker-Lite&type=Date)](https://star-history.com/#G1oow/SubBoost-Worker-Lite&Date)

> [!CAUTION]
> 本项目仅提供订阅配置聚合与管理能力，不提供任何代理服务，亦不对第三方订阅内容的可用性与合法性作任何保证。
