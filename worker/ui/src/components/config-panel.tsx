import * as React from "react";
import {
  ArrowLeft,
  Check,
  CircleCheck,
  Copy,
  Ellipsis,
  LoaderCircle,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { ActionMenu, ActionMenuItem } from "@subboost/ui/components/ui/action-menu";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { Icon } from "@subboost/ui/components/ui/icon";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@subboost/ui/components/ui/select";
import { useToast } from "@subboost/ui/components/ui/toaster";
import { copyTextToClipboard } from "@subboost/ui/lib/clipboard";
import { cn } from "@subboost/ui/lib/utils";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import { readChains } from "../lib/chain-editor";
import { isConfigChanged, reconcileWithBaseline, type ConfigRecord } from "../lib/rule-editor";
import type { AdvancedSubTab, ConfigSection } from "../lib/routes";
import type {
  AppState,
  ConfigPreview,
  SourceDto,
  SourceNodesResponse,
  SubscriptionDto,
  SubscriptionMonitorNodesResponse,
  SubscriptionNodesResponse,
} from "../lib/types";
import { ConfigAdvancedSection } from "./config-advanced-section";
import { ConfigChainsSection } from "./config-chains-section";
import { ConfigGroupsSection } from "./config-groups-section";
import { ConfigNodesSection } from "./config-nodes-section";
import { ConfigRulesSection } from "./config-rules-section";
import { ConfigSourcesSection, type SubscriptionMetaDraft } from "./config-sources-section";
import type { SubscriptionUpdatePatch } from "./subscriptions-panel";

const SubscriptionShareDialog = React.lazy(() =>
  import("./subscription-share-dialog").then((m) => ({ default: m.SubscriptionShareDialog }))
);

const CONFIG_TARGET_STORAGE_KEY = "subboost-config-subscription-id";
const BUILTIN_DEFAULT_CONFIG: ConfigRecord = buildDefaultUserConfig("standard") as unknown as ConfigRecord;

function readRememberedSubscriptionId(): string {
  try {
    return typeof window !== "undefined" ? window.localStorage.getItem(CONFIG_TARGET_STORAGE_KEY) ?? "" : "";
  } catch {
    return "";
  }
}

function saveRememberedSubscriptionId(id: string): void {
  try {
    if (typeof window === "undefined") return;
    if (id) window.localStorage.setItem(CONFIG_TARGET_STORAGE_KEY, id);
    else window.localStorage.removeItem(CONFIG_TARGET_STORAGE_KEY);
  } catch {
    // 隐私模式或存储受限时忽略记忆写入
  }
}

export type ConfigPanelProps = {
  state: AppState;
  section: ConfigSection;
  /** 高级配置初始子视图（兼容旧 `#/config/base` 与 `#/config/json` 路由） */
  initialAdvancedSubTab?: AdvancedSubTab;
  /** 正在编辑哪条订阅；缺省时自动定位到上次编辑或第一条订阅 */
  subscriptionId?: string;
  onSectionChange: (section: ConfigSection) => void;
  /** 切换正在编辑的订阅 */
  onTargetChange?: (subscriptionId: string) => void;
  /** 返回订阅列表页 */
  onNavigateSubscriptions?: () => void;
  /** 保存订阅基础信息与绑定源 */
  onUpdateSubscription?: (id: string, patch: SubscriptionUpdatePatch) => Promise<void>;
  /** 读取该订阅可勾选的监控节点 */
  onLoadMonitorNodes?: (subscriptionId: string) => Promise<SubscriptionMonitorNodesResponse>;
  /** 分享弹窗短链操作 */
  onCreateShortLink?: (id: string) => Promise<void>;
  onRevokeShortLink?: (id: string) => Promise<void>;
  onRotateShortLink?: (id: string) => Promise<void>;
  /** 保存某条订阅独立的输出配置 */
  onSaveSubscription: (subscriptionId: string, config: Record<string, unknown>) => Promise<void>;
  /** 将某条订阅的输出配置恢复为内置默认值 */
  onResetSubscription: (subscriptionId: string) => Promise<void>;
  /** 用草稿按该订阅的节点范围试生成（只读、不抓上游） */
  onPreview?: (config: Record<string, unknown>, subscriptionId: string) => Promise<ConfigPreview>;
  /** 有未保存的修改时通知上层，用于离开页面前确认 */
  onDirtyChange?: (dirty: boolean) => void;
  /** 读取某个源的节点：链式代理与代理组成员预览用 */
  onLoadNodes?: (sourceId: string) => Promise<SourceNodesResponse>;
  /** 读取某条订阅合并后的节点：节点排序画布用 */
  onLoadSubscriptionNodes?: (
    subscriptionId: string,
    options?: { order?: "saved" | "source" }
  ) => Promise<SubscriptionNodesResponse>;
};

const SECTION_OPTIONS: Array<{ id: ConfigSection; label: string }> = [
  { id: "sources", label: "绑定源" },
  { id: "groups", label: "策略组" },
  { id: "rules", label: "分流规则" },
  { id: "nodes", label: "节点管理" },
  { id: "chains", label: "链式代理" },
  { id: "advanced", label: "高级配置" },
];

const SECTION_LABELS: Record<ConfigSection, string> = {
  sources: "绑定源",
  groups: "策略组",
  rules: "分流规则",
  nodes: "节点管理",
  chains: "链式代理",
  advanced: "高级配置",
};

const PREVIEW_DEBOUNCE_MS = 600;
const PREVIEW_TIMEOUT_MS = 10_000;

function formatClockTime(date: Date): string {
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

type PreviewState =
  | { status: "idle" }
  | { status: "loading"; data?: ConfigPreview }
  | { status: "ready"; data: ConfigPreview }
  | { status: "error"; message: string };

function prettyJson(config: ConfigRecord): string {
  return JSON.stringify(config, null, 2);
}

function parseJsonDraft(text: string): { ok: true; config: ConfigRecord } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `JSON 语法错误：${err instanceof Error ? err.message : "无法解析"}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "配置必须是一个 JSON 对象" };
  }
  return { ok: true, config: parsed as ConfigRecord };
}

function splitBoundSourceIds(
  sourceIds: string[],
  knownIds: Set<string>
): { selected: string[]; danglingCount: number } {
  const selected: string[] = [];
  let danglingCount = 0;
  for (const id of sourceIds) {
    if (knownIds.has(id)) selected.push(id);
    else danglingCount += 1;
  }
  return { selected, danglingCount };
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function buildMetaBaseline(
  subscription: SubscriptionDto,
  knownSourceIds: Set<string>,
  normalizedMonitorSelected?: string[]
): SubscriptionMetaDraft {
  const { selected } = splitBoundSourceIds(subscription.sourceIds, knownSourceIds);
  return {
    name: subscription.name,
    sourceMode: subscription.sourceMode,
    sourceIds: subscription.sourceMode === "all" ? [] : selected,
    monitorNodeIds: normalizedMonitorSelected ?? subscription.monitorNodeIds ?? [],
  };
}

function isMetaChanged(draft: SubscriptionMetaDraft, baseline: SubscriptionMetaDraft): boolean {
  if (draft.name.trim() !== baseline.name.trim()) return true;
  if (draft.sourceMode !== baseline.sourceMode) return true;
  if (draft.sourceMode === "explicit" && !sameStringArray(draft.sourceIds, baseline.sourceIds)) {
    return true;
  }
  if (!sameStringArray(draft.monitorNodeIds, baseline.monitorNodeIds)) return true;
  return false;
}

export function ConfigPanel(props: ConfigPanelProps) {
  const { state, subscriptionId = "", onTargetChange, onNavigateSubscriptions } = props;
  const subscription = React.useMemo(() => {
    if (state.subscriptions.length === 0) return null;
    if (subscriptionId) {
      const exact = state.subscriptions.find((item) => item.id === subscriptionId);
      if (exact) return exact;
    }
    const remembered = readRememberedSubscriptionId();
    if (remembered) {
      const found = state.subscriptions.find((item) => item.id === remembered);
      if (found) return found;
    }
    return state.subscriptions[0];
  }, [state.subscriptions, subscriptionId]);

  React.useEffect(() => {
    if (subscription) saveRememberedSubscriptionId(subscription.id);
    if (subscriptionId && subscription && subscription.id !== subscriptionId) {
      onTargetChange?.(subscription.id);
    } else if (subscriptionId && !subscription) {
      onTargetChange?.("");
    }
  }, [subscriptionId, subscription, onTargetChange]);

  if (!subscription) {
    return (
      <Card>
        <CardHeader className="space-y-1">
          <CardTitle>订阅工作台</CardTitle>
          <p className="text-xs text-fg-45">每条订阅维护各自独立的绑定源、策略组、分流规则、节点管理与基础配置。</p>
        </CardHeader>
        <CardContent>
          <EmptyState icon={<Icon icon={Settings} size="xl" />}>
            <div className="space-y-3">
              <p>还没有订阅。请先创建一条订阅，再进入工作台进行配置。</p>
              {onNavigateSubscriptions ? (
                <Button variant="secondary" size="sm" onClick={onNavigateSubscriptions}>
                  前往订阅列表
                </Button>
              ) : null}
            </div>
          </EmptyState>
        </CardContent>
      </Card>
    );
  }

  return <ConfigEditor key={subscription.id} {...props} subscription={subscription} />;
}

function ConfigEditor({
  state,
  section,
  initialAdvancedSubTab = "base",
  subscription,
  onSectionChange,
  onTargetChange,
  onNavigateSubscriptions,
  onUpdateSubscription,
  onLoadMonitorNodes,
  onCreateShortLink,
  onRevokeShortLink,
  onRotateShortLink,
  onSaveSubscription,
  onResetSubscription,
  onPreview,
  onDirtyChange,
  onLoadNodes,
  onLoadSubscriptionNodes,
}: ConfigPanelProps & { subscription: SubscriptionDto }) {
  const { toast } = useToast();
  const knownSourceIds = React.useMemo(
    () => new Set(state.sources.map((source) => source.id)),
    [state.sources]
  );

  const baseline: ConfigRecord = subscription.config;
  const [draft, setDraft] = React.useState<ConfigRecord>(baseline);
  const [jsonText, setJsonText] = React.useState(() => prettyJson(baseline));
  const [jsonError, setJsonError] = React.useState<string | null>(null);
  const [sectionNotice, setSectionNotice] = React.useState("");
  const [advancedSubTab, setAdvancedSubTab] = React.useState<AdvancedSubTab>(initialAdvancedSubTab);

  // 基础信息与绑定源草稿
  const [monitorNodeOptions, setMonitorNodeOptions] = React.useState<
    SubscriptionMonitorNodesResponse["nodes"]
  >([]);
  const [monitorNodesLoading, setMonitorNodesLoading] = React.useState(false);
  const [normalizedMonitorSelected, setNormalizedMonitorSelected] = React.useState<string[] | undefined>(
    undefined
  );
  const metaBaseline = React.useMemo(
    () => buildMetaBaseline(subscription, knownSourceIds, normalizedMonitorSelected),
    [subscription, knownSourceIds, normalizedMonitorSelected]
  );
  const [metaDraft, setMetaDraft] = React.useState<SubscriptionMetaDraft>(metaBaseline);
  const [metaNameError, setMetaNameError] = React.useState<string | null>(null);

  const [saving, setSaving] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);
  const [lastSavedAt, setLastSavedAt] = React.useState<Date | null>(null);
  const [preview, setPreview] = React.useState<PreviewState>({ status: "idle" });
  const [previewRetryNonce, setPreviewRetryNonce] = React.useState(0);
  const [copied, setCopied] = React.useState(false);
  const [shareOpen, setShareOpen] = React.useState(false);
  const [shareMounted, setShareMounted] = React.useState(false);

  const baselineRef = React.useRef(baseline);
  const draftRef = React.useRef(draft);
  const jsonErrorRef = React.useRef(jsonError);
  const onPreviewRef = React.useRef(onPreview);
  const discardOnNextBaselineRef = React.useRef(false);
  const metaBaselineRef = React.useRef(metaBaseline);
  const metaDraftRef = React.useRef(metaDraft);

  React.useEffect(() => {
    onPreviewRef.current = onPreview;
  }, [onPreview]);

  React.useEffect(() => {
    draftRef.current = draft;
    jsonErrorRef.current = jsonError;
  }, [draft, jsonError]);

  React.useEffect(() => {
    metaDraftRef.current = metaDraft;
  }, [metaDraft]);

  React.useEffect(() => {
    setAdvancedSubTab(initialAdvancedSubTab);
  }, [initialAdvancedSubTab]);

  // 同步外部配置刷新（无未保存修改时跟随最新基线）
  React.useEffect(() => {
    const previous = baselineRef.current;
    if (previous === baseline) return;
    baselineRef.current = baseline;
    const discard = discardOnNextBaselineRef.current;
    discardOnNextBaselineRef.current = false;
    if (!discard && (jsonErrorRef.current || isConfigChanged(draftRef.current, previous))) {
      return;
    }
    setDraft(baseline);
    setJsonText(prettyJson(baseline));
    setJsonError(null);
  }, [baseline]);

  // 同步外部基础信息刷新（如删源后或保存后）
  React.useEffect(() => {
    const previous = metaBaselineRef.current;
    if (
      previous.name === metaBaseline.name &&
      previous.sourceMode === metaBaseline.sourceMode &&
      sameStringArray(previous.sourceIds, metaBaseline.sourceIds) &&
      sameStringArray(previous.monitorNodeIds, metaBaseline.monitorNodeIds)
    ) {
      return;
    }
    const hadMetaChanges = isMetaChanged(metaDraftRef.current, previous);
    metaBaselineRef.current = metaBaseline;
    if (!hadMetaChanges) {
      setMetaDraft(metaBaseline);
    }
  }, [metaBaseline]);

  // 进入「绑定源」分区时拉取可勾选的监控节点
  const monitorLoadedRef = React.useRef(false);
  React.useEffect(() => {
    if (section !== "sources" || !onLoadMonitorNodes || monitorLoadedRef.current) return;
    monitorLoadedRef.current = true;
    let cancelled = false;
    setMonitorNodesLoading(true);
    onLoadMonitorNodes(subscription.id)
      .then((result) => {
        if (cancelled) return;
        setMonitorNodeOptions(result.nodes);
        setNormalizedMonitorSelected(result.selected);
        setMetaDraft((current) =>
          isMetaChanged(current, metaBaselineRef.current)
            ? current
            : { ...current, monitorNodeIds: result.selected }
        );
      })
      .catch(() => {
        if (!cancelled) setMonitorNodeOptions([]);
      })
      .finally(() => {
        if (!cancelled) setMonitorNodesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, onLoadMonitorNodes, subscription.id]);

  // 进入原始 JSON 视图时同步草稿文本
  React.useEffect(() => {
    if (section === "advanced" && advancedSubTab === "json" && !jsonErrorRef.current) {
      setJsonText(prettyJson(draftRef.current));
    }
  }, [section, advancedSubTab]);

  const activeSection: ConfigSection = jsonError ? "advanced" : section;
  React.useEffect(() => {
    if (jsonError && section !== "advanced") onSectionChange("advanced");
  }, [jsonError, section, onSectionChange]);

  const configChanged = isConfigChanged(draft, baseline);
  const metaChanged = isMetaChanged(metaDraft, metaBaseline);
  const dirty = jsonError !== null || configChanged || metaChanged;

  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const subscriptionId = subscription.id;
  const hasPreview = Boolean(onPreview);
  React.useEffect(() => {
    if (!hasPreview || jsonError) {
      setPreview({ status: "idle" });
      return;
    }
    let cancelled = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    setPreview((current) =>
      current.status === "ready" || (current.status === "loading" && current.data)
        ? { status: "loading", data: current.data }
        : { status: "loading" }
    );
    const timer = setTimeout(() => {
      const fn = onPreviewRef.current;
      if (!fn || cancelled) return;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutTimer = setTimeout(() => {
          reject(new Error("校验请求超时，请点击重试"));
        }, PREVIEW_TIMEOUT_MS);
      });
      Promise.race([fn(draft, subscriptionId), timeoutPromise]).then(
        (data) => {
          if (timeoutTimer) clearTimeout(timeoutTimer);
          if (!cancelled) setPreview({ status: "ready", data });
        },
        (err: unknown) => {
          if (timeoutTimer) clearTimeout(timeoutTimer);
          if (!cancelled) {
            setPreview({ status: "error", message: err instanceof Error ? err.message : "校验失败" });
          }
        }
      );
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
    };
  }, [draft, jsonError, hasPreview, subscriptionId, previewRetryNonce]);

  const applyVisual = React.useCallback((next: ConfigRecord) => {
    setDraft(reconcileWithBaseline(next, baselineRef.current));
  }, []);

  const replaceDraft = (next: ConfigRecord) => {
    setDraft(next);
    setJsonText(prettyJson(next));
    setJsonError(null);
    setSectionNotice("");
  };

  const handleJsonChange = (text: string) => {
    setJsonText(text);
    const result = parseJsonDraft(text);
    if (result.ok) {
      setDraft(result.config);
      setJsonError(null);
      setSectionNotice("");
    } else {
      setJsonError(result.error);
    }
  };

  const selectSection = (id: string) => {
    const next = id as ConfigSection;
    if (next === activeSection) return;
    if (next !== "advanced" && jsonError) {
      setSectionNotice("JSON 有语法错误，修正后才能切回可视化编辑。");
      return;
    }
    setSectionNotice("");
    onSectionChange(next);
  };

  const handleSwitchSubscription = async (nextId: string) => {
    if (!onTargetChange || nextId === subscription.id) return;
    if (dirty) {
      const confirmed = await confirmDialog({
        title: "放弃未保存的修改？",
        description: "当前订阅还有没保存的修改，切换后这些修改会丢失。",
        confirmText: "放弃并切换",
        cancelText: "留在当前订阅",
        variant: "warning",
      });
      if (!confirmed) return;
      onDirtyChange?.(false);
    }
    onTargetChange(nextId);
  };

  const handleSave = async () => {
    if (jsonError || saving) return;
    if (metaChanged && !metaDraft.name.trim()) {
      setMetaNameError("请填写订阅名称");
      onSectionChange("sources");
      return;
    }
    setMetaNameError(null);

    if (configChanged && preview.status === "error") {
      const confirmed = await confirmDialog({
        title: "输出校验未通过，仍要保存？",
        description: `${preview.message}\n\n保存后订阅会继续使用上一次成功生成的结果，直到配置修正。`,
        confirmText: "仍然保存",
        variant: "warning",
      });
      if (!confirmed) return;
    }

    setSaving(true);
    try {
      if (metaChanged && onUpdateSubscription) {
        const knownMonitorValues = new Set(
          monitorNodeOptions.map((node) => node.serverId ?? node.name)
        );
        const monitorNodeIds = metaDraft.monitorNodeIds.filter((value) =>
          knownMonitorValues.size === 0 ? true : knownMonitorValues.has(value)
        );
        await onUpdateSubscription(subscription.id, {
          name: metaDraft.name.trim(),
          sourceMode: metaDraft.sourceMode,
          sourceIds:
            metaDraft.sourceMode === "all"
              ? []
              : metaDraft.sourceIds.filter((id) => knownSourceIds.has(id)),
          monitorNodeIds,
        });
      }
      if (configChanged) {
        await onSaveSubscription(subscription.id, draft);
      }
      setLastSavedAt(new Date());
      toast({
        variant: "success",
        title: "已保存配置",
        description: `「${metaDraft.name.trim() || subscription.name}」下次被拉取时按最新配置生成，链接保持不变。`,
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "保存失败",
        description: err instanceof Error ? err.message : "保存失败",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = async () => {
    const confirmed = await confirmDialog({
      title: "放弃未保存的修改？",
      description: "所有未保存的修改都会恢复成上一次保存的状态。",
      confirmText: "放弃修改",
      variant: "warning",
    });
    if (!confirmed) return;
    replaceDraft(baseline);
    setMetaDraft(metaBaseline);
    setMetaNameError(null);
  };

  const handleReset = async () => {
    const confirmed = await confirmDialog({
      title: "恢复内置默认配置？",
      description: `${dirty ? "当前未保存的配置修改会被丢弃，" : ""}「${subscription.name}」的策略组、自定义规则、规则集、节点管理、链式代理与基础配置都会重置为内置默认值。此操作不可撤销。`,
      confirmText: "恢复默认",
      variant: "destructive",
    });
    if (!confirmed) return;
    setResetting(true);
    discardOnNextBaselineRef.current = true;
    try {
      await onResetSubscription(subscription.id);
      setLastSavedAt(new Date());
      toast({ variant: "success", title: "已恢复内置默认配置" });
    } catch (err) {
      discardOnNextBaselineRef.current = false;
      toast({
        variant: "destructive",
        title: "恢复默认失败",
        description: err instanceof Error ? err.message : "恢复默认失败",
      });
    } finally {
      setResetting(false);
    }
  };

  const ageCapabilities = state.capabilities?.age;
  const encryptedOnly = Boolean(ageCapabilities?.enabled && ageCapabilities?.only);

  const handleCopyLink = async () => {
    const link = encryptedOnly
      ? subscription.ageLink
      : (subscription.shortLink ?? subscription.link);
    const ok = await copyTextToClipboard(link);
    if (!ok) {
      toast({ variant: "warning", title: "复制失败", description: "请手动复制链接。" });
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const isBuiltinDefault = React.useMemo(
    () => !isConfigChanged(baseline, BUILTIN_DEFAULT_CONFIG),
    [baseline]
  );

  const subscriptionSources = React.useMemo<SourceDto[]>(() => {
    const enabled = state.sources.filter((source) => source.enabled);
    if (metaDraft.sourceMode === "all") return enabled;
    const byId = new Map(enabled.map((source) => [source.id, source]));
    return metaDraft.sourceIds
      .map((id) => byId.get(id))
      .filter((source): source is SourceDto => Boolean(source));
  }, [state.sources, metaDraft.sourceMode, metaDraft.sourceIds]);

  const { danglingCount } = React.useMemo(
    () => splitBoundSourceIds(subscription.sourceIds, knownSourceIds),
    [subscription.sourceIds, knownSourceIds]
  );

  const changeParts = [
    ...(metaChanged ? ["绑定源"] : []),
    ...(configChanged ? ["输出配置"] : []),
  ];
  const saveBarText =
    jsonError !== null
      ? "JSON 有语法错误，修正后才能保存"
      : changeParts.length > 0
        ? `有未保存的修改（${changeParts.join(" · ")}）`
        : "有未保存的修改";

  const previewChains =
    preview.status === "idle" || preview.status === "error" ? undefined : preview.data?.chains;

  const chainCount = React.useMemo(() => readChains(draft).length, [draft]);
  const sectionOptions = SECTION_OPTIONS.map((option) =>
    option.id === "chains" && chainCount > 0 ? { ...option, badge: chainCount } : option
  );

  const subStatus = state.status?.subscriptions.find((item) => item.subscriptionId === subscription.id);
  const previewNodeCount =
    preview.status === "ready" || (preview.status === "loading" && preview.data)
      ? preview.data?.nodeCount
      : undefined;
  const subSummary = [
    metaDraft.sourceMode === "all" ? "聚合全部启用源" : `绑定 ${metaDraft.sourceIds.length} 个源`,
    subStatus?.ok && typeof subStatus.nodeCount === "number"
      ? typeof previewNodeCount === "number" && previewNodeCount === subStatus.nodeCount
        ? ""
        : `历史写入 ${subStatus.nodeCount} 节点`
      : !subStatus && state.status !== null
        ? "尚未生成缓存"
        : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-4 sm:space-y-6">
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {onNavigateSubscriptions ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onNavigateSubscriptions}
                  className="-ml-2 shrink-0 text-fg-60 hover:text-fg"
                >
                  <Icon icon={ArrowLeft} />
                  订阅列表
                </Button>
              ) : null}

              {onTargetChange && state.subscriptions.length > 1 ? (
                <Select
                  value={subscription.id}
                  onValueChange={(value) => void handleSwitchSubscription(value)}
                >
                  <SelectTrigger
                    aria-label="切换订阅"
                    className="h-9 w-auto min-w-[10rem] max-w-[16rem] font-medium text-fg"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {state.subscriptions.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <CardTitle className="truncate text-base sm:text-lg">{subscription.name}</CardTitle>
              )}

              {subSummary ? (
                <span className="text-xs text-fg-45">{subSummary}</span>
              ) : null}
            </div>

            {/* 顶部展示明确的保存状态与常用分享操作；危险操作收进更多菜单 */}
            <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs",
                  saving
                    ? "border-ink/10 bg-ink/5 text-fg-60"
                    : jsonError
                      ? "border-danger-note-border bg-danger-note-bg text-danger-note-fg"
                      : dirty
                        ? "border-warning-note-border bg-warning-note-bg text-warning-note-fg"
                        : "border-ink/10 bg-ink/5 text-fg-60"
                )}
                aria-live="polite"
              >
                {saving ? (
                  <>
                    <Icon icon={LoaderCircle} size="xs" className="animate-spin" />
                    保存中…
                  </>
                ) : jsonError ? (
                  <>
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-danger-note-fg" />
                    JSON 有误
                  </>
                ) : dirty ? (
                  <>
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-warning-note-fg" />
                    有未保存修改
                  </>
                ) : lastSavedAt ? (
                  <>
                    <Icon icon={CircleCheck} size="xs" className="text-success-note-fg" />
                    <span className="tabular-nums">已保存 {formatClockTime(lastSavedAt)}</span>
                  </>
                ) : (
                  <>
                    <Icon icon={CircleCheck} size="xs" className="text-success-note-fg" />
                    已同步
                  </>
                )}
              </span>

              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleCopyLink()}
              >
                <Icon
                  icon={copied ? Check : Copy}
                  className={cn(copied && "animate-icon-pop text-success-note-fg")}
                />
                {copied ? "已复制" : "复制链接"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShareMounted(true);
                  setShareOpen(true);
                }}
              >
                <Icon icon={QrCode} />
                分享与导入
              </Button>
              <ActionMenu
                label="工作台更多操作"
                trigger={({ ref, open: menuOpen, menuId, onClick }) => (
                  <IconButton
                    ref={ref}
                    label="更多操作"
                    variant="ghost"
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    aria-controls={menuOpen ? menuId : undefined}
                    onClick={onClick}
                    className="h-8 w-8 rounded-lg"
                  >
                    <Icon icon={Ellipsis} />
                  </IconButton>
                )}
              >
                <ActionMenuItem
                  tone="danger"
                  disabled={saving || resetting || (isBuiltinDefault && !configChanged)}
                  onSelect={() => void handleReset()}
                >
                  <Icon icon={RotateCcw} size="sm" />
                  恢复内置默认
                </ActionMenuItem>
              </ActionMenu>
            </div>
          </div>

          <div className="flex flex-col gap-3 border-t border-ink/10 pt-3 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
            {/* 窄屏横向滑动胶囊条，不折成多行占屏 */}
            <div className="min-w-0 overflow-x-auto pb-0.5">
              <SegmentedControl
                label="订阅工作台分区"
                layoutGroupId="config-sections"
                options={sectionOptions}
                activeId={activeSection}
                onSelect={selectSection}
                className="w-max"
                optionClassName="px-3 py-1.5 text-xs sm:text-sm"
              />
            </div>
            {sectionNotice ? (
              <p className="text-xs text-danger-note-fg" role="alert">
                {sectionNotice}
              </p>
            ) : onPreview ? (
              <PreviewStatusLine
                preview={preview}
                onRetry={() => setPreviewRetryNonce((n) => n + 1)}
              />
            ) : null}
          </div>
        </CardHeader>

        <CardContent>
          <div
            key={activeSection}
            role="tabpanel"
            aria-label={SECTION_LABELS[activeSection]}
            className="animate-page-in space-y-4 sm:space-y-6"
          >
            {activeSection === "sources" ? (
              <ConfigSourcesSection
                draft={metaDraft}
                sources={state.sources}
                danglingCount={danglingCount}
                monitorNodeOptions={monitorNodeOptions}
                monitorNodesLoading={monitorNodesLoading}
                nameError={metaNameError}
                onChange={(next) => {
                  setMetaDraft(next);
                  if (metaNameError && next.name.trim()) setMetaNameError(null);
                }}
              />
            ) : null}

            {activeSection === "groups" ? (
              <ConfigGroupsSection
                config={draft}
                sources={subscriptionSources}
                onLoadNodes={onLoadNodes}
                onChange={applyVisual}
              />
            ) : null}

            {activeSection === "rules" ? (
              <ConfigRulesSection
                config={draft}
                sources={subscriptionSources}
                onLoadNodes={onLoadNodes}
                onChange={applyVisual}
              />
            ) : null}

            {activeSection === "nodes" ? (
              <ConfigNodesSection
                config={draft}
                subscription={subscription}
                onLoadSubscriptionNodes={onLoadSubscriptionNodes}
                onChange={applyVisual}
              />
            ) : null}

            {activeSection === "chains" ? (
              <ConfigChainsSection
                config={draft}
                sources={state.sources}
                previewChains={previewChains}
                onLoadNodes={onLoadNodes}
                onChange={applyVisual}
              />
            ) : null}

            {activeSection === "advanced" ? (
              <ConfigAdvancedSection
                subTab={advancedSubTab}
                onSubTabChange={setAdvancedSubTab}
                config={draft}
                jsonText={jsonText}
                jsonError={jsonError}
                previewError={preview.status === "error" ? preview.message : null}
                onChange={applyVisual}
                onJsonChange={handleJsonChange}
                onFormatJson={() => setJsonText(prettyJson(draft))}
              />
            ) : null}
          </div>
        </CardContent>
      </Card>

      {shareMounted ? (
        <React.Suspense fallback={null}>
          <SubscriptionShareDialog
            subscription={shareOpen ? subscription : null}
            onClose={() => setShareOpen(false)}
            onCreateShortLink={
              onCreateShortLink ? () => onCreateShortLink(subscription.id) : undefined
            }
            onRevokeShortLink={
              onRevokeShortLink ? () => onRevokeShortLink(subscription.id) : undefined
            }
            onRotateShortLink={
              onRotateShortLink ? () => onRotateShortLink(subscription.id) : undefined
            }
            age={state.capabilities?.age}
          />
        </React.Suspense>
      ) : null}

      {dirty ? <div aria-hidden="true" className="h-16" /> : null}

      {/* 唯一悬浮保存条：所有未保存改动统一从这里提交或放弃 */}
      {dirty ? (
        <div
          data-config-save-bar="true"
          className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 animate-fade-in px-3 pb-2 sm:bottom-0 sm:px-6 sm:pb-4"
        >
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 rounded-2xl border border-card-border bg-header px-4 py-2.5 shadow-(--popover-shadow)">
            <p className="flex items-center gap-2 text-sm text-fg-70" aria-live="polite">
              <span
                aria-hidden="true"
                className={cn(
                  "h-2 w-2 shrink-0 rounded-full",
                  jsonError ? "bg-danger-note-fg" : "bg-warning-note-fg"
                )}
              />
              <span>{saveBarText}</span>
            </p>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => void handleDiscard()} disabled={saving}>
                <Icon icon={Undo2} />
                放弃修改
              </Button>
              <LoadingButton
                size="sm"
                onClick={() => void handleSave()}
                loading={saving}
                loadingLabel="保存中…"
                disabled={jsonError !== null || resetting}
              >
                <Icon icon={Save} />
                保存配置
              </LoadingButton>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PreviewStatusLine({
  preview,
  onRetry,
}: {
  preview: PreviewState;
  onRetry?: () => void;
}) {
  if (preview.status === "idle") return null;
  if (preview.status === "error") {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-danger-note-fg" role="alert">
        <span className="inline-flex items-start gap-1.5">
          <Icon icon={TriangleAlert} size="sm" className="mt-px shrink-0" />
          <span>输出校验未通过：{preview.message}</span>
        </span>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-fg-80 transition-colors hover:bg-ink/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <Icon icon={RefreshCw} size="xs" />
            重试
          </button>
        ) : null}
      </div>
    );
  }

  const loading = preview.status === "loading";
  const data = preview.data;
  return (
    <p
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-fg-45 lg:justify-end"
      role="status"
    >
      <Icon
        icon={loading ? LoaderCircle : CircleCheck}
        size="sm"
        className={loading ? "animate-spin" : "animate-icon-pop text-success-note-fg"}
      />
      <span className="font-medium text-fg-70">
        {loading ? (data ? "正在重新校验…" : "正在按草稿校验…") : "输出校验通过"}
      </span>
      {data ? (
        <span
          className="tabular-nums"
          title={`基于当前快照试生成（含 ${data.ruleProviderCount} 个规则集），不抓取上游，也不写缓存`}
        >
          {`· ${data.nodeCount} 个节点 · ${data.proxyGroupCount} 策略组 · ${data.rules.length} 规则`}
        </span>
      ) : null}
    </p>
  );
}
