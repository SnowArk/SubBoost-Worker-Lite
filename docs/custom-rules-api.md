# 自定义规则与分流组对外接口文档

- **文档版本**：`v2.0.0`
- **适用服务端版本**：`SubBoost Worker Lite >= 1.28.0`（自 `1.28.0` 起已移除全局默认配置，所有 `/api/config/*` 接口必须通过 `subscriptionId` 指定目标订阅）
- **最后更新**：`2026-12-18`

本文档面向浏览器扩展、桌面脚本及其他第三方集成方，说明如何通过 HTTP API 查询分流组、增删改查自定义完整规则、清理重复规则以及查询网址命中的显式规则。

---

## 一、通用约定

### 1. 基础地址与鉴权

- **基础地址**：`https://<your-worker-host>`（本地开发示例为 `http://127.0.0.1:8799`）
- **认证方式**：除 `OPTIONS` 预检请求外，所有接口均需在请求头携带管理端令牌：

```http
Authorization: Bearer <ADMIN_TOKEN>
```

### 2. 请求格式与字符集

- 请求体与响应体均使用 `application/json; charset=utf-8`。
- 包含中文分流组名称或 Emoji（例如 `🚀 节点选择`）时，调用方必须按 UTF-8 发送请求体。例如在 Windows PowerShell 5.1 中使用 `Invoke-WebRequest` 时，应先转为 UTF-8 字节数组再发送。

### 3. 请求体大小限制与频率限制

- **请求体大小上限**：
  - `POST /api/config/custom-rules`：最大 `1 MiB`
  - `DELETE /api/config/custom-rules`、`POST /api/config/custom-rules/match`、`POST /api/config/custom-rules/dedupe`：最大 `64 KiB`
- **请求频率限制**：
  - 同一客户端 IP 每 `60` 秒最多发起 `60` 次 `/api/*` 请求。
  - 携带错误 `Authorization` 凭据的请求每 `60` 秒最多失败 `5` 次，超限后将被临时限制访问并返回 HTTP `429`。

### 4. 跨域（CORS）支持

所有 `/api/*` 接口均已开放跨源访问，浏览器扩展无需额外放开复杂预检即可调用：

- `OPTIONS /api/*` 无需鉴权，直接返回 `204 No Content`
- 响应固定包含以下跨域头（包括 `4xx` / `5xx` 错误响应）：

| 响应头 | 值 |
| --- | --- |
| `Access-Control-Allow-Origin` | `*` |
| `Access-Control-Allow-Methods` | `GET, POST, PUT, PATCH, DELETE, OPTIONS` |
| `Access-Control-Allow-Headers` | `Authorization, Content-Type` |
| `Access-Control-Max-Age` | `86400` |

### 5. 通用错误响应

所有失败请求（除 `OPTIONS` 外）统一返回如下 JSON 结构：

```json
{
  "error": "第 1 行：未知目标：UnknownGroup",
  "code": "VALIDATION_ERROR"
}
```

常见 HTTP 状态码与错误码说明：

| HTTP 状态码 | `code` | 含义 |
| --- | --- | --- |
| `400` | `BAD_REQUEST` | 请求体不是合法 JSON 或 JSON 对象 |
| `400` | `VALIDATION_ERROR` | 参数缺失、规则语法不合法或指定目标分组不存在/未启用 |
| `401` | `UNAUTHORIZED` | 缺少或错误的 Bearer 令牌 |
| `404` | `NOT_FOUND` | 指定的规则 `id` 或规则条件未匹配到任何条目；或 `subscriptionId` 指向的订阅不存在 |
| `413` | `PAYLOAD_TOO_LARGE` | 请求体超出大小上限 |
| `429` | `RATE_LIMITED` | 超出请求频率或鉴权失败次数限制（响应头含 `Retry-After`） |
| `503` | `CONFIGURATION_ERROR` | 服务端未配置管理端访问令牌 |

### 6. 操作对象：必须指定目标订阅

每条订阅维护各自独立的生成配置，系统不再存在全局默认配置。调用本文档中的任意接口，都必须通过查询参数 `subscriptionId` 指定要操作的订阅：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `subscriptionId` | string | **是** | 订阅 ID，取自 `GET /api/state` 返回的 `subscriptions[].id`。缺失或为空时返回 `400 VALIDATION_ERROR` |

- **读取**（`GET /api/config/proxy-groups`、`GET /api/config/custom-rules`、`match`）：读取该订阅独立的生成配置。
- **写入**（`POST`、`DELETE`、`POST /api/config/custom-rules/dedupe`）：直接修改并保存该订阅独立的生成配置，同时清空该订阅缓存，不影响其他订阅。
- `subscriptionId` 缺失或为空时返回 `400 VALIDATION_ERROR`，错误体为 `{"error":"请提供 subscriptionId 查询参数","code":"VALIDATION_ERROR"}`。
- `subscriptionId` 指向的订阅不存在时返回 `404 NOT_FOUND`，错误体为 `{"error":"订阅不存在","code":"NOT_FOUND"}`。

---

## 二、接口列表

| 接口路径 | 方法 | 用途 |
| --- | --- | --- |
| `/api/config/proxy-groups?subscriptionId=<id>` | `GET` | 获取目标订阅当前所有分流组、内置策略与可选规则目标 |
| `/api/config/custom-rules?subscriptionId=<id>` | `GET` | 查询目标订阅全部自定义规则、文本行与当前可选目标 |
| `/api/config/custom-rules?subscriptionId=<id>` | `POST` | 新增或按条件覆盖更新目标订阅的自定义规则，默认置顶生效 |
| `/api/config/custom-rules/dedupe?subscriptionId=<id>` | `POST` | 一键清理目标订阅中重复或被前方覆盖的冲突规则 |
| `/api/config/custom-rules?subscriptionId=<id>` | `DELETE` | 按 `id` 列表、类型与值或规则行文本批量删除目标订阅规则 |
| `/api/config/custom-rules/:id?subscriptionId=<id>` | `DELETE` | 按规则 `id` 删除目标订阅中的单条自定义规则 |
| `/api/config/custom-rules/match?subscriptionId=<id>` | `GET` / `POST` | 按网址或主机名检查目标订阅命中的显式规则与未判定规则集 |

以上接口均要求提供 `subscriptionId` 查询参数，详见「一、通用约定 → 6. 操作对象」与「三、接口详情 → 7. 指定某条订阅写入规则」。

---

## 三、接口详情

### 1. 获取所有分流组

`GET /api/config/proxy-groups`

用于客户端定期拉取分流组目录并渲染目标分组下拉框。响应体轻量，不包含规则明细。

#### 查询参数

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `includeDisabled` | string | 否 | `0` | 传 `1` 或 `true` 时，`groups` 会同时返回未启用的分流组（`enabled: false`）；`targets` 仍仅保留当前启用可用的目标 |

#### 响应字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `groups` | array | 分流组列表（内置分组、自定义分组、中转分组、链式代理出口组） |
| `policies` | array | 内置固定策略列表（`DIRECT`、`REJECT`） |
| `targets` | array | 当前所有启用分流组与内置策略的合并列表，下拉框可直接遍历此数组 |
| `template` | string | 当前模板规格：`minimal` / `standard` / `full` |
| `ruleMode` | string | 当前规则生成模式：`clash-meta` / `generic` |
| `fallbackTarget` | string | 最终默认策略（`MATCH`）所使用的目标名称，例如 `🐟 漏网之鱼` |

`groups` / `policies` / `targets` 单项字段说明：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 分组或策略标识（如 `select`、`ai`、`DIRECT`） |
| `name` | string | 展示名称与最终配置中的策略名称（如 `🚀 节点选择`） |
| `value` | string | 规范化引用值（如 `module:select`、`custom:<id>`、`chain:<id>`、`raw:<name>`、`policy:DIRECT`） |
| `kind` | string | 来源类别：`module` / `custom` / `dialer` / `chain` / `policy` |
| `target` | string \| object | 提交规则时可直接传入的结构化目标引用 |
| `groupType` | string | 可选，策略组调度类型：`select` / `url-test` / `fallback` / `load-balance` / `direct-first` / `reject-first` |
| `category` | string | 分类编码（如 `core`、`service`、`custom`、`policy`） |
| `categoryLabel` | string | 分类中文名称（如 `核心组`、`常用服务`、`自定义分组`） |
| `emoji` | string | 可选，图标字符 |
| `description` | string | 可选，用途描述 |
| `enabled` | boolean | 是否已启用；`targets` 中固定为 `true` |

#### 请求与响应示例

```http
GET /api/config/proxy-groups HTTP/1.1
Authorization: Bearer <ADMIN_TOKEN>
```

```json
{
  "groups": [
    {
      "id": "select",
      "name": "🚀 节点选择",
      "value": "module:select",
      "kind": "module",
      "target": { "kind": "module", "id": "select" },
      "groupType": "select",
      "category": "core",
      "categoryLabel": "核心组",
      "emoji": "🚀",
      "description": "手动选择代理节点",
      "enabled": true
    },
    {
      "id": "ai",
      "name": "🤖 AI 服务",
      "value": "module:ai",
      "kind": "module",
      "target": { "kind": "module", "id": "ai" },
      "groupType": "select",
      "category": "service",
      "categoryLabel": "常用服务",
      "emoji": "🤖",
      "description": "ChatGPT、Claude、Copilot 等",
      "enabled": true
    }
  ],
  "policies": [
    {
      "id": "DIRECT",
      "name": "DIRECT",
      "value": "policy:DIRECT",
      "kind": "policy",
      "target": "DIRECT",
      "category": "policy",
      "categoryLabel": "内置策略",
      "description": "直接连接，不经过代理",
      "enabled": true
    },
    {
      "id": "REJECT",
      "name": "REJECT",
      "value": "policy:REJECT",
      "kind": "policy",
      "target": "REJECT",
      "category": "policy",
      "categoryLabel": "内置策略",
      "description": "拒绝连接",
      "enabled": true
    }
  ],
  "targets": [
    {
      "id": "select",
      "name": "🚀 节点选择",
      "value": "module:select",
      "kind": "module",
      "target": { "kind": "module", "id": "select" },
      "groupType": "select",
      "category": "core",
      "categoryLabel": "核心组",
      "emoji": "🚀",
      "description": "手动选择代理节点",
      "enabled": true
    },
    {
      "id": "DIRECT",
      "name": "DIRECT",
      "value": "policy:DIRECT",
      "kind": "policy",
      "target": "DIRECT",
      "category": "policy",
      "categoryLabel": "内置策略",
      "description": "直接连接，不经过代理",
      "enabled": true
    }
  ],
  "template": "full",
  "ruleMode": "clash-meta",
  "fallbackTarget": "🐟 漏网之鱼"
}
```

---

### 2. 查询现有自定义规则

`GET /api/config/custom-rules`

读取当前已保存的所有自定义完整规则，同时返回每条规则在最终输出规则中的生效行号与可选目标清单。

#### 响应字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `rules` | array | 自定义规则对象列表，每项含 `id`、`type`、`value`、`target`、`targetName`、`noResolve`、`line`、`generatedLine` |
| `lines` | string[] | 每条自定义规则序列化后的 Clash 文本行 |
| `targets` | array | 当前可选目标简化列表（含 `name`、`value`、`kind`、`target`） |
| `ruleMode` | string | 当前规则生成模式：`clash-meta` / `generic` |

#### 响应示例

```json
{
  "rules": [
    {
      "id": "custom-rule-1796712185060-4vjgy3",
      "type": "DOMAIN-SUFFIX",
      "value": "example.com",
      "target": { "kind": "module", "id": "select" },
      "targetName": "🚀 节点选择",
      "noResolve": false,
      "line": "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "generatedLine": 1
    }
  ],
  "lines": [
    "DOMAIN-SUFFIX,example.com,🚀 节点选择"
  ],
  "targets": [
    {
      "name": "🚀 节点选择",
      "value": "module:select",
      "kind": "module",
      "target": { "kind": "module", "id": "select" }
    },
    {
      "name": "DIRECT",
      "value": "policy:DIRECT",
      "kind": "policy",
      "target": "DIRECT"
    }
  ],
  "ruleMode": "clash-meta"
}
```

---

### 3. 添加或覆盖更新自定义规则

`POST /api/config/custom-rules`

向配置中写入一条或多条自定义规则。写成功后立即触发配置生效，后续拉取订阅会自动输出新规则。

#### 支持的规则类型

`DOMAIN`、`DOMAIN-SUFFIX`、`DOMAIN-KEYWORD`、`IP-CIDR`、`IP-CIDR6`、`GEOIP`、`GEOSITE`、`PROCESS-NAME`、`DST-PORT`、`SRC-PORT`、`NETWORK`、`AND`、`OR`、`NOT`

#### 请求体参数

`lines`、`rules`、`rule` 三者至少提供其一，也可组合传入。

| 字段 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `lines` | string \| string[] | 否 | - | 标准 Clash 规则文本（如 `DOMAIN-SUFFIX,example.com,DIRECT`）或单域名/IP 简写；自动跳过空行与 `#`、`//` 注释，兼容 `- ` YAML 列表前缀 |
| `rule` | object | 否 | - | 单条结构化规则，字段见下表 |
| `rules` | object[] | 否 | - | 多条结构化规则数组，字段见下表 |
| `defaultType` | string | 否 | `"DOMAIN-SUFFIX"` | 解析 `lines` 中只写值的简写行时使用的默认规则类型 |
| `defaultTarget` | string \| object | 否 | - | 解析简写行或结构化规则未指定 `target` 时使用的默认目标；可传 `module:select`、`🚀 节点选择`、`DIRECT` 等任意格式 |
| `defaultNoResolve` | boolean | 否 | `false` | 默认是否追加 `no-resolve`（仅对 `IP-CIDR`、`IP-CIDR6` 生效，其他类型忽略） |
| `mode` | string | 否 | `"upsert"` | `"upsert"`：若已存在同 `type` 且同 `value`（不区分大小写）的规则则原地更新并按 `position` 调序；`"append"`：仅跳过完全一致的规则，不同目标时追加一条 |
| `position` | string | 否 | `"top"` | `"top"`：插入到全部规则第 1 行（高于全部内置分流组规则）；`"bottom"`：插入到自定义规则段末尾 |

结构化规则对象（`rule` / `rules[]`）字段：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `type` | string | 是 | 上述 14 种规则类型之一 |
| `value` | string | 是 | 匹配值。单条件规则不可包含逗号、换行，且除 `PROCESS-NAME` 外不可包含空白（`IP-CIDR` / `IP-CIDR6` 需带掩码；端口支持单端口、范围 `8000-9000` 及 `/` 组合；`NETWORK` 仅支持 `tcp` / `udp`）。复合规则（`AND` / `OR` / `NOT`）填写外层括号表达式，例如 `((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))` |
| `target` | string \| object | 否 | 目标分组或策略（未传时读取 `defaultTarget`）。支持传 `GET /api/config/proxy-groups` 返回的 `value`（如 `module:select`）、`name`（如 `🚀 节点选择`）或 `target` 对象 |
| `noResolve` | boolean | 否 | 是否跳过 DNS 解析（仅对 `IP-CIDR` / `IP-CIDR6` 有效） |

#### 校验与业务规则

- `RULE-SET` 类型不支持写入自定义规则（返回 `400 VALIDATION_ERROR`）。
- 目标分组名称或引用必须是当前已启用的分流组、`DIRECT` 或 `REJECT`，否则返回 `400`。
- 单次请求内部不允许包含重复规则。
- 当 `mode` 为 `"upsert"` 且目标规则与已有规则完全一致、所处位置也未变化时，接口保持幂等，`changed` 返回 `false`。

#### 响应字段

在 `GET /api/config/custom-rules` 返回字段基础上增加本次变更明细：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `changed` | boolean | 配置是否发生实质变更 |
| `added` | array | 本次新增的规则列表 |
| `updated` | array | 本次覆盖更新或调序的规则列表 |
| `unchanged` | array | 本次未发生变化、保持原样的规则列表 |
| `rules` / `lines` / `targets` / `ruleMode` | - | 更新后的完整自定义规则状态 |

#### 请求与响应示例

```http
POST /api/config/custom-rules HTTP/1.1
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json; charset=utf-8

{
  "lines": [
    "DOMAIN-SUFFIX,example.com,🚀 节点选择",
    "IP-CIDR,192.0.2.0/24,DIRECT,no-resolve"
  ],
  "mode": "upsert",
  "position": "top"
}
```

```json
{
  "changed": true,
  "added": [
    {
      "id": "custom-rule-1796712185060-4vjgy3",
      "type": "DOMAIN-SUFFIX",
      "value": "example.com",
      "target": { "kind": "module", "id": "select" },
      "targetName": "🚀 节点选择",
      "noResolve": false,
      "line": "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "generatedLine": 1
    },
    {
      "id": "custom-rule-1796712185060-bbvbl1",
      "type": "IP-CIDR",
      "value": "192.0.2.0/24",
      "target": "DIRECT",
      "targetName": "DIRECT",
      "noResolve": true,
      "line": "IP-CIDR,192.0.2.0/24,DIRECT,no-resolve",
      "generatedLine": 2
    }
  ],
  "updated": [],
  "unchanged": [],
  "rules": [
    {
      "id": "custom-rule-1796712185060-4vjgy3",
      "type": "DOMAIN-SUFFIX",
      "value": "example.com",
      "target": { "kind": "module", "id": "select" },
      "targetName": "🚀 节点选择",
      "noResolve": false,
      "line": "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "generatedLine": 1
    },
    {
      "id": "custom-rule-1796712185060-bbvbl1",
      "type": "IP-CIDR",
      "value": "192.0.2.0/24",
      "target": "DIRECT",
      "targetName": "DIRECT",
      "noResolve": true,
      "line": "IP-CIDR,192.0.2.0/24,DIRECT,no-resolve",
      "generatedLine": 2
    }
  ],
  "lines": [
    "DOMAIN-SUFFIX,example.com,🚀 节点选择",
    "IP-CIDR,192.0.2.0/24,DIRECT,no-resolve"
  ],
  "targets": [
    {
      "name": "🚀 节点选择",
      "value": "module:select",
      "kind": "module",
      "target": { "kind": "module", "id": "select" }
    }
  ],
  "ruleMode": "clash-meta"
}
```

---

### 4. 清理重复或冲突规则

`POST /api/config/custom-rules/dedupe`

按最终生成规则的自上而下顺序扫描已有自定义规则，保留排在最前面正在生效的规则，移除排在后面重复或被前方遮蔽的条目。

#### 请求体参数

| 字段 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `scope` | string | 否 | `"all"` | `"all"`：同时移除完全重复与同 `type + value` 被前方遮蔽的冲突条目；`"exact"`：仅移除类型、值、目标与 `no-resolve` 完全一致的重复条目 |

#### 响应示例

```http
POST /api/config/custom-rules/dedupe HTTP/1.1
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json

{
  "scope": "all"
}
```

```json
{
  "changed": false,
  "removedCount": 0,
  "removed": [],
  "rules": [],
  "lines": [],
  "targets": [
    {
      "name": "🚀 节点选择",
      "value": "module:select",
      "kind": "module",
      "target": { "kind": "module", "id": "select" }
    }
  ],
  "ruleMode": "clash-meta"
}
```

---

### 5. 删除自定义规则

#### 方式一：按条件批量删除

`DELETE /api/config/custom-rules`

支持按以下任意组合条件删除规则；若没有一条规则匹配则返回 `404 NOT_FOUND`：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 否 | 单条规则 ID |
| `ids` | string[] | 否 | 多条规则 ID 数组 |
| `type` / `value` | string / string | 否 | 必须同时传入；删除指定类型且匹配值相同的规则（不区分大小写，忽略目标分组） |
| `line` | string | 否 | 完整规则行或 `类型,值`（如 `DOMAIN-SUFFIX,example.com` 或带目标） |
| `lines` | string \| string[] | 否 | 多行删除条件 |

#### 方式二：按规则 ID 删除单条

`DELETE /api/config/custom-rules/:id`

直接删除路径参数指定的规则（路径需做 URL 编码），返回 `deleted` 数组及最新 `rules` / `lines` / `targets` / `ruleMode`。

#### 请求与响应示例

```http
DELETE /api/config/custom-rules HTTP/1.1
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json; charset=utf-8

{
  "lines": [
    "DOMAIN-SUFFIX,example.com",
    "IP-CIDR,192.0.2.0/24"
  ]
}
```

```json
{
  "deleted": [
    {
      "id": "custom-rule-1796712185060-4vjgy3",
      "type": "DOMAIN-SUFFIX",
      "value": "example.com",
      "target": { "kind": "module", "id": "select" },
      "targetName": "🚀 节点选择",
      "noResolve": false,
      "line": "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "generatedLine": 1
    },
    {
      "id": "custom-rule-1796712185060-bbvbl1",
      "type": "IP-CIDR",
      "value": "192.0.2.0/24",
      "target": "DIRECT",
      "targetName": "DIRECT",
      "noResolve": true,
      "line": "IP-CIDR,192.0.2.0/24,DIRECT,no-resolve",
      "generatedLine": 2
    }
  ],
  "rules": [],
  "lines": [],
  "targets": [
    {
      "name": "🚀 节点选择",
      "value": "module:select",
      "kind": "module",
      "target": { "kind": "module", "id": "select" }
    }
  ],
  "ruleMode": "clash-meta"
}
```

---

### 6. 查询页面/主机当前命中规则

`GET /api/config/custom-rules/match` 或 `POST /api/config/custom-rules/match`

按当前配置中的显式规则（自定义完整规则、手动域名直连/代理/拦截、手动进程规则与 `MATCH`）对指定网址或主机名自上而下做轻量匹配。**不会请求外部规则集或触发第三方网络请求。**

#### 请求参数

- `GET` 使用查询参数：`?url=...` 或 `?host=...&port=...`
- `POST` 使用 JSON 请求体：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | string | 否 | 完整 `http(s)` URL 或主机名（如 `https://app.example.com/docs`）；`url` 与 `host` 至少提供其一 |
| `host` | string | 否 | 域名、IPv4 或 IPv6 地址（如 `app.example.com`、`192.0.2.10`、`[2001:db8::1]`） |
| `port` | number \| string | 否 | 可选目标端口（`1`–`65535`）；传入 `url` 且未显式指定 `port` 时，按 URL 端口或协议默认端口推导（`https` 为 `443`，`http` 为 `80`） |

#### 响应字段说明

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `input` | object | 解析后的 `url`、`host`、`port` 与 `hostType`（`domain` / `ipv4` / `ipv6`） |
| `exact` | boolean | 为 `true` 表示排在命中规则之前不存在未判定的 `RULE-SET` / `GEOIP` / `GEOSITE` / `PROCESS-NAME` / `NETWORK` / 复合逻辑规则，结果确定；为 `false` 表示前面存在依赖客户端本地状态或规则库的条目 |
| `matched` | object | 最先命中的规则（若所有显式规则均未命中，则为 `fallback` 对应的 `MATCH` 规则） |
| `matches` | array | 所有命中的显式规则列表（不含 `MATCH`） |
| `precedingRuleSets` | array | 排在 `matched` 之前、服务端无法本地判定的 `RULE-SET` / `GEOIP` / `GEOSITE` / `PROCESS-NAME` / `NETWORK` / 复合逻辑规则列表 |
| `fallback` | object | 配置末尾的 `MATCH` 规则 |
| `note` | string \| null | 当 `exact` 为 `false` 时的说明文本 |

#### 请求与响应示例（命中置顶自定义规则）

```http
GET /api/config/custom-rules/match?url=https%3A%2F%2Fapp.example.com%2Fdocs HTTP/1.1
Authorization: Bearer <ADMIN_TOKEN>
```

```json
{
  "input": {
    "url": "https://app.example.com/docs",
    "host": "app.example.com",
    "port": 443,
    "hostType": "domain"
  },
  "exact": true,
  "matched": {
    "line": 1,
    "key": "custom-rule:custom-rule-1796712185060-4vjgy3",
    "kind": "custom-rule",
    "text": "DOMAIN-SUFFIX,example.com,🚀 节点选择",
    "target": "🚀 节点选择",
    "rule": {
      "id": "custom-rule-1796712185060-4vjgy3",
      "type": "DOMAIN-SUFFIX",
      "value": "example.com",
      "target": { "kind": "module", "id": "select" },
      "targetName": "🚀 节点选择",
      "noResolve": false,
      "line": "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "generatedLine": 1
    }
  },
  "matches": [
    {
      "line": 1,
      "key": "custom-rule:custom-rule-1796712185060-4vjgy3",
      "kind": "custom-rule",
      "text": "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "target": "🚀 节点选择",
      "rule": {
        "id": "custom-rule-1796712185060-4vjgy3",
        "type": "DOMAIN-SUFFIX",
        "value": "example.com",
        "target": { "kind": "module", "id": "select" },
        "targetName": "🚀 节点选择",
        "noResolve": false,
        "line": "DOMAIN-SUFFIX,example.com,🚀 节点选择",
        "generatedLine": 1
      }
    }
  ],
  "precedingRuleSets": [],
  "fallback": {
    "line": 95,
    "key": "special:match",
    "kind": "special",
    "text": "MATCH,🐟 漏网之鱼",
    "target": "🐟 漏网之鱼"
  },
  "note": null
}
```

#### 未命中显式规则时的响应示例

```json
{
  "input": {
    "url": "https://app.example.com/docs",
    "host": "app.example.com",
    "port": 443,
    "hostType": "domain"
  },
  "exact": false,
  "matched": {
    "line": 93,
    "key": "special:match",
    "kind": "special",
    "text": "MATCH,🐟 漏网之鱼",
    "target": "🐟 漏网之鱼"
  },
  "matches": [],
  "precedingRuleSets": [
    {
      "line": 1,
      "key": "module:ad:category-ads-all",
      "kind": "module",
      "text": "RULE-SET,category-ads-all,🛑 广告拦截",
      "summary": "广告域名",
      "target": "🛑 广告拦截"
    }
  ],
  "fallback": {
    "line": 93,
    "key": "special:match",
    "kind": "special",
    "text": "MATCH,🐟 漏网之鱼",
    "target": "🐟 漏网之鱼"
  },
  "note": "当前未命中显式自定义规则，且前方存在 92 条规则集或 Geo/进程规则，需由 Clash 客户端本地规则库判定；若均未命中则回退到 MATCH,🐟 漏网之鱼。"
}
```

---

### 7. 指定某条订阅写入规则

本文档全部接口都支持 `subscriptionId` 查询参数，规则见「一、通用约定 → 6. 操作对象」。下面是一次实测，订阅此前跟随默认配置、没有自己的配置：

```http
POST /api/config/custom-rules?subscriptionId=<subscriptionId> HTTP/1.1
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json

{
  "lines": "DOMAIN-SUFFIX,example.com,DIRECT"
}
```

响应 `200 OK`（节选：`rules`、`lines`、`targets`、`ruleMode` 等其余字段与不带参数时结构相同，内容为这条订阅配置下的结果）：

```json
{
  "changed": true,
  "added": [
    {
      "id": "custom-rule-1796874716720-whzgol",
      "type": "DOMAIN-SUFFIX",
      "value": "example.com",
      "target": "DIRECT",
      "targetName": "DIRECT",
      "noResolve": false,
      "line": "DOMAIN-SUFFIX,example.com,DIRECT",
      "generatedLine": 1
    }
  ],
  "updated": [],
  "unchanged": []
}
```

写入后，新增的规则仅出现在目标订阅的独立配置中，其他订阅不受影响。

---

## 四、浏览器扩展推荐接入流程

1. **读取订阅列表并选定目标订阅**：调用 `GET /api/state` 读取 `subscriptions`，让用户选择要管理规则的目标订阅并保存其 `id`。
2. **定期同步分流组下拉列表**：后台或弹出弹窗时调用 `GET /api/config/proxy-groups?subscriptionId=<id>`，使用 `data.targets` 渲染下拉框（选项显示用 `item.name`，提交值用 `item.value`）。
3. **检测当前标签页规则状态**：弹窗打开时将当前标签页 URL 传给 `GET /api/config/custom-rules/match?subscriptionId=<id>&url=...`，展示当前匹配的显式规则或提示需结合本地规则库判断。
4. **一键新增或切换分流组**：用户选中目标分流组并提交时调用 `POST /api/config/custom-rules?subscriptionId=<id>`，传入：
   ```json
   {
     "rule": {
       "type": "DOMAIN-SUFFIX",
       "value": "example.com",
       "target": "module:youtube"
     },
     "mode": "upsert",
     "position": "top"
   }
   ```
   服务端会自动替换该订阅已有同域名规则（如不存在则新增）并置顶到第 1 行；随后本地 Clash 客户端刷新订阅即可生效。

---

## 五、修订记录

| 版本 | 日期 | 变更说明 |
| --- | --- | --- |
| `v2.0.0` | `2026-12-18` | 移除全局默认配置，所有 `/api/config/*` 接口改为强制要求 `subscriptionId` 查询参数（缺失返回 `400 VALIDATION_ERROR`） |
| `v1.2.0` | `2026-12-10` | 自定义规则新增支持 `NETWORK` 与 `AND` / `OR` / `NOT` 复合逻辑规则，同步更新字段校验与 `match` 判定说明 |
| `v1.1.0` | `2026-12-10` | 全部接口新增 `subscriptionId` 查询参数，用来读写某一条订阅自己的配置；补充操作对象说明、`404` 的适用情形与实测示例 |
| `v1.0.0` | `2026-12-08` | 初始版本，整理 `proxy-groups`、`custom-rules` 增删改查、`dedupe` 去重与 `match` 匹配接口说明及实测示例 |
