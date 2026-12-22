import * as React from "react";
import {
  Boxes,
  Check,
  CircleAlert,
  CircleCheck,
  Ellipsis,
  Eye,
  EyeOff,
  LoaderCircle,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { ActionMenu, ActionMenuItem, ActionMenuSeparator } from "@subboost/ui/components/ui/action-menu";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@subboost/ui/components/ui/drawer";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { Icon } from "@subboost/ui/components/ui/icon";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@subboost/ui/components/ui/select";
import { SortableHandle, SortableItem, SortableList } from "@subboost/ui/components/ui/sortable-list";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { Textarea } from "@subboost/ui/components/ui/textarea";
import { useToast } from "@subboost/ui/components/ui/toaster";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import { cn } from "@subboost/ui/lib/utils";
import {
  DEFAULT_NODE_NAME_FILTER_CONFIG,
  validateNodeNameFilterConfig,
  type NodeNameFilterConfig,
} from "@subboost/core/subscription/node-name-filter";
import {
  CHALLENGE_SOLVER_LABELS,
  previewFlowerCloudProductUrl,
  resolveChallengeSolverChoice,
  validateChallengeSolverEndpoint,
  type ChallengeSolverChoice,
} from "../lib/flowercloud";
import { describeSourceErrorHint, formatRelativeTime, maskSensitiveUrl } from "../lib/format";
import type {
  AppState,
  MonitorServerPreview,
  MonitorServersResponse,
  NodeRenames,
  NodeSummary,
  ParseNodesResponse,
  SourceDto,
  SourceInput,
  SourceKind,
  SourceNodesResponse,
} from "../lib/types";
import { NodeNameTemplateEditor } from "./node-name-template-editor";
import { NodeRenameEditor } from "./node-rename-editor";
import { SourceNodeFilterEditor, normalizeSourceFilterDraft } from "./source-node-filter-editor";

export type SourceFilterKey = "all" | "remote" | "manual" | "monitor" | "failed";
type DrawerTab = "connection" | "nodes";

export type SourcesPanelProps = {
  state: AppState;
  onSave: (sources: SourceInput[]) => Promise<void>;
  onReorder?: (ids: string[]) => Promise<void>;
  /** 单独刷新某个数据源 */
  onRefreshSource?: (sourceId: string) => Promise<void>;
  /** 当前正在单源刷新的源 id */
  refreshingSourceId?: string | null;
  /** 全局或其他任务正在刷新 */
  refreshDisabled?: boolean;
  /** 外部导航带来的初始筛选（如概览告警跳转） */
  initialFilter?: SourceFilterKey;
  /** 外部导航带来的初始编辑目标源 id */
  initialEditSourceId?: string | null;
  /** 消费完外部定位参数后的回调 */
  onConsumeInitialIntent?: () => void;
  /** 解析手动节点文本，返回节点名称与协议 */
  onParseNodes?: (text: string) => Promise<ParseNodesResponse>;
  /** 读取某个源当前解析出的节点，用于筛选预览与改名 */
  onLoadNodes?: (sourceId: string, options?: { raw?: boolean }) => Promise<SourceNodesResponse>;
  /** 拉取监控实例的服务器列表，供勾选白名单 */
  onPreviewMonitorServers?: (input: {
    baseUrl: string;
    appPassword?: string;
  }) => Promise<MonitorServersResponse>;
};

type Draft = {
  id?: string;
  name: string;
  kind: SourceKind;
  url: string;
  manualText: string;
  monitorBaseUrl: string;
  monitorAppPassword: string;
  monitorServerIds: string;
  userAgent: string;
  enabled: boolean;
  refreshEnabled: boolean;
  activation: {
    enabled: boolean;
    productUrl: string;
    username: string;
    solver: ChallengeSolverChoice;
    flaresolverrUrl: string;
    byparrUrl: string;
    fetcherUrl: string;
    password: string;
    hasPassword: boolean;
  };
  nodeRenames: NodeRenames;
  nodeNameTemplate: string;
  nodeNameFilter: NodeNameFilterConfig;
};

/** 当前选中的认证处理服务对应的地址输入框内容，选了直连时为空。 */
function draftSolverUrl(activation: Draft["activation"]): string {
  if (activation.solver === "flaresolverr") return activation.flaresolverrUrl;
  if (activation.solver === "byparr") return activation.byparrUrl;
  if (activation.solver === "flowercloud-fetcher") return activation.fetcherUrl;
  return "";
}

type ParseState = {
  status: "idle" | "loading" | "ready" | "error";
  nodes: NodeSummary[];
  errors: string[];
  message?: string;
};

const EMPTY_PARSE: ParseState = { status: "idle", nodes: [], errors: [] };
const PARSE_DEBOUNCE_MS = 450;

function emptyDraft(): Draft {
  return {
    name: "",
    kind: "remote",
    url: "",
    manualText: "",
    monitorBaseUrl: "",
    monitorAppPassword: "",
    monitorServerIds: "",
    userAgent: "",
    enabled: true,
    refreshEnabled: true,
    activation: {
      enabled: false,
      productUrl: "",
      username: "",
      solver: "direct",
      flaresolverrUrl: "",
      byparrUrl: "",
      fetcherUrl: "",
      password: "",
      hasPassword: false,
    },
    nodeRenames: {},
    nodeNameTemplate: "",
    nodeNameFilter: normalizeSourceFilterDraft(DEFAULT_NODE_NAME_FILTER_CONFIG),
  };
}

function toDraft(source: SourceDto): Draft {
  return {
    id: source.id,
    name: source.name,
    kind: source.kind,
    url: source.url ?? "",
    manualText: source.manualText ?? "",
    monitorBaseUrl: source.monitorConfig?.baseUrl ?? "",
    monitorAppPassword: source.monitorConfig?.appPassword ?? "",
    monitorServerIds: (source.monitorConfig?.serverIds ?? []).join(", "),
    userAgent: source.userAgent ?? "",
    enabled: source.enabled,
    refreshEnabled: source.refreshEnabled ?? source.enabled,
    activation: {
      enabled: source.activation?.enabled ?? false,
      productUrl: source.activation?.productUrl ?? "",
      username: source.activation?.username ?? "",
      solver: resolveChallengeSolverChoice(source.activation),
      flaresolverrUrl: source.activation?.flaresolverrUrl ?? "",
      byparrUrl: source.activation?.byparrUrl ?? "",
      fetcherUrl: source.activation?.fetcherUrl ?? "",
      password: "",
      hasPassword: source.activation?.hasPassword ?? false,
    },
    nodeRenames: { ...(source.nodeRenames ?? {}) },
    nodeNameTemplate: source.nodeNameTemplate ?? "",
    nodeNameFilter: normalizeSourceFilterDraft(source.nodeNameFilter),
  };
}

function parseServerIdsInput(value: string): string[] {
  return value
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function toInput(source: SourceDto): SourceInput {
  return {
    id: source.id,
    name: source.name,
    kind: source.kind,
    ...(source.kind === "remote" ? { url: source.url } : {}),
    ...(source.kind === "manual" ? { manualText: source.manualText } : {}),
    ...(source.kind === "monitor" && source.monitorConfig
      ? { monitorConfig: source.monitorConfig }
      : {}),
    enabled: source.enabled,
    ...(typeof source.refreshEnabled === "boolean" ? { refreshEnabled: source.refreshEnabled } : {}),
    ...(source.userAgent ? { userAgent: source.userAgent } : {}),
    ...(source.kind === "remote" && source.activation
      ? {
          activation: {
            enabled: source.activation.enabled,
            productUrl: source.activation.productUrl,
            username: source.activation.username,
            ...(source.activation.flaresolverrUrl
              ? { flaresolverrUrl: source.activation.flaresolverrUrl }
              : {}),
            ...(source.activation.byparrUrl ? { byparrUrl: source.activation.byparrUrl } : {}),
            ...(source.activation.fetcherUrl ? { fetcherUrl: source.activation.fetcherUrl } : {}),
          },
        }
      : {}),
    ...(source.nodeRenames && Object.keys(source.nodeRenames).length > 0
      ? { nodeRenames: source.nodeRenames }
      : {}),
    ...(source.nodeNameTemplate ? { nodeNameTemplate: source.nodeNameTemplate } : {}),
    ...(source.nodeNameFilter ? { nodeNameFilter: source.nodeNameFilter } : {}),
  };
}

function sourceKindLabel(kind: SourceKind): string {
  return kind === "remote" ? "远程" : kind === "monitor" ? "监控" : "手动";
}

export function SourcesPanel({
  state,
  onSave,
  onReorder,
  onRefreshSource,
  refreshingSourceId = null,
  refreshDisabled = false,
  initialFilter,
  initialEditSourceId,
  onConsumeInitialIntent,
  onParseNodes,
  onLoadNodes,
  onPreviewMonitorServers,
}: SourcesPanelProps) {
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [drawerTab, setDrawerTab] = React.useState<DrawerTab>("connection");
  const [draft, setDraft] = React.useState<Draft>(emptyDraft());
  const [initialDraftSnapshot, setInitialDraftSnapshot] = React.useState<string>("");
  const initialRenamesRef = React.useRef<string>("{}");
  const [urlRevealed, setUrlRevealed] = React.useState(false);
  const [editingIndex, setEditingIndex] = React.useState<number | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const [parse, setParse] = React.useState<ParseState>(EMPTY_PARSE);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<SourceFilterKey>(initialFilter ?? "all");

  const [rawNodesState, setRawNodesState] = React.useState<{
    loading: boolean;
    nodes: NodeSummary[];
    error: string;
  }>({ loading: false, nodes: [], error: "" });

  const [filteredNodesState, setFilteredNodesState] = React.useState<{
    loading: boolean;
    data: SourceNodesResponse | null;
    error: string;
  }>({ loading: false, data: null, error: "" });

  const [monitorPreview, setMonitorPreview] = React.useState<{
    status: "idle" | "loading" | "ready" | "error";
    servers: MonitorServerPreview[];
    message: string;
  }>({ status: "idle", servers: [], message: "" });

  const statusBySource = React.useMemo(
    () => new Map((state.status?.sources ?? []).map((item) => [item.sourceId, item])),
    [state.status]
  );

  const openDrawerForSource = React.useCallback(
    (source: SourceDto, tab: DrawerTab) => {
      const nextDraft = toDraft(source);
      setDraft(nextDraft);
      setInitialDraftSnapshot(JSON.stringify(nextDraft));
      initialRenamesRef.current = JSON.stringify(nextDraft.nodeRenames);
      setUrlRevealed(false);
      setEditingIndex(state.sources.findIndex((item) => item.id === source.id));
      setDrawerTab(tab);
      setError("");
      setParse(EMPTY_PARSE);
      setMonitorPreview({ status: "idle", servers: [], message: "" });
      setOpen(true);
    },
    [state.sources]
  );

  // 消费来自「概览」告警跳转的初始筛选与编辑目标
  React.useEffect(() => {
    if (!initialFilter && !initialEditSourceId) return;
    if (initialFilter) setFilter(initialFilter);
    if (initialEditSourceId) {
      const target = state.sources.find((item) => item.id === initialEditSourceId);
      if (target) openDrawerForSource(target, "connection");
    }
    onConsumeInitialIntent?.();
  }, [initialFilter, initialEditSourceId, state.sources, openDrawerForSource, onConsumeInitialIntent]);

  // 手动节点文本变化时做防抖解析，供基础连接提示与节点治理共用
  React.useEffect(() => {
    if (!open || draft.kind !== "manual" || !onParseNodes) {
      setParse(EMPTY_PARSE);
      return;
    }
    const text = draft.manualText;
    if (!text.trim()) {
      setParse({ status: "ready", nodes: [], errors: [] });
      return;
    }

    let cancelled = false;
    setParse((current) => ({ ...current, status: "loading" }));
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const result = await onParseNodes(text);
          if (cancelled) return;
          setParse({ status: "ready", nodes: result.nodes, errors: result.errors });
        } catch (err) {
          if (cancelled) return;
          setParse({
            status: "error",
            nodes: [],
            errors: [],
            message: err instanceof Error ? err.message : "解析失败",
          });
        }
      })().catch(() => {});
    }, PARSE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, draft.kind, draft.manualText, onParseNodes]);

  // 已保存的源在打开「节点治理」时按需拉取原始节点与当前快照节点
  React.useEffect(() => {
    if (!open || !draft.id || !onLoadNodes || drawerTab !== "nodes") {
      return;
    }
    let cancelled = false;

    if (draft.kind === "remote") {
      setRawNodesState({ loading: true, nodes: [], error: "" });
      onLoadNodes(draft.id, { raw: true }).then(
        (data) => {
          if (!cancelled) setRawNodesState({ loading: false, nodes: data.nodes, error: "" });
        },
        (err: unknown) => {
          if (!cancelled) {
            setRawNodesState({
              loading: false,
              nodes: [],
              error: err instanceof Error ? err.message : "加载节点失败",
            });
          }
        }
      );
    } else {
      setRawNodesState({ loading: false, nodes: [], error: "" });
    }

    if (draft.kind !== "manual") {
      setFilteredNodesState({ loading: true, data: null, error: "" });
      onLoadNodes(draft.id).then(
        (data) => {
          if (!cancelled) {
            setFilteredNodesState({ loading: false, data, error: "" });
            const canonicalRenames = data.source.nodeRenames ?? {};
            const canonicalJson = JSON.stringify(canonicalRenames);
            if (canonicalJson !== initialRenamesRef.current) {
              setDraft((current) => {
                if (current.id !== data.source.id) return current;
                if (JSON.stringify(current.nodeRenames) !== initialRenamesRef.current) return current;
                return { ...current, nodeRenames: { ...canonicalRenames } };
              });
            }
          }
        },
        (err: unknown) => {
          if (!cancelled) {
            setFilteredNodesState({
              loading: false,
              data: null,
              error: err instanceof Error ? err.message : "加载节点失败",
            });
          }
        }
      );
    } else {
      setFilteredNodesState({ loading: false, data: null, error: "" });
    }

    return () => {
      cancelled = true;
    };
  }, [open, draft.id, draft.kind, drawerTab, onLoadNodes]);

  const openCreate = () => {
    const nextDraft = emptyDraft();
    setDraft(nextDraft);
    setInitialDraftSnapshot(JSON.stringify(nextDraft));
    initialRenamesRef.current = JSON.stringify(nextDraft.nodeRenames);
    setUrlRevealed(true);
    setEditingIndex(null);
    setDrawerTab("connection");
    setError("");
    setParse(EMPTY_PARSE);
    setRawNodesState({ loading: false, nodes: [], error: "" });
    setFilteredNodesState({ loading: false, data: null, error: "" });
    setMonitorPreview({ status: "idle", servers: [], message: "" });
    setOpen(true);
  };

  const handleLoadMonitorServers = async () => {
    if (!onPreviewMonitorServers) return;
    const baseUrl = draft.monitorBaseUrl.trim();
    if (!baseUrl) {
      setMonitorPreview({ status: "error", servers: [], message: "先填监控地址" });
      return;
    }
    setMonitorPreview({ status: "loading", servers: [], message: "" });
    try {
      const result = await onPreviewMonitorServers({
        baseUrl,
        ...(draft.monitorAppPassword.trim() ? { appPassword: draft.monitorAppPassword.trim() } : {}),
      });
      const servers = result.servers.filter((item) => item.id);
      setMonitorPreview({
        status: "ready",
        servers,
        message: servers.length === 0 ? "该实例没有服务器" : "",
      });
    } catch (err) {
      setMonitorPreview({
        status: "error",
        servers: [],
        message: err instanceof Error ? err.message : "拉取失败",
      });
    }
  };

  const toggleMonitorServer = (id: string, checked: boolean) => {
    const current = parseServerIdsInput(draft.monitorServerIds);
    const next = checked
      ? current.includes(id)
        ? current
        : [...current, id]
      : current.filter((item) => item !== id);
    setDraft({ ...draft, monitorServerIds: next.join(", ") });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!draft.name.trim()) {
      setError("请填写源名称");
      setDrawerTab("connection");
      return;
    }
    if (draft.kind === "remote" && !draft.url.trim()) {
      setError("请填写订阅 URL");
      setDrawerTab("connection");
      return;
    }
    if (draft.kind === "manual" && !draft.manualText.trim()) {
      setError("请填写节点文本");
      setDrawerTab("connection");
      return;
    }
    const monitorBaseUrl = draft.monitorBaseUrl.trim();
    if (draft.kind === "monitor") {
      if (!monitorBaseUrl) {
        setError("请填写监控地址");
        setDrawerTab("connection");
        return;
      }
      if (!/^https?:\/\/\S+$/i.test(monitorBaseUrl)) {
        setError("监控地址必须是 http:// 或 https:// 开头的完整地址");
        setDrawerTab("connection");
        return;
      }
    }

    const filterValidation = validateNodeNameFilterConfig(draft.nodeNameFilter);
    if (!filterValidation.ok) {
      const first = filterValidation.errors[0];
      setError(`节点筛选正则有误：${first?.message ?? "请检查格式"}`);
      setDrawerTab("nodes");
      return;
    }

    let activation: SourceInput["activation"];
    if (draft.kind === "remote") {
      const act = draft.activation;
      const solverUrl = draftSolverUrl(act);
      const hasAnyValue =
        act.enabled ||
        act.productUrl.trim().length > 0 ||
        act.username.trim().length > 0 ||
        solverUrl.trim().length > 0 ||
        act.password.length > 0;
      if (act.enabled) {
        const parsedProduct = previewFlowerCloudProductUrl(act.productUrl);
        if (!parsedProduct.ok) {
          setError(parsedProduct.reason);
          setDrawerTab("connection");
          return;
        }
        if (!act.username.trim()) {
          setError("请填写花云登录邮箱");
          setDrawerTab("connection");
          return;
        }
        if (!act.password && !act.hasPassword) {
          setError("首次启用花云自动激活必须填写登录密码");
          setDrawerTab("connection");
          return;
        }
        if (act.solver !== "direct") {
          const endpointCheck = validateChallengeSolverEndpoint(solverUrl, CHALLENGE_SOLVER_LABELS[act.solver]);
          if (!endpointCheck.ok) {
            setError(endpointCheck.reason);
            setDrawerTab("connection");
            return;
          }
        }
      }
      if (hasAnyValue) {
        activation = {
          enabled: act.enabled,
          productUrl: act.productUrl.trim(),
          username: act.username.trim(),
          // 只提交当前选中的认证处理服务地址，后端不允许两个地址同时存在
          ...(act.solver === "flaresolverr" && act.flaresolverrUrl.trim()
            ? { flaresolverrUrl: act.flaresolverrUrl.trim() }
            : {}),
          ...(act.solver === "byparr" && act.byparrUrl.trim()
            ? { byparrUrl: act.byparrUrl.trim() }
            : {}),
          ...(act.solver === "flowercloud-fetcher" && act.fetcherUrl.trim()
            ? { fetcherUrl: act.fetcherUrl.trim() }
            : {}),
          ...(act.password ? { password: act.password } : {}),
        };
      }
    }

    const hasFilterRules =
      filterValidation.config.excludeRegexes.length > 0 ||
      (filterValidation.config.includeRegexes?.length ?? 0) > 0;
    const nodeNameFilter =
      filterValidation.config.enabled || hasFilterRules ? filterValidation.config : undefined;

    const cleanedRenames: NodeRenames = Object.fromEntries(
      Object.entries(draft.nodeRenames).filter(([, value]) => value.trim().length > 0)
    );
    const renames = Object.keys(cleanedRenames).length > 0 ? cleanedRenames : undefined;
    const monitorServerIds = parseServerIdsInput(draft.monitorServerIds);
    const monitorAppPassword = draft.monitorAppPassword.trim();

    const input: SourceInput = {
      ...(draft.id ? { id: draft.id } : {}),
      name: draft.name.trim(),
      kind: draft.kind,
      enabled: draft.enabled,
      refreshEnabled: draft.refreshEnabled,
      ...(draft.userAgent.trim() ? { userAgent: draft.userAgent.trim() } : {}),
      ...(activation ? { activation } : {}),
      ...(renames ? { nodeRenames: renames } : {}),
      ...(draft.nodeNameTemplate.trim() ? { nodeNameTemplate: draft.nodeNameTemplate.trim() } : {}),
      ...(nodeNameFilter && draft.kind !== "monitor" ? { nodeNameFilter } : {}),
      ...(draft.kind === "remote" ? { url: draft.url.trim() } : {}),
      ...(draft.kind === "manual" ? { manualText: draft.manualText } : {}),
      ...(draft.kind === "monitor"
        ? {
            monitorConfig: {
              baseUrl: monitorBaseUrl,
              ...(monitorAppPassword ? { appPassword: monitorAppPassword } : {}),
              ...(monitorServerIds.length > 0 ? { serverIds: monitorServerIds } : {}),
            },
          }
        : {}),
    };

    const next = state.sources.map(toInput);
    if (editingIndex === null) next.push(input);
    else next[editingIndex] = input;

    setSaving(true);
    try {
      await onSave(next);
      toast({
        variant: "success",
        title: "已保存数据源",
        description: "正在后台同步节点快照与订阅缓存。",
      });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleQuickToggle = async (source: SourceDto, field: "enabled" | "refreshEnabled") => {
    const next = state.sources.map((item) => {
      if (item.id !== source.id) return toInput(item);
      const base = toInput(item);
      if (field === "enabled") return { ...base, enabled: !item.enabled };
      const currentRefresh = item.refreshEnabled ?? item.enabled;
      return { ...base, refreshEnabled: !currentRefresh };
    });
    try {
      await onSave(next);
      toast({ variant: "success", title: "已更新数据源状态" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "更新失败",
        description: err instanceof Error ? err.message : "更新失败",
      });
    }
  };

  const handleDelete = async (source: SourceDto) => {
    const confirmed = await confirmDialog({
      title: "删除源？",
      description: `删除「${source.name}」会同时移除它的节点快照，引用它的订阅将重新生成。`,
      confirmText: "删除",
      variant: "destructive",
    });
    if (!confirmed) return;
    const next = state.sources.filter((item) => item.id !== source.id).map(toInput);
    try {
      await onSave(next);
      toast({ variant: "success", title: "已删除源" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "删除失败",
        description: err instanceof Error ? err.message : "删除失败",
      });
    }
  };

  const [reordering, setReordering] = React.useState(false);
  const [orderedIds, setOrderedIds] = React.useState<string[] | null>(null);
  const sourceIds = state.sources.map((source) => source.id);
  const sourceById = React.useMemo(
    () => new Map(state.sources.map((source) => [source.id, source])),
    [state.sources]
  );
  const visibleAllIds =
    orderedIds &&
    orderedIds.length === sourceIds.length &&
    orderedIds.every((id) => sourceIds.includes(id))
      ? orderedIds
      : sourceIds;
  const orderedSources = visibleAllIds.map((id) => sourceById.get(id)!);

  const counts = React.useMemo(() => {
    let remote = 0;
    let manual = 0;
    let monitor = 0;
    let failed = 0;
    for (const source of orderedSources) {
      if (source.kind === "remote") remote += 1;
      else if (source.kind === "manual") manual += 1;
      else monitor += 1;
      if (statusBySource.get(source.id)?.ok === false) failed += 1;
    }
    return { total: orderedSources.length, remote, manual, monitor, failed };
  }, [orderedSources, statusBySource]);

  const normalizedQuery = query.trim().toLowerCase();
  const isFiltered = filter !== "all" || normalizedQuery.length > 0;

  const filteredSources = React.useMemo(() => {
    return orderedSources.filter((source) => {
      if (filter === "failed") {
        if (statusBySource.get(source.id)?.ok !== false) return false;
      } else if (filter !== "all" && source.kind !== filter) {
        return false;
      }
      if (normalizedQuery && !source.name.toLowerCase().includes(normalizedQuery)) {
        return false;
      }
      return true;
    });
  }, [orderedSources, filter, normalizedQuery, statusBySource]);

  const groupOf = (source: { kind: string }) => (source.kind === "monitor" ? "monitor" : "normal");

  const reorder = async (ids: string[]) => {
    if (!onReorder || reordering || isFiltered) return;
    setOrderedIds(ids);
    setReordering(true);
    try {
      await onReorder(ids);
    } catch (err) {
      setOrderedIds(null);
      toast({
        variant: "destructive",
        title: "排序保存失败",
        description: err instanceof Error ? err.message : "请重试",
      });
    } finally {
      setReordering(false);
    }
  };

  const filterButtons: Array<{ id: SourceFilterKey; label: string; count: number; danger?: boolean }> = [
    { id: "all", label: "全部", count: counts.total },
    ...(counts.remote > 0 ? [{ id: "remote" as const, label: "远程", count: counts.remote }] : []),
    ...(counts.manual > 0 ? [{ id: "manual" as const, label: "手动", count: counts.manual }] : []),
    ...(counts.monitor > 0 ? [{ id: "monitor" as const, label: "监控", count: counts.monitor }] : []),
    ...(counts.failed > 0 ? [{ id: "failed" as const, label: "异常", count: counts.failed, danger: true }] : []),
  ];

  const governanceNodes = draft.kind === "manual" ? parse.nodes : (filteredNodesState.data?.nodes ?? []);
  const governanceLoading = draft.kind === "manual" ? parse.status === "loading" : filteredNodesState.loading;
  const drawerDirty = editingIndex === null || JSON.stringify(draft) !== initialDraftSnapshot;
  const editingStatus = draft.id ? statusBySource.get(draft.id) : undefined;
  const lastRunAt = state.status?.lastRunAt ?? null;
  const affectedCountBySourceId = React.useMemo(() => {
    const countsMap = new Map<string, number>();
    for (const source of state.sources) {
      let affected = 0;
      for (const sub of state.subscriptions) {
        if (sub.sourceMode === "all") {
          if (source.enabled) affected += 1;
        } else if (sub.sourceIds.includes(source.id)) {
          affected += 1;
        }
      }
      countsMap.set(source.id, affected);
    }
    return countsMap;
  }, [state.sources, state.subscriptions]);

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <CardTitle>数据源</CardTitle>
          <p className="text-xs text-fg-45">
            管理上游订阅、手动节点与监控源；拖拽左侧手柄可调整节点聚合顺序。
          </p>
        </div>
        <Button onClick={openCreate} className="w-full shrink-0 sm:w-auto">
          <Icon icon={Plus} />
          添加源
        </Button>
      </CardHeader>

      <CardContent className="space-y-4">
        {state.sources.length > 0 ? (
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative min-w-0 sm:w-64">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-35"
              >
                <Icon icon={Search} size="sm" />
              </span>
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索源名称…"
                aria-label="搜索数据源"
                className="h-9 pl-8 text-base sm:text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按类型或状态筛选数据源">
              {filterButtons.map((item) => {
                const active = filter === item.id;
                return (
                  <Button
                    key={item.id}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    aria-pressed={active}
                    onClick={() => setFilter(item.id)}
                    className="h-8 gap-1.5 px-2.5 text-xs"
                  >
                    {item.danger ? (
                      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-danger-note-fg" />
                    ) : null}
                    <span>{item.label}</span>
                    <span className="text-2xs tabular-nums text-fg-45">{item.count}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        ) : null}

        {state.sources.length === 0 ? (
          <EmptyState className="animate-fade-in-up" icon={<Icon icon={Boxes} size="xl" />}>
            还没有数据源，先添加一个上游订阅或手动节点。
          </EmptyState>
        ) : filteredSources.length === 0 ? (
          <EmptyState
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                清除筛选条件
              </Button>
            }
          >
            没有符合当前筛选条件的数据源。
          </EmptyState>
        ) : (
          <SortableList
            ids={filteredSources.map((source) => source.id)}
            onReorder={(ids) => void reorder(ids).catch(() => {})}
            labelOf={(id) => sourceById.get(id)?.name ?? id}
            disabled={reordering || !onReorder || isFiltered}
            className="space-y-2.5"
          >
            {filteredSources.map((source, index) => {
              const status = statusBySource.get(source.id);
              const renamed = Object.keys(source.nodeRenames ?? {}).length;
              const refreshOn = source.refreshEnabled ?? source.enabled;
              const isRefreshingThis = refreshingSourceId === source.id;
              const prev = index > 0 ? filteredSources[index - 1] : null;
              const showDivider = prev !== null && groupOf(prev) !== groupOf(source);

              return (
                <React.Fragment key={source.id}>
                  {showDivider ? (
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      className="flex items-center gap-3 pb-0.5 pt-1.5"
                    >
                      <span aria-hidden="true" className="h-px flex-1 bg-ink/10" />
                      <span className="shrink-0 text-2xs font-medium text-fg-45">监控源</span>
                      <span aria-hidden="true" className="h-px flex-1 bg-ink/10" />
                    </div>
                  ) : null}
                  <SortableItem
                    key={source.id}
                    id={source.id}
                    label={source.name}
                    disabled={reordering || !onReorder || isFiltered}
                  >
                    <div
                      className={cn(
                        "group flex flex-col gap-2.5 rounded-xl border bg-surface py-3 pl-9 pr-3 transition-[border-color,background-color] duration-200 sm:flex-row sm:items-center sm:gap-3 sm:pr-4",
                        status?.ok === false
                          ? "border-danger-note-border/50 hover:border-danger-note-border hover:bg-ink/[0.03]"
                          : "border-card-border hover:border-card-border-hover hover:bg-ink/[0.03]"
                      )}
                    >
                      <SortableHandle />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-fg">{source.name}</span>
                          {status?.ok === false ? <Badge variant="destructive">失败</Badge> : null}
                          {!refreshOn ? (
                            <Badge
                              variant="outline"
                              title="已关闭该源的「参与刷新」开关，定时与手动刷新会保留现有快照"
                            >
                              跳过刷新
                            </Badge>
                          ) : null}
                          {!source.enabled ? (
                            <Badge
                              variant="outline"
                              title="已关闭该源的「参与订阅」开关，节点不会输出到订阅"
                            >
                              不进订阅
                            </Badge>
                          ) : null}
                        </div>
                        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs text-fg-45">
                          <span>{sourceKindLabel(source.kind)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {typeof status?.nodeCount === "number"
                              ? `${status.nodeCount} 个节点`
                              : status?.ok === false
                                ? "上次抓取失败，暂无快照"
                                : "尚未抓取"}
                          </span>
                          {!refreshOn ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>保留既有快照（已关闭参与刷新）</span>
                            </>
                          ) : null}
                          {source.nodeNameFilter?.enabled ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>已筛选</span>
                            </>
                          ) : null}
                          {renamed > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">已改名 {renamed}</span>
                            </>
                          ) : null}
                          {source.nodeNameTemplate ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>已设命名模板</span>
                            </>
                          ) : null}
                          {source.activation?.enabled ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>自动激活</span>
                            </>
                          ) : null}
                        </p>
                        {status?.ok === false ? (
                          <div className="space-y-0.5 pt-0.5">
                            <InlineNote tone="danger" variant="plain">
                              <span>{status.error || "最近一次刷新失败"}</span>
                              {lastRunAt ? (
                                <span className="text-fg-45">{` · 失败于 ${formatRelativeTime(lastRunAt)}`}</span>
                              ) : null}
                              {(affectedCountBySourceId.get(source.id) ?? 0) > 0 ? (
                                <span className="text-fg-45">
                                  {` · 影响 ${affectedCountBySourceId.get(source.id)} 条订阅`}
                                </span>
                              ) : null}
                            </InlineNote>
                            <p className="text-2xs text-fg-45">{describeSourceErrorHint(status.error)}</p>
                          </div>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 self-end sm:self-auto">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`查看 ${source.name} 的节点`}
                          onClick={() => openDrawerForSource(source, "nodes")}
                        >
                          <Icon icon={Network} />
                          节点
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`编辑 ${source.name}`}
                          onClick={() => openDrawerForSource(source, "connection")}
                        >
                          <Icon icon={Pencil} />
                          编辑
                        </Button>
                        {onRefreshSource ? (
                          <LoadingButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            aria-label={`刷新源 ${source.name}`}
                            loading={isRefreshingThis}
                            disabled={refreshDisabled || isRefreshingThis}
                            loadingLabel="刷新中…"
                            onClick={() => void onRefreshSource(source.id)}
                          >
                            <Icon icon={RefreshCw} />
                            {status?.ok === false ? "重试" : "刷新"}
                          </LoadingButton>
                        ) : null}
                        <ActionMenu
                          label={`${source.name} 更多操作`}
                          trigger={({ ref, open: menuOpen, menuId, onClick }) => (
                            <IconButton
                              ref={ref}
                              label={`更多操作（${source.name}）`}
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
                          <ActionMenuItem onSelect={() => void handleQuickToggle(source, "enabled")}>
                            <span>{source.enabled ? "移出订阅（不进订阅）" : "恢复参与订阅"}</span>
                          </ActionMenuItem>
                          <ActionMenuItem onSelect={() => void handleQuickToggle(source, "refreshEnabled")}>
                            <span>{refreshOn ? "设为跳过刷新" : "恢复参与刷新"}</span>
                          </ActionMenuItem>
                          <ActionMenuSeparator />
                          <ActionMenuItem tone="danger" onSelect={() => void handleDelete(source)}>
                            <Icon icon={Trash2} size="sm" />
                            删除源
                          </ActionMenuItem>
                        </ActionMenu>
                      </div>
                    </div>
                  </SortableItem>
                </React.Fragment>
              );
            })}
          </SortableList>
        )}

        {state.sources.length > 0 && state.sources.length <= 3 && !isFiltered ? (
          <div className="flex flex-col gap-2 rounded-xl border border-dashed border-ink/15 bg-ink/[0.02] px-4 py-3 text-xs text-fg-45 sm:flex-row sm:items-center sm:justify-between">
            <p className="leading-relaxed">
              当前共 {counts.total} 个数据源；点击「节点」可一站式配置名称筛选、命名模板与逐节点改名，拖拽左侧手柄调整跨源聚合顺序。
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={openCreate}
              className="shrink-0 self-start sm:self-auto"
            >
              <Icon icon={Plus} />
              继续添加源
            </Button>
          </div>
        ) : null}
      </CardContent>

      {/* 统一右侧抽屉：基础连接 + 节点治理（移动端自动贴底全宽抽屉） */}
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerContent aria-describedby={undefined}>
          <DrawerHeader>
            <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
              <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                <DrawerTitle>
                  {editingIndex === null ? "添加数据源" : draft.name.trim() || "编辑数据源"}
                </DrawerTitle>
                <span className="text-2xs text-fg-45">{sourceKindLabel(draft.kind)}</span>
              </div>
              {editingIndex !== null ? (
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-2xs",
                    drawerDirty
                      ? "border-warning-note-border bg-warning-note-bg text-warning-note-fg"
                      : "border-ink/10 bg-ink/5 text-fg-60"
                  )}
                >
                  {drawerDirty ? (
                    <>
                      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-warning-note-fg" />
                      有未保存修改
                    </>
                  ) : (
                    <>
                      <Icon icon={CircleCheck} size="xs" className="text-success-note-fg" />
                      未修改
                    </>
                  )}
                </span>
              ) : null}
            </div>
            <div className="mt-3">
              <SegmentedControl
                label="数据源编辑分区"
                layoutGroupId="source-drawer-tabs"
                options={[
                  { id: "connection", label: "基础连接" },
                  { id: "nodes", label: "节点治理" },
                ]}
                activeId={drawerTab}
                onSelect={(id) => setDrawerTab(id === "nodes" ? "nodes" : "connection")}
                className="w-auto"
                optionClassName="px-3 py-1.5 text-xs"
              />
            </div>
          </DrawerHeader>

          <form id="source-drawer-form" onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <DrawerBody className="space-y-4">
              {editingIndex !== null && editingStatus?.ok === false ? (
                <div
                  role="alert"
                  className="flex flex-col gap-2.5 rounded-xl border border-danger-note-border bg-danger-note-bg p-3"
                >
                  <div className="flex items-start gap-2 text-danger-note-fg">
                    <Icon icon={CircleAlert} size="sm" className="mt-0.5 shrink-0" />
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-xs font-medium text-fg">
                        最近刷新失败：{editingStatus.error || "抓取上游异常"}
                        {lastRunAt ? `（${formatRelativeTime(lastRunAt)}）` : ""}
                      </p>
                      <p className="text-2xs leading-relaxed text-fg-60">
                        {describeSourceErrorHint(editingStatus.error)}
                      </p>
                    </div>
                  </div>
                  {onRefreshSource && draft.id ? (
                    <div className="flex justify-end">
                      <LoadingButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        loading={refreshingSourceId === draft.id}
                        disabled={refreshDisabled || refreshingSourceId === draft.id}
                        loadingLabel="重试中…"
                        onClick={() => void onRefreshSource(draft.id!)}
                      >
                        <Icon icon={RefreshCw} />
                        单源重试
                      </LoadingButton>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {drawerTab === "connection" ? (
                <>
                  <FormField label="名称" required>
                    <Input
                      value={draft.name}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      placeholder="例如：机场 A"
                    />
                  </FormField>

                  <FormField label="类型" required>
                    <Select
                      value={draft.kind}
                      onValueChange={(value) => setDraft({ ...draft, kind: value as SourceKind })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="remote">远程订阅 URL</SelectItem>
                        <SelectItem value="manual">手动节点文本</SelectItem>
                        <SelectItem value="monitor">服务器监控（剩余流量）</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormField>

                  {draft.kind === "remote" ? (
                    <FormField
                      label="订阅 URL"
                      required
                      description="仅支持 http/https，且必须通过 SSRF 校验；已有链接默认脱敏以防泄露。"
                    >
                      {!urlRevealed && editingIndex !== null && draft.url.trim() ? (
                        <div className="flex h-11 items-center justify-between gap-2 rounded-xl border border-field-border bg-field px-3 sm:h-10">
                          <span className="min-w-0 truncate font-mono text-xs text-fg-60">
                            {maskSensitiveUrl(draft.url)}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setUrlRevealed(true)}
                            className="h-7 shrink-0 px-2 text-xs"
                          >
                            <Icon icon={Eye} size="xs" />
                            显示并编辑
                          </Button>
                        </div>
                      ) : (
                        <div className="relative">
                          <Input
                            value={draft.url}
                            onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                            placeholder="https://example.com/sub?token=..."
                            className={cn(editingIndex !== null && draft.url.trim() && "pr-10")}
                          />
                          {editingIndex !== null && draft.url.trim() ? (
                            <IconButton
                              label="隐藏订阅 URL"
                              variant="ghost"
                              onClick={() => setUrlRevealed(false)}
                              className="absolute right-1 top-1/2 h-8 w-8 -translate-y-1/2 rounded-lg text-fg-45 hover:text-fg"
                            >
                              <Icon icon={EyeOff} size="sm" />
                            </IconButton>
                          ) : null}
                        </div>
                      )}
                    </FormField>
                  ) : draft.kind === "monitor" ? (
                    <>
                      <FormField
                        label="监控地址"
                        required
                        description="CF-Server-Monitor 实例根地址，仅支持 http/https 且必须通过 SSRF 校验。"
                      >
                        <Input
                          value={draft.monitorBaseUrl}
                          onChange={(event) => setDraft({ ...draft, monitorBaseUrl: event.target.value })}
                          placeholder="https://monitor.example.com"
                        />
                      </FormField>
                      <FormField
                        label="访问口令"
                        description="私有站点填写「App 访问口令」，公开站点留空。"
                      >
                        <Input
                          type="password"
                          value={draft.monitorAppPassword}
                          onChange={(event) =>
                            setDraft({ ...draft, monitorAppPassword: event.target.value })
                          }
                          placeholder="留空表示公开站点"
                          autoComplete="off"
                        />
                      </FormField>
                      <div className="space-y-2 rounded-xl border border-ink/10 bg-ink/5 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-fg-80">只监控这些服务器</p>
                            <p className="text-2xs text-fg-45">不勾选表示该实例全部服务器。</p>
                          </div>
                          <LoadingButton
                            type="button"
                            variant="outline"
                            size="sm"
                            loading={monitorPreview.status === "loading"}
                            onClick={() => void handleLoadMonitorServers()}
                            disabled={!onPreviewMonitorServers || !draft.monitorBaseUrl.trim()}
                          >
                            拉取服务器列表
                          </LoadingButton>
                        </div>

                        {monitorPreview.status === "error" ? (
                          <p className="text-2xs text-danger-note-fg">{monitorPreview.message}</p>
                        ) : null}

                        {monitorPreview.status === "ready" && monitorPreview.servers.length === 0 ? (
                          <p className="text-2xs text-fg-45">
                            {monitorPreview.message || "该实例没有服务器"}
                          </p>
                        ) : null}

                        {monitorPreview.servers.length > 0 ? (
                          <>
                            <ul className="stable-scrollbar max-h-56 space-y-1.5 overflow-y-auto">
                              {monitorPreview.servers.map((server) => {
                                const checked = parseServerIdsInput(draft.monitorServerIds).includes(
                                  server.id
                                );
                                return (
                                  <li key={server.id}>
                                    <button
                                      type="button"
                                      onClick={() => toggleMonitorServer(server.id, !checked)}
                                      aria-pressed={checked}
                                      className={cn(
                                        "flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-[border-color,background-color,color] duration-200",
                                        checked
                                          ? "border-primary-500/50 bg-primary-500/20 text-fg"
                                          : "border-ink/10 bg-surface text-fg-70 hover:border-ink/20 hover:bg-ink/10"
                                      )}
                                    >
                                      <span
                                        aria-hidden="true"
                                        className={cn(
                                          "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                                          checked
                                            ? "border-primary-500 bg-primary-500/70"
                                            : "border-ink/25"
                                        )}
                                      >
                                        {checked ? <Icon icon={Check} size="xs" className="text-fg" /> : null}
                                      </span>
                                      <span className="min-w-0 flex-1 break-all">
                                        {server.preview || server.name || server.id}
                                      </span>
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                            <p className="text-2xs text-fg-45">
                              已选 {parseServerIdsInput(draft.monitorServerIds).length} /{" "}
                              {monitorPreview.servers.length}
                            </p>
                          </>
                        ) : null}

                        <Input
                          value={draft.monitorServerIds}
                          onChange={(event) =>
                            setDraft({ ...draft, monitorServerIds: event.target.value })
                          }
                          placeholder="服务器 id，逗号分隔；留空表示全部"
                          aria-label="服务器 id 列表"
                        />
                      </div>
                      <p className="rounded-xl border border-ink/10 bg-ink/5 p-3 text-2xs text-fg-60">
                        每台服务器生成一条「🇸🇬 SG 名称 ｜ 已用/总量」信息节点，只出现在 🚀
                        节点选择里，不会被测速组与业务组使用。
                      </p>
                    </>
                  ) : (
                    <>
                      <FormField
                        label="节点文本"
                        required
                        description="每行一个节点链接，最多 512 KiB。"
                      >
                        <Textarea
                          value={draft.manualText}
                          onChange={(event) => setDraft({ ...draft, manualText: event.target.value })}
                          className="min-h-[160px] font-mono text-xs"
                          placeholder="ss://..."
                        />
                      </FormField>
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink/10 bg-ink/5 px-3 py-2 text-xs">
                        {parse.status === "loading" ? (
                          <span className="flex items-center gap-1.5 text-fg-45">
                            <Icon icon={LoaderCircle} size="xs" className="animate-spin" />
                            正在解析节点…
                          </span>
                        ) : parse.status === "error" ? (
                          <span className="text-danger-note-fg">{parse.message}</span>
                        ) : (
                          <span className="text-fg-60">
                            {parse.nodes.length > 0
                              ? `已解析 ${parse.nodes.length} 个节点${parse.errors.length > 0 ? `（${parse.errors.length} 条失败）` : ""}`
                              : "粘贴节点链接后自动解析"}
                          </span>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setDrawerTab("nodes")}
                        >
                          前往节点治理
                        </Button>
                      </div>
                    </>
                  )}

                  <FormField label="User-Agent" description="可选，留空使用默认 mihomo UA。">
                    <Input
                      value={draft.userAgent}
                      onChange={(event) => setDraft({ ...draft, userAgent: event.target.value })}
                      placeholder="mihomo/1.19.24"
                    />
                  </FormField>

                  <div className="space-y-2">
                    <SwitchField
                      label="参与刷新"
                      description="开启后定时与手动刷新会更新该源的节点快照。"
                      checked={draft.refreshEnabled}
                      onCheckedChange={(checked) => setDraft({ ...draft, refreshEnabled: checked })}
                    />
                    <SwitchField
                      label="参与订阅"
                      description="开启后生成订阅时会自动包含该源的节点。"
                      checked={draft.enabled}
                      onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })}
                    />
                  </div>

                  {draft.kind === "remote" ? (
                    <div className="space-y-3 rounded-xl border border-ink/10 bg-ink/5 p-3">
                      <SwitchField
                        label="刷新前自动激活（FlowerCloud）"
                        description="拉取订阅前自动登录花云客户中心打开更新开关；命中 Cloudflare 认证时立即停止并记为刷新失败。"
                        checked={draft.activation.enabled}
                        onCheckedChange={(checked) =>
                          setDraft({
                            ...draft,
                            activation: { ...draft.activation, enabled: checked },
                          })
                        }
                      />
                      {draft.activation.enabled ? (
                        <div className="space-y-3 border-t border-ink/10 pt-3">
                          <div className="space-y-1.5">
                            <FormField
                              label="花云套餐详情页 URL"
                              required
                              description="直接复制花云后台套餐页面完整地址，程序会自动解析面板地址与服务 ID。"
                            >
                              <Input
                                value={draft.activation.productUrl}
                                onChange={(event) =>
                                  setDraft({
                                    ...draft,
                                    activation: {
                                      ...draft.activation,
                                      productUrl: event.target.value,
                                    },
                                  })
                                }
                                placeholder="https://api-flowercloud.com/clientarea.php?action=productdetails&id=123456"
                              />
                            </FormField>
                            {(() => {
                              const raw = draft.activation.productUrl.trim();
                              if (!raw) return null;
                              const preview = previewFlowerCloudProductUrl(raw);
                              return (
                                <p
                                  className={
                                    preview.ok
                                      ? "text-2xs text-success-note-fg"
                                      : "text-2xs text-warning-note-fg"
                                  }
                                >
                                  {preview.ok
                                    ? `已识别面板：${preview.baseUrl} · 服务 ID：${preview.serviceId}`
                                    : preview.reason}
                                </p>
                              );
                            })()}
                          </div>

                          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
                            <FormField label="花云登录邮箱" required>
                              <Input
                                value={draft.activation.username}
                                onChange={(event) =>
                                  setDraft({
                                    ...draft,
                                    activation: { ...draft.activation, username: event.target.value },
                                  })
                                }
                                placeholder="name@example.com"
                                autoComplete="username"
                              />
                            </FormField>
                            <FormField
                              label="花云登录密码"
                              required={!draft.activation.hasPassword}
                              description={
                                draft.activation.hasPassword
                                  ? "密码已加密保存，留空则沿用原密码。"
                                  : undefined
                              }
                            >
                              <Input
                                type="password"
                                value={draft.activation.password}
                                onChange={(event) =>
                                  setDraft({
                                    ...draft,
                                    activation: { ...draft.activation, password: event.target.value },
                                  })
                                }
                                placeholder={
                                  draft.activation.hasPassword ? "留空保持原密码" : "输入花云登录密码"
                                }
                                autoComplete="current-password"
                              />
                            </FormField>
                          </div>

                          <FormField
                            label="Cloudflare 人机认证处理"
                            description="站点开启人机认证导致 Worker 直连被拦时，选择一个自建的处理服务。"
                          >
                            <Select
                              value={draft.activation.solver}
                              onValueChange={(value) =>
                                setDraft({
                                  ...draft,
                                  activation: {
                                    ...draft.activation,
                                    solver: value as ChallengeSolverChoice,
                                  },
                                })
                              }
                            >
                              <SelectTrigger aria-label="Cloudflare 人机认证处理">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="direct">不使用（Worker 直连）</SelectItem>
                                <SelectItem value="flaresolverr">FlareSolverr</SelectItem>
                                <SelectItem value="byparr">Byparr</SelectItem>
                                <SelectItem value="flowercloud-fetcher">flowercloud-fetcher</SelectItem>
                              </SelectContent>
                            </Select>
                          </FormField>

                          {draft.activation.solver === "flaresolverr" ? (
                            <FormField
                              label="FlareSolverr 地址"
                              description="激活流程改经该无头浏览器端点执行，登录与激活都在它的浏览器里完成。"
                            >
                              <Input
                                value={draft.activation.flaresolverrUrl}
                                onChange={(event) =>
                                  setDraft({
                                    ...draft,
                                    activation: {
                                      ...draft.activation,
                                      flaresolverrUrl: event.target.value,
                                    },
                                  })
                                }
                                placeholder="https://flaresolverr.example.com/v1"
                              />
                            </FormField>
                          ) : null}

                          {draft.activation.solver === "byparr" ? (
                            <FormField
                              label="Byparr 地址"
                              description="Byparr 只支持 GET 且不保留会话，只用它取得 cf_clearance 与 User-Agent，登录与激活仍由 Worker 带着这组 Cookie 直连完成。cf_clearance 与出口 IP 绑定，Worker 必须和 Byparr 使用同一出口 IP。"
                            >
                              <Input
                                value={draft.activation.byparrUrl}
                                onChange={(event) =>
                                  setDraft({
                                    ...draft,
                                    activation: {
                                      ...draft.activation,
                                      byparrUrl: event.target.value,
                                    },
                                  })
                                }
                                placeholder="https://byparr.example.com/v1"
                              />
                            </FormField>
                          ) : null}

                          {draft.activation.solver === "flowercloud-fetcher" ? (
                            <FormField
                              label="flowercloud-fetcher 地址"
                              description="登录与激活全部在该服务所在机器上完成，订阅内容仍由 Worker 拉取；用于 Worker 直连与 Byparr 都被拦的部署环境。需要在部署环境配置 FLOWERCLOUD_FETCHER_TOKEN。"
                            >
                              <Input
                                value={draft.activation.fetcherUrl}
                                onChange={(event) =>
                                  setDraft({
                                    ...draft,
                                    activation: {
                                      ...draft.activation,
                                      fetcherUrl: event.target.value,
                                    },
                                  })
                                }
                                placeholder="https://flowercloud-fetcher.example.com/flowercloud/activate"
                              />
                            </FormField>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : (
                /* Tab 2：节点治理（筛选 → 模板 → 逐节点微调 一站式流水线） */
                <>
                  {!draft.id && draft.kind !== "manual" ? (
                    <InlineNote tone="warning">
                      新建的{sourceKindLabel(draft.kind)}源尚未拉取节点快照，你可以先填写筛选与命名规则，保存后自动同步节点即可逐个微调。
                    </InlineNote>
                  ) : null}

                  {filteredNodesState.error ? (
                    <InlineNote tone="danger" alert>
                      {filteredNodesState.error}
                    </InlineNote>
                  ) : null}

                  {(filteredNodesState.data?.excludedCount ?? 0) > 0 ? (
                    <p className="text-2xs text-fg-60">
                      {`当前快照已按源筛选规则过滤 ${filteredNodesState.data?.excludedCount} 个节点（保留 ${filteredNodesState.data?.nodeCount} / ${filteredNodesState.data?.rawNodeCount} 个）。`}
                    </p>
                  ) : null}

                  {draft.kind !== "monitor" ? (
                    <SourceNodeFilterEditor
                      value={draft.nodeNameFilter}
                      onChange={(next) => setDraft({ ...draft, nodeNameFilter: next })}
                      nodes={draft.kind === "manual" ? parse.nodes : rawNodesState.nodes}
                      loadingNodes={
                        draft.kind === "manual" ? parse.status === "loading" : rawNodesState.loading
                      }
                      nodesError={draft.kind === "manual" ? parse.message : rawNodesState.error}
                    />
                  ) : null}

                  <NodeNameTemplateEditor
                    template={draft.nodeNameTemplate}
                    onChange={(next) => setDraft({ ...draft, nodeNameTemplate: next })}
                    sourceName={draft.name.trim() || "当前源"}
                    nodes={governanceNodes}
                    monitorVariables={draft.kind === "monitor"}
                  />

                  {draft.kind === "monitor" ? (
                    <InlineNote tone="warning">
                      每台服务器是一条信息节点。改名时请保留「｜ 已用/总量」后缀，否则这个节点会被当成可连接的代理节点，进入测速组与业务组。
                    </InlineNote>
                  ) : null}

                  <div className="space-y-2 rounded-xl border border-ink/10 bg-ink/5 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium text-fg-80">逐节点改名</p>
                      <span className="text-2xs text-fg-45">优先级高于批量命名模板</span>
                    </div>
                    <NodeRenameEditor
                      nodes={governanceNodes}
                      renames={draft.nodeRenames}
                      onChange={(next) => setDraft({ ...draft, nodeRenames: next })}
                      loading={governanceLoading}
                      maxHeightClassName="max-h-[45dvh] sm:max-h-[360px]"
                      emptyHint={
                        editingStatus?.ok === false
                          ? `最近一次刷新失败（${editingStatus.error || "抓取异常"}），暂未拉取到节点；请先切回「基础连接」核对订阅 URL 或凭据后再重试。`
                          : draft.kind === "manual"
                            ? "在「基础连接」粘贴节点链接后会自动解析出名称与协议。"
                            : "还没有节点快照，保存并刷新一次即可看到节点。"
                      }
                    />
                    {draft.kind === "manual" && parse.errors.length > 0 ? (
                      <p className="text-2xs text-warning-note-fg">
                        {parse.errors.length} 条节点解析失败：{parse.errors.slice(0, 2).join("；")}
                      </p>
                    ) : null}
                    {filteredNodesState.data?.parseErrors.length ? (
                      <p className="text-2xs text-warning-note-fg">
                        {filteredNodesState.data.parseErrors.length} 条节点解析失败：
                        {filteredNodesState.data.parseErrors.slice(0, 2).join("；")}
                      </p>
                    ) : null}
                  </div>
                </>
              )}
            </DrawerBody>

            <DrawerFooter>
              <div className="min-w-0 flex-1">
                {error ? (
                  <p className="text-xs text-danger-note-fg" role="alert">
                    {error}
                  </p>
                ) : (
                  <p className="text-2xs text-fg-45">保存后将自动后台同步节点快照与订阅缓存</p>
                )}
              </div>
              <div className="flex items-center justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                  取消
                </Button>
                <LoadingButton
                  type="submit"
                  loading={saving}
                  loadingLabel="保存中…"
                  disabled={editingIndex !== null && !drawerDirty}
                >
                  {editingIndex !== null && !drawerDirty ? "未修改" : "保存"}
                </LoadingButton>
              </div>
            </DrawerFooter>
          </form>
        </DrawerContent>
      </Drawer>
    </Card>
  );
}
