import type { ParsedNode } from "@subboost/core/types/node";
import type { MonitorSourceConfig } from "@subboost/core/subscription/monitor-traffic-nodes";
import type { NodeNameFilterConfig } from "@subboost/core/subscription/node-name-filter";
import type { SubscriptionResponseInfo } from "@subboost/core/subscription/subscription-response-info";


// KV key 常量
export const KEY_SOURCES = "meta:sources";
export const KEY_SUBS = "meta:subs";
export const KEY_CONFIG = "meta:config";
export const KEY_STATUS = "meta:status";
export const KEY_UPDATE_CHECK = "meta:update-check";
export const KEY_LOCK = "meta:refresh-lock";

// TTL（秒）
export const TTL_SNAPSHOT = 604800; // 7 天
export const TTL_CACHE = 172800; // 48 小时
export const TTL_UPDATE_CHECK = 21600; // 6 小时
export const TTL_ACTIVATION_SESSION = 1800; // 30 分钟
/**
 * 刷新锁 TTL（15 分钟）。
 *
 * 必须长于 `REFRESH_SOFT_DEADLINE_MS`（12 分钟）：锁 TTL 短于刷新预算时，
 * 还在跑的刷新一定会在软截止前被磁盘上的锁过期放行，让第二个实例闯进来重写缓存。
 */
export const TTL_LOCK = 900;

/**
 * 「多久没成功刷新」的告警阈值：24 小时。
 *
 * 定时刷新每 12 小时一次，连续两轮未成功才提示，避免单次上游抖动就报陈旧。
 * 管理端用它判断状态页是否显示陈旧告警。
 */
export const STATUS_STALE_AFTER_MS = 24 * 60 * 60 * 1000;
// 业务上限
export const MAX_SOURCES = 50;
export const MAX_SUBSCRIPTIONS = 20;
export const MAX_SOURCE_NAME_LENGTH = 80;
export const MAX_NODE_NAME_LENGTH = 120;
export const MAX_NODE_RENAMES = 4000;
export const MAX_PREVIEW_NODES = 500;
/**
 * 监控源（`kind: "monitor"`）的业务上限。
 *
 * `serverIds` 是「只输出这几台」的白名单，条数与节点上限同量级即可；
 * 口令沿用 App 访问口令的长度区间（16-32 位可见 ASCII），上限放宽到 64 只为容错，
 * 真正的强度要求由监控实例自己决定。
 */
export const MAX_MONITOR_SERVER_IDS = 100;
/** 单条订阅最多勾选多少个监控信息节点：与单源节点上限对齐 */
export const MAX_MONITOR_NODE_IDS = 100;
export const MAX_MONITOR_APP_PASSWORD_LENGTH = 64;
/**
 * 「节点排序」画布一次加载的节点上限。
 *
 * 画布是全量渲染的（跨行拖拽排序与虚拟化不兼容），上千张卡片还能拖，
 * 再多就该让用户缩小勾选的订阅范围。超过上限时响应带 `truncated` 标记，界面如实提示。
 */
export const MAX_CANVAS_NODES = 1000;
export const MAX_USER_AGENT_LENGTH = 200;
export const MAX_MANUAL_TEXT_BYTES = 512 * 1024;
/**
 * 所有手动源文本的合计上限。
 *
 * 源在 KV 里是**一个值**（`meta:sources`），单值上限 25 MiB；如果只约束「每源 512 KiB」
 * 而不约束合计，50 个源加密 + base64url 之后约 34 MB，会在写入 KV 时才失败，
 * 用户看到的是 500 而不是可读的校验错误。4 MiB 明文留足余量（密文约 5.4 MB）。
 */
export const MAX_TOTAL_MANUAL_TEXT_BYTES = 4 * 1024 * 1024;
export const MAX_PARSE_ERRORS = 20;
export const REFRESH_CONCURRENCY = 4;
/** 单轮刷新中并发生成多条订阅的上限 */
export const REFRESH_GENERATE_CONCURRENCY = 4;
export const REFRESH_SOFT_DEADLINE_MS = 12 * 60 * 1000;
/**
 * 订阅按需生成（客户端拉取且无缓存）时的抓取预算。
 * 客户端有连接超时，不能像定时刷新那样等 12 分钟：
 * 超过这个时间就不再发起新的抓取，用已有快照先返回可用的 YAML。
 */
export const ON_DEMAND_SOFT_DEADLINE_MS = 20 * 1000;
/** 按需生成时的抓取并发上限，与 Workers 同时 6 连接的限制对齐 */
export const ON_DEMAND_CONCURRENCY = 6;

/**
 * 短链码长度：16 字符 base64url（96 bit 熵），作为 `/s/<code>` 的路径段。
 * 每订阅最多一条，与 token 相互独立：撤销/轮换一边不影响另一边的其他语义。
 */
export const SHORT_CODE_LENGTH = 16;
/**
 * 读路径同时接受 8 字符与 16 字符：
 * 8 字符是升级前签发的短码（48 bit），不做数据迁移，已发给用户的链接继续可用。
 */
export const SHORT_CODE_PATTERN = /^(?:[A-Za-z0-9_-]{8}|[A-Za-z0-9_-]{16})$/;

/**
 * 源的类型。
 *
 * - `remote`：远程订阅 URL，抓下来解析成节点；
 * - `manual`：手写节点文本；
 * - `monitor`：绑定一个 CF-Server-Monitor 实例，把每台服务器的剩余流量变成信息节点。
 *   `monitor` 源不产出可用代理，也不会参与 `subscription-userinfo` 的聚合。
 */
export type SourceKind = "remote" | "manual" | "monitor";

/**
 * Cloudflare 人机认证处理服务的种类。
 *
 * - `flaresolverr`：支持会话与 POST，登录与激活全程在它的浏览器里完成；
 * - `byparr`：只支持 GET 且不保留会话，只用它取得 cf_clearance 与 User-Agent；
 * - `flowercloud-fetcher`：登录与激活全部在该服务所在机器上完成，订阅内容仍由 Worker 拉取。
 */
export type ChallengeSolverKind = "flaresolverr" | "byparr" | "flowercloud-fetcher";

export type FlowerCloudActivationInput = {
  enabled: boolean;
  productUrl: string;
  username: string;
  /** 可选：填写后激活流程改经 FlareSolverr 无头浏览器执行，用于通过 Cloudflare 人机认证 */
  flaresolverrUrl?: string;
  /** 可选：填写后先经 Byparr 取得 cf_clearance 与 User-Agent，再由 Worker 带着它们直连完成登录与激活 */
  byparrUrl?: string;
  /** 可选：填写后登录与激活改经 flowercloud-fetcher 服务完成，用于 Worker 直连与 Byparr 都被拦的部署环境 */
  fetcherUrl?: string;
  /** 修改既有源时留空表示沿用已保存的密码。 */
  password?: string;
};

export type FlowerCloudActivationDto = {
  enabled: boolean;
  productUrl: string;
  username: string;
  flaresolverrUrl?: string;
  byparrUrl?: string;
  fetcherUrl?: string;
  hasPassword: boolean;
};

export type StoredFlowerCloudActivation = {
  enabled: boolean;
  productUrl: string;
  username: string;
  flaresolverrUrl?: string;
  byparrUrl?: string;
  fetcherUrl?: string;
  passwordEnc: string;
};

export type FlowerCloudSessionRecord = {
  credHash: string;
  cookies: Record<string, string>;
  updatedAt: string;
};

export type SourceInput = {
  // 全量替换保存时携带既有 id，可保留该源的快照；缺省视为新建
  id?: string;
  name: string;
  kind: SourceKind;
  url?: string;
  manualText?: string;
  // 仅 kind === "monitor" 时有值
  monitorConfig?: MonitorSourceConfig;
  /** 是否参与订阅生成（缺省 true）；与 refreshEnabled 独立 */
  enabled?: boolean;
  /** 是否参与定时/手动刷新（缺省跟随 enabled） */
  refreshEnabled?: boolean;
  userAgent?: string;
  activation?: FlowerCloudActivationInput;
  // 节点显示名覆盖表（key 见 nodeRenameKey）
  nodeRenames?: NodeRenames;
  // 命名模板（源级）：一条模板套给该源全部节点，优先级低于 nodeRenames
  nodeNameTemplate?: string;
  // 节点筛选（源级）：按原名正则保留或排除节点
  nodeNameFilter?: NodeNameFilterConfig;
};

export type SourceDto = {
  id: string;
  name: string;
  kind: SourceKind;
  url?: string;
  manualText?: string;
  monitorConfig?: MonitorSourceConfig;
  enabled: boolean;
  refreshEnabled?: boolean;
  userAgent?: string;
  activation?: FlowerCloudActivationDto;
  nodeRenames?: NodeRenames;
  nodeNameTemplate?: string;
  nodeNameFilter?: NodeNameFilterConfig;
  createdAt: string;
  updatedAt: string;
};

/**
 * 源的轻量视图：只含订阅生成需要的路由信息，不含解密后的 URL / 节点文本。
 * 用于缓存命中路径，避免为了判断 kind 而解密每个源的完整 payload。
 */
export type SourceSummary = {
  id: string;
  /** 源名称：订阅生成时供命名模板的 {sourceName} 使用 */
  name: string;
  kind: SourceKind;
  enabled: boolean;
  refreshEnabled?: boolean;
  nodeRenames?: NodeRenames;
  nodeNameTemplate?: string;
  nodeNameFilter?: NodeNameFilterConfig;
};

/**
 * 存储形态：payload 加密，其余为明文元数据。
 * `nodeNameTemplate` 与 `nodeRenames`、`nodeNameFilter` 一样是明文（都是用户输入的规则，不含节点凭据）。
 */
export type StoredSource = {
  id: string;
  name: string;
  kind: SourceKind;
  payloadEnc: string;
  enabled: boolean;
  refreshEnabled?: boolean;
  userAgent?: string;
  activation?: StoredFlowerCloudActivation;
  nodeRenames?: NodeRenames;
  nodeNameTemplate?: string;
  nodeNameFilter?: NodeNameFilterConfig;
  createdAt: string;
  updatedAt: string;
};

export function isSourceSubscriptionEnabled(source: { enabled?: boolean }): boolean {
  return source.enabled !== false;
}

export function isSourceRefreshEnabled(source: { enabled?: boolean; refreshEnabled?: boolean }): boolean {
  return typeof source.refreshEnabled === "boolean" ? source.refreshEnabled : source.enabled !== false;
}

/**
 * 订阅的源绑定方式。
 *
 * - `all`：聚合全部启用源（此时 `sourceIds` 恒为空）；
 * - `explicit`：只聚合 `sourceIds` 点名的源。点名的源全被删除后也保持 `explicit`，
 *   不会退回 `all`——退回等于把用户没勾选过的源悄悄塞进订阅。
 */
export type SubscriptionSourceMode = "all" | "explicit";

/** 历史上没有 `sourceMode` 的记录：空 `sourceIds` 即「全部启用源」 */
export function resolveSourceMode(
  subscription: Pick<StoredSubscription, "sourceIds"> & { sourceMode?: SubscriptionSourceMode }
): SubscriptionSourceMode {
  return subscription.sourceMode ?? (subscription.sourceIds.length === 0 ? "all" : "explicit");
}
export type StoredSubscription = {
  id: string;
  name: string;
  tokenHash: string;
  tokenEnc: string;
  /** 独立于明文 token 的 age 专用凭据；历史记录缺省，首次读取时惰性补齐 */
  ageTokenHash?: string;
  ageTokenEnc?: string;
  sourceIds: string[];
  /** 源绑定方式；早期记录没有该字段，按 `resolveSourceMode` 推断 */
  sourceMode?: SubscriptionSourceMode;
  /**
   * 历史字段：早期版本用于从全局配置中勾选要生成的链。
   * 现改为每条订阅独立配置，仅在首次迁移历史记录时用于过滤旧链，迁移完成后移除。
   */
  chainIds?: string[];
  /**
   * 勾选的监控信息节点（服务器 id 或旧展示名），只在 `monitor` 源上生效。
   * 空数组表示使用该源的全部监控节点。
   */
  monitorNodeIds?: string[];
  /**
   * 历史字段：早期版本标识是否启用自定义配置，仅在迁移历史记录时读取。
   */
  customConfigEnabled?: boolean;
  /** 是否已完成按订阅独立配置的迁移；缺省表示历史记录，需按旧规则迁移 */
  configMigrated?: boolean;
  createdAt: string;
  updatedAt: string;
  // 已生成的短链码（不加密：随机生成的公开定位符，不是秘密材料）
  shortCode?: string;
};

/** 订阅独立的生成配置 JSON 对象 */
export type SubscriptionConfig = Record<string, unknown>;


export type SubscriptionDto = {
  id: string;
  name: string;
  sourceIds: string[];
  sourceMode: SubscriptionSourceMode;
  link: string;
  /** 独立凭据的 age 密文订阅地址：`${origin}/age/${ageToken}` */
  ageLink: string;
  /** 订阅级监控节点白名单；空数组表示使用该源的全部监控节点 */
  monitorNodeIds: string[];
  /** 这条订阅独立的生成配置 */
  config: SubscriptionConfig;
  // 已生成短链时才有值：`${origin}/s/${shortCode}`
  shortLink?: string;
  createdAt: string;
  updatedAt: string;
};

/**
 * 过滤历史配置中的链式代理，仅保留该订阅原先勾选的链。
 * 避免迁移后把旧全局配置里未勾选的链带进当前订阅。
 */
export function filterConfigChainsByLegacyIds(
  config: SubscriptionConfig,
  legacyChainIds?: readonly string[]
): SubscriptionConfig {
  if (!Array.isArray(config.proxyChains)) return config;
  const allowed = new Set(
    Array.isArray(legacyChainIds)
      ? legacyChainIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : []
  );
  const filtered = config.proxyChains.filter((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const id = (item as { id?: unknown }).id;
    return typeof id === "string" && allowed.has(id);
  });
  if (filtered.length === config.proxyChains.length) return config;
  const next = { ...config };
  if (filtered.length > 0) {
    next.proxyChains = filtered;
  } else {
    delete next.proxyChains;
  }
  return next;
}

export type SnapshotRecord = {
  sourceId: string;
  nodes: ParsedNode[];
  nodeCount: number;
  fetchedAt: string;
  userInfo?: SubscriptionResponseInfo;
  parseErrors: string[];
};

export type CacheRecord = {
  subscriptionId: string;
  yaml: string;
  /**
   * v2ray 系分享链接订阅正文（`?format=b64`）：一行一个 `ss://` / `vmess://` / … 链接，
   * 整体 Base64。生成时与 YAML 一起算好，保证两路输出永远是同一批节点。
   * 一个节点都表达不了（wireguard / 占位信息节点等）时是空串，路由层据此回 503。
   */
  shareLinks?: string;
  /**
   * v2rayN 内部格式订阅正文（`?format=v2rayn`）：一行一个链接，能无损表达的节点写成
   * `v2rayn://`（带端口跳跃间隔、上下行带宽等），其余回落标准分享链接，整体 Base64。
   * 与 `shareLinks` 一样随 YAML 一起生成，空串表示没有可输出的节点。
   */
  v2raynLinks?: string;
  /**
   * YAML 内容的 sha256 摘要（hex）。订阅响应的 ETag 由它派生：
   * 只有内容真的变了 ETag 才变，「节点数与字节长度恰好相同」的不同内容也不会被误判成未更新。
   * 升级前写入的旧记录没有这个字段，读取侧按需补算。
   */
  contentHash?: string;
  nodeCount: number;
  generatedAt: string;
  configHash: string;
};

export type SourceRefreshStatus = {
  sourceId: string;
  ok: boolean;
  skipped?: boolean;
  nodeCount?: number;
  error?: string;
};

export type SubscriptionRefreshStatus = {
  subscriptionId: string;
  ok: boolean;
  nodeCount?: number;
  /** 生成时因跨源去重与节点筛选未写入订阅的节点数；旧记录与缓存命中时缺省 */
  filteredCount?: number;
  error?: string;
};

export type StatusRecord = {
  lastRunAt: string;
  lastTrigger: "cron" | "manual";
  durationMs: number;
  /**
   * 本轮刷新是否全部成功（所有启用源 + 所有订阅）。
   *
   * 旧记录没有这个字段，读取侧按「未知」处理，不要当成失败。
   */
  ok?: boolean;
  /** 最近一次全部成功的时间；从未成功时缺省。与 `lastRunAt`（最近一次尝试）区分开。 */
  lastSuccessAt?: string;
  /** 整轮刷新失败的原因（源/订阅级错误仍在下方数组里） */
  error?: string;
  sources: SourceRefreshStatus[];
  subscriptions: SubscriptionRefreshStatus[];
};

/**
 * 「发现新版本」的缓存记录。
 *
 * 上游版本号是公开信息，缓存 6 小时只为省掉重复抓取：管理端每次打开都会问一次，
 * 不缓存就等于每次页面加载都往 GitHub 打一条请求。
 */
export type UpdateCheckRecord = {
  latestVersion: string;
  checkedAt: string;
};

/**
 * 节点显示名覆盖表：key 由 `nodeOrderEntry(node)` 生成，普通节点为内容指纹，
 * 信息节点另带去除动态流量与剩余天数后的稳定名称主体。
 */
export type NodeRenames = Record<string, string>;

export type NodeSummary = {
  // 稳定的节点标识（内容指纹哈希），供链式代理等按内容匹配的逻辑使用
  key: string;
  /**
   * 改名表的键（`nodeOrderEntry`）：普通节点等于 `key`，监控节点用 `monitor:<服务器 id>`，
   * 其他信息节点用归一化名称主体加指纹。前端改名编辑器回写时必须使用该字段。
   */
  renameKey: string;
  /**
   * 升级前的旧指纹（将 Reality 轮换握手字段计入内容）。
   * 仅在带 Reality 或 xhttp 结构且新旧指纹不同时存在，用于识别历史改名、排序、停用与链引用。
   */
  legacyKey?: string;
  // 最终展示名（已应用重命名）
  name: string;
  // 解析出来的原始名称（未应用重命名）
  originName: string;
  type: string;
  server?: string;
  port?: number;
  /**
   * 内置 IP 库判定出的两位国家/地区码（`HK`、`JP`…），取不到时缺省。
   *
   * 管理端的命名模板预览拿它算 `{flag}`，与 Worker 生成订阅时的结果保持一致；
   * 域名节点与 IPv6 节点查不到国家，前端会退回「从节点名推断」。
   */
  country?: string;
  renamed: boolean;
  /**
   * 名字是谁改的：`manual` = 逐节点手动改名，`template` = 命名模板，缺省表示没改名。
   * 界面据此区分「我手输的名字」和「模板算出来的名字」。
   */
  renameSource?: "manual" | "template";
  /**
   * 监控源节点的上游服务器 id（节点上的 `_monitorServerId`），改名与刷新都不影响它。
   * 管理端预览靠它认出「这是监控节点」：快照里还没有 `_monitor*` 明细时也要保住流量尾巴。
   */
  monitorServerId?: string;
  /**
   * 监控源的流量明细：命名模板的 `{monitorName}` / `{monitorUsed}` 等就取这几项。
   * 普通节点没有该字段；管理端预览把它还原成节点上的 `_monitor*` 内部键再求值。
   */
  monitor?: {
    /** 探针里的服务器名，不含旗帜、地区码与流量 */
    name: string;
    /** 已用（`67.7G`） */
    used: string;
    /** 总量（`250G`）；未配置上限时缺省 */
    total?: string;
    /** 剩余（`182.3G`）；未配置上限时缺省 */
    left?: string;
    /** 使用率（`27%`）；未配置上限时缺省 */
    percent?: string;
    /** 名字里的流量尾巴（`67.7G/250G`），补回信息节点格式时用 */
    tail: string;
  };
};


/**
 * 画布里的一个节点卡片。
 *
 * 比 `NodeSummary` 多带来源与标记：卡片要显示源名、按源高亮，
 * 信息节点/链落地节点在画布上要与普通节点区分开。
 */
export type CanvasNodeSummary = NodeSummary & {
  /** 归属于哪个源（同一节点出现在多个源时取首个源） */
  sourceId?: string;
  sourceName?: string;
  /** 机场信息节点：会进 🚀 节点选择，但业务组会过滤掉 */
  infoNode?: boolean;
  /** 被链式代理当作落地节点（组里已被出口组顶替） */
  chainLanding?: boolean;
};

/** `GET /api/subscriptions/:id/nodes` 的响应 */
export type SubscriptionCanvasNodes = {
  subscription: { id: string; name: string };
  /** 该订阅合并去重后的节点总数（未截断） */
  nodeCount: number;
  /** 节点数超过上限、只返回了前 MAX_CANVAS_NODES 个 */
  truncated: boolean;
  /** 参与合并的源（按实际顺序），界面用它说明「排序覆盖哪些源」 */
  sources: Array<{ id: string; name: string; nodeCount: number; missingSnapshot: boolean }>;
  nodes: CanvasNodeSummary[];
};
