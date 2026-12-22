// 管理页与 Worker API 之间的 DTO 形状（对应 worker/src/types.ts 与 worker/src/dashboard.ts）
import type { NodeNameFilterConfig } from "@subboost/core/subscription/node-name-filter";

/** 节点显示名覆盖表：key 是节点内容指纹，value 是用户设置的显示名 */
export type NodeRenames = Record<string, string>;


export type SourceKind = "remote" | "manual" | "monitor";

/** 监控源配置：绑定一个 CF-Server-Monitor 实例，取其服务器剩余流量 */
export type MonitorSourceConfig = {
  /** 监控实例根地址 */
  baseUrl: string;
  /** 私有站点需要的访问口令，公开站点留空 */
  appPassword?: string;
  /** 只输出这些服务器；空 = 全部 */
  serverIds?: string[];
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

export type FlowerCloudActivationInput = {
  enabled: boolean;
  productUrl: string;
  username: string;
  flaresolverrUrl?: string;
  byparrUrl?: string;
  fetcherUrl?: string;
  password?: string;
};

export type SourceDto = {
  id: string;
  name: string;
  kind: SourceKind;
  url?: string;
  manualText?: string;
  monitorConfig?: MonitorSourceConfig;
  enabled: boolean;
  /** 是否参与定时/手动刷新（缺省跟随 enabled） */
  refreshEnabled?: boolean;
  userAgent?: string;
  activation?: FlowerCloudActivationDto;
  nodeRenames?: NodeRenames;
  /** 批量改名规则（源级）：生成时求值，优先级低于 nodeRenames */
  nodeNameTemplate?: string;
  /** 节点筛选（源级）：按原始节点名正则保留/排除 */
  nodeNameFilter?: NodeNameFilterConfig;
  createdAt: string;
  updatedAt: string;
};

/**
 * 订阅的源绑定方式。
 *
 * - `all`：聚合全部启用源；
 * - `explicit`：只聚合勾选的源，勾选的源被删光时订阅只输出一个提示节点，
 *   不会退回「全部启用源」。
 */
export type SubscriptionSourceMode = "all" | "explicit";

export type SubscriptionDto = {
  id: string;
  name: string;
  sourceIds: string[];
  /** 源绑定方式：`all` = 全部启用源，`explicit` = 只聚合勾选的源 */
  sourceMode: SubscriptionSourceMode;
  /** 订阅级监控节点白名单（服务器 id 或旧展示名）；空数组表示使用该源的全部监控节点 */
  monitorNodeIds: string[];
  /** 这条订阅独立的生成配置 */
  config: Record<string, unknown>;
  link: string;
  /** 独立凭据的 age 密文订阅地址：`${origin}/age/${ageToken}` */
  ageLink: string;
  /** 已生成短链时才有值：`${origin}/s/${shortCode}`，与 link 输出同一份配置 */
  shortLink?: string;
  createdAt: string;
  updatedAt: string;
};

/** 链式代理选项投影（保留供链编辑器纯函数复用） */
export type ChainOption = {
  id: string;
  name: string;
  enabled: boolean;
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
  /** 生成时因跨源去重与节点筛选未写入订阅的节点数；旧记录缺省 */
  filteredCount?: number;
  error?: string;
};

export type StatusRecord = {
  lastRunAt: string;
  lastTrigger: "cron" | "manual";
  durationMs: number;
  /** 旧版本 Worker 不返回这三个字段：`ok` 缺省表示「未知」，不要当成失败 */
  ok?: boolean;
  lastSuccessAt?: string;
  error?: string;
  sources: SourceRefreshStatus[];
  subscriptions: SubscriptionRefreshStatus[];
};

/** age 加密通道的实例能力（对应 worker/src/age.ts 的 AgeCapabilities） */
export type AgeCapabilities = {
  enabled: boolean;
  only: boolean;
  recipients: string[];
  misconfigured: boolean;
};

export type AppCapabilities = {
  age: AgeCapabilities;
};

export type AppState = {
  app: { name: string; version: string };
  sources: SourceDto[];
  subscriptions: SubscriptionDto[];
  status: StatusRecord | null;
  /** 服务端当前是否有刷新任务在运行 */
  refreshInProgress?: boolean;
  /** 「多久没成功刷新」判陈旧用的阈值；老版本 Worker 不返回 */
  statusStaleAfterMs?: number;
  /** 老版本 Worker 不返回这个字段，管理端按「未启用」处理 */
  capabilities?: AppCapabilities;
};

export type SourceInput = {
  id?: string;
  name: string;
  kind: SourceKind;
  url?: string;
  manualText?: string;
  monitorConfig?: MonitorSourceConfig;
  enabled?: boolean;
  refreshEnabled?: boolean;
  userAgent?: string;
  activation?: FlowerCloudActivationInput;
  nodeRenames?: NodeRenames;
  nodeNameTemplate?: string;
  nodeNameFilter?: NodeNameFilterConfig;
};

/** 解析出的节点摘要（名称 + 协议 + 身份字段） */
export type NodeSummary = {
  key: string;
  /**
   * 改名表的键：普通节点等于 `key`，监控节点是 `monitor:<服务器 id>`，
   * 其他信息节点是归一化名称主体加指纹。信息节点指纹可能相同，编辑器必须使用该字段。
   */
  renameKey?: string;
  /**
   * 升级前的旧指纹（将 Reality 轮换握手字段计入内容）。
   * 仅在带 Reality 或 xhttp 结构且新旧指纹不同时存在，用于识别历史改名、排序、停用与链引用。
   */
  legacyKey?: string;
  name: string;
  originName: string;
  type: string;
  server?: string;
  port?: number;
  /** 内置 IP 库判定出的两位国家/地区码；域名与 IPv6 节点没有该字段 */
  country?: string;
  renamed: boolean;
  /** 名字是谁改的：手动逐节点改名，还是命名模板 */
  renameSource?: "manual" | "template";
  /** 监控源节点的上游服务器 id；预览靠它认出监控节点，缺 `_monitor*` 明细时也要保住流量尾巴 */
  monitorServerId?: string;
  /**
   * 监控源的流量明细，命名模板的 `{monitorName}` / `{monitorUsed}` 等取这几项。
   * 普通节点没有该字段。
   */
  monitor?: {
    name: string;
    used: string;
    total?: string;
    left?: string;
    percent?: string;
    tail: string;
  };
};

export type ParseNodesResponse = {
  nodes: NodeSummary[];
  totalParsed: number;
  totalFailed: number;
  errors: string[];
};
/**
 * `POST /api/monitor/servers` 的响应：监控实例里的服务器列表。
 *
 * `id` 是上游生成的 UUID，用户无法从监控面板抄到，所以必须先拉一次再勾选。
 * `preview` 与生成的节点名同源，前端直接展示即可，不必再实现一遍格式化。
 */
export type MonitorServerPreview = {
  id: string;
  name: string;
  region?: string;
  /** 流量上限（GB）；上游填了带单位的文本时为 undefined */
  limitGb?: number;
  usedBytes: number;
  /** 预览节点名，例如 `🇸🇬 SG 新加坡 01 ｜ 67.7G/1T` */
  preview: string;
};

export type MonitorServersResponse = {
  servers: MonitorServerPreview[];
};

/**
 * `GET /api/subscriptions/:id/monitor-nodes` 的响应：这条订阅可勾选的监控节点。
 *
 * 数据来自源最近一次刷新（不重新抓上游），`selected` 是订阅当前的勾选，
 * 空数组表示「全部监控节点」。
 */
export type SubscriptionMonitorNodesResponse = {
  /**
   * 一条服务器一个节点。`serverId` 是上游稳定 id：勾选与保存优先用它，
   * 展示名会随流量数字与改名变化，只能作为旧数据的回退。
   */
  nodes: Array<{ sourceId: string; sourceName: string; name: string; serverId?: string }>;
  selected: string[];
};
export type SourceNodesResponse = {
  source: {
    id: string;
    name: string;
    kind: SourceKind;
    enabled: boolean;
    refreshEnabled?: boolean;
    nodeRenames: NodeRenames;
    nodeNameTemplate?: string;
    nodeNameFilter?: NodeNameFilterConfig;
  };
  fetchedAt: string | null;
  nodeCount: number;
  rawNodeCount?: number;
  excludedCount?: number;
  infoNodeCount?: number;
  renamedCount: number;
  nodes: NodeSummary[];
  parseErrors: string[];
};

/**
 * 「节点排序」画布上的一张卡片。
 *
 * `key` 是内容指纹（与改名表、链引用同一套），但它**不是唯一标识**：监控信息节点的
 * 节点体都是 `{type:"direct"}`，一台服务器一条、指纹完全相同。画布与顺序表统一用
 * `canvasNodeId`（信息节点把名称算进身份），保存时逐卡写进 `config.nodeOrder`。
 */
export type CanvasNodeSummary = NodeSummary & {
  sourceId?: string;
  sourceName?: string;
  /** 机场信息节点：进 🚀 节点选择但不参与业务组 */
  infoNode?: boolean;
  /** 被链式代理当作落地节点（组里已被出口组顶替） */
  chainLanding?: boolean;
};

/** `GET /api/subscriptions/:id/nodes` 的响应 */
export type SubscriptionNodesResponse = {
  subscription: { id: string; name: string };
  nodeCount: number;
  truncated: boolean;
  sources: Array<{ id: string; name: string; nodeCount: number; missingSnapshot: boolean }>;
  nodes: CanvasNodeSummary[];
};

export type ProtocolCount = { type: string; count: number };

export type DashboardSourceStat = {
  sourceId: string;
  name: string;
  kind: SourceKind;
  enabled: boolean;
  refreshEnabled?: boolean;
  nodeCount: number;
  rawNodeCount?: number;
  excludedCount?: number;
  infoNodeCount?: number;
  renamedCount: number;
  fetchedAt: string | null;
  ok: boolean | null;
  error?: string;
  protocols: ProtocolCount[];
};

export type DashboardLastRun = {
  at: string;
  trigger: "cron" | "manual";
  durationMs: number;
  sourceOk: number;
  sourceFailed: number;
  subscriptionOk: number;
  subscriptionFailed: number;
};

export type DashboardWarning = {
  level: "warning" | "error";
  message: string;
};

export type DashboardStats = {
  generatedAt: string;
  sources: { total: number; enabled: number; remote: number; manual: number };
  subscriptions: { total: number; allSources: number; scoped: number };
  nodes: { total: number; rawTotal?: number; excluded?: number; info?: number; renamed: number; protocols: ProtocolCount[] };
  sourceStats: DashboardSourceStat[];
  lastRun: DashboardLastRun | null;
  warnings: DashboardWarning[];
};

/** 链式代理逐条解析结果（对应 core 的 ProxyChainStatus） */
export type ConfigPreviewChain = {
  id: string;
  name: string;
  exitGroupName: string;
  relayGroupName: string;
  relayCount: number;
  landingCount: number;
  status:
    | "ok"
    | "empty-relay"
    | "empty-landing"
    | "missing-refs"
    | "disabled"
    | "name-conflict"
    | "invalid";
  /** 是否真的会写进配置 */
  active: boolean;
  /** 解析不到的节点引用数（源被删/停用或节点已不存在） */
  missingRefs: number;
  error?: string;
  /** 不影响生成的提醒，例如引用的节点内容变化后已按名称重新匹配 */
  warning?: string;
};

/** 用草稿配置试生成的结果（对应 worker/src/pipeline.ts 的 ConfigPreview） */
export type ConfigPreview = {
  sourceCount: number;
  snapshotCount: number;
  nodeCount: number;
  proxyGroupCount: number;
  ruleProviderCount: number;
  /** 每条链的匹配数量与「为什么没生成」 */
  chains: ConfigPreviewChain[];
  rules: string[];
};

/** 管理页顶部导航的页面 id */
export type PageId = "dashboard" | "sources" | "subscriptions" | "status" | "config";
