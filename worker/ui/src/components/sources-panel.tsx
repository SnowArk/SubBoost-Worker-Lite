import * as React from "react";
import { Boxes, Check, LoaderCircle, Network, Pencil, Plus, Trash2 } from "lucide-react";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@subboost/ui/components/ui/dialog";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@subboost/ui/components/ui/select";
import { SortableHandle, SortableItem, SortableList } from "@subboost/ui/components/ui/sortable-list";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { Textarea } from "@subboost/ui/components/ui/textarea";
import { useToast } from "@subboost/ui/components/ui/toaster";
import {
  DEFAULT_NODE_NAME_FILTER_CONFIG,
  validateNodeNameFilterConfig,
  type NodeNameFilterConfig,
} from "@subboost/core/subscription/node-name-filter";
import { cn } from "@subboost/ui/lib/utils";
import { previewFlowerCloudProductUrl, validateFlareSolverrEndpoint } from "../lib/flowercloud";
import { NodeNameTemplateEditor } from "./node-name-template-editor";
import { NodeRenameEditor } from "./node-rename-editor";
import { SourceNodeFilterEditor, normalizeSourceFilterDraft } from "./source-node-filter-editor";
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

export type SourcesPanelProps = {
  state: AppState;
  onSave: (sources: SourceInput[]) => Promise<void>;
  onReorder?: (ids: string[]) => Promise<void>;
  /** 解析手动节点文本，返回节点名称与协议（用于导入时预览/改名） */
  onParseNodes?: (text: string) => Promise<ParseNodesResponse>;
  /** 读取某个源当前解析出的节点，用于单独改名与筛选预览 */
  onLoadNodes?: (sourceId: string, options?: { raw?: boolean }) => Promise<SourceNodesResponse>;
  /**
   * 拉取监控实例的服务器列表，供「只监控这些服务器」勾选。
   *
   * 服务器 id 是上游生成的 UUID，用户没法从监控面板抄到，
   * 所以必须由后端代拉一次，前端才能给出可选列表。
   */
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
  /** 监控源：实例根地址 */
  monitorBaseUrl: string;
  /** 监控源：私有站点访问口令 */
  monitorAppPassword: string;
  /** 监控源：服务器白名单，界面用逗号分隔的文本编辑 */
  monitorServerIds: string;
  userAgent: string;
  enabled: boolean;
  refreshEnabled: boolean;
  activation: {
    enabled: boolean;
    productUrl: string;
    username: string;
    flaresolverrUrl: string;
    password: string;
    hasPassword: boolean;
  };
  nodeRenames: NodeRenames;
  nodeNameTemplate: string;
  nodeNameFilter: NodeNameFilterConfig;
};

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
      flaresolverrUrl: "",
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
      flaresolverrUrl: source.activation?.flaresolverrUrl ?? "",
      password: "",
      hasPassword: source.activation?.hasPassword ?? false,
    },
    nodeRenames: { ...(source.nodeRenames ?? {}) },
    nodeNameTemplate: source.nodeNameTemplate ?? "",
    nodeNameFilter: normalizeSourceFilterDraft(source.nodeNameFilter),
  };
}

/** 逗号（中英文）与空白都当分隔符，便于用户直接从别处粘贴 */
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

export function SourcesPanel({
  state,
  onSave,
  onReorder,
  onParseNodes,
  onLoadNodes,
  onPreviewMonitorServers,
}: SourcesPanelProps) {
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<Draft>(emptyDraft());
  const [editingIndex, setEditingIndex] = React.useState<number | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const [parse, setParse] = React.useState<ParseState>(EMPTY_PARSE);
  const [filterPreview, setFilterPreview] = React.useState<{
    loading: boolean;
    nodes: NodeSummary[];
    error: string;
  }>({ loading: false, nodes: [], error: "" });
  /** 监控实例的服务器列表：填了地址后手动点「拉取」，避免边打字边打上游 */
  const [monitorPreview, setMonitorPreview] = React.useState<{
    status: "idle" | "loading" | "ready" | "error";
    servers: MonitorServerPreview[];
    message: string;
  }>({ status: "idle", servers: [], message: "" });

  const [nodesDialog, setNodesDialog] = React.useState<{
    source: SourceDto;
    loading: boolean;
    data: SourceNodesResponse | null;
    renames: NodeRenames;
    template: string;
    error: string;
  } | null>(null);

  const statusBySource = new Map((state.status?.sources ?? []).map((item) => [item.sourceId, item]));

  // 手动节点文本变化后做一次防抖解析，导入时即可看到节点名称与协议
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

  React.useEffect(() => {
    if (!open || !draft.id || !onLoadNodes || draft.kind !== "remote") {
      setFilterPreview({ loading: false, nodes: [], error: "" });
      return;
    }
    let cancelled = false;
    setFilterPreview({ loading: true, nodes: [], error: "" });
    onLoadNodes(draft.id, { raw: true }).then(
      (data) => {
        if (!cancelled) setFilterPreview({ loading: false, nodes: data.nodes, error: "" });
      },
      (err: unknown) => {
        if (!cancelled) {
          setFilterPreview({
            loading: false,
            nodes: [],
            error: err instanceof Error ? err.message : "加载节点失败",
          });
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [open, draft.id, draft.kind, onLoadNodes]);

  const openCreate = () => {
    setDraft(emptyDraft());
    setEditingIndex(null);
    setError("");
    setParse(EMPTY_PARSE);
    setMonitorPreview({ status: "idle", servers: [], message: "" });
    setOpen(true);
  };

  const openEdit = (source: SourceDto) => {
    setDraft(toDraft(source));
    setEditingIndex(state.sources.findIndex((item) => item.id === source.id));
    setError("");
    setParse(EMPTY_PARSE);
    setMonitorPreview({ status: "idle", servers: [], message: "" });
    setOpen(true);
  };

  /**
   * 拉取监控实例的服务器列表。
   *
   * 只在用户点按钮时触发：地址与口令都可能还在编辑中，自动拉取会打出一串失败请求。
   */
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

  /** 勾选/取消某台服务器：直接把 id 写回 draft 的逗号分隔文本 */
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
      return;
    }
    if (draft.kind === "remote" && !draft.url.trim()) {
      setError("请填写订阅 URL");
      return;
    }
    if (draft.kind === "manual" && !draft.manualText.trim()) {
      setError("请填写节点文本");
      return;
    }
    const monitorBaseUrl = draft.monitorBaseUrl.trim();
    if (draft.kind === "monitor") {
      if (!monitorBaseUrl) {
        setError("请填写监控地址");
        return;
      }
      if (!/^https?:\/\/\S+$/i.test(monitorBaseUrl)) {
        setError("监控地址必须是 http:// 或 https:// 开头的完整地址");
        return;
      }
    }

    const filterValidation = validateNodeNameFilterConfig(draft.nodeNameFilter);
    if (!filterValidation.ok) {
      const first = filterValidation.errors[0];
      setError(`节点筛选正则有误：${first?.message ?? "请检查格式"}`);
      return;
    }

    let activation: SourceInput["activation"];
    if (draft.kind === "remote") {
      const act = draft.activation;
      const hasAnyValue =
        act.enabled ||
        act.productUrl.trim().length > 0 ||
        act.username.trim().length > 0 ||
        act.flaresolverrUrl.trim().length > 0 ||
        act.password.length > 0;
      if (act.enabled) {
        const parsedProduct = previewFlowerCloudProductUrl(act.productUrl);
        if (!parsedProduct.ok) {
          setError(parsedProduct.reason);
          return;
        }
        if (!act.username.trim()) {
          setError("请填写花云登录邮箱");
          return;
        }
        if (!act.password && !act.hasPassword) {
          setError("首次启用花云自动激活必须填写登录密码");
          return;
        }
        const endpointCheck = validateFlareSolverrEndpoint(act.flaresolverrUrl);
        if (!endpointCheck.ok) {
          setError(endpointCheck.reason);
          return;
        }
      }
      if (hasAnyValue) {
        activation = {
          enabled: act.enabled,
          productUrl: act.productUrl.trim(),
          username: act.username.trim(),
          ...(act.flaresolverrUrl.trim() ? { flaresolverrUrl: act.flaresolverrUrl.trim() } : {}),
          ...(act.password ? { password: act.password } : {}),
        };
      }
    }

    const hasFilterRules =
      filterValidation.config.excludeRegexes.length > 0 ||
      (filterValidation.config.includeRegexes?.length ?? 0) > 0;
    const nodeNameFilter =
      filterValidation.config.enabled || hasFilterRules ? filterValidation.config : undefined;

    const renames = Object.keys(draft.nodeRenames).length > 0 ? draft.nodeRenames : undefined;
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
      toast({ variant: "success", title: "已保存源" });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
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

  const openNodes = async (source: SourceDto) => {
    setNodesDialog({
      source,
      loading: true,
      data: null,
      renames: { ...(source.nodeRenames ?? {}) },
      template: source.nodeNameTemplate ?? "",
      error: "",
    });
    if (!onLoadNodes) {
      setNodesDialog((current) =>
        current ? { ...current, loading: false, error: "当前版本不支持读取节点列表。" } : current
      );
      return;
    }
    try {
      const data = await onLoadNodes(source.id);
      setNodesDialog((current) => (current ? { ...current, loading: false, data } : current));
    } catch (err) {
      setNodesDialog((current) =>
        current
          ? { ...current, loading: false, error: err instanceof Error ? err.message : "加载节点失败" }
          : current
      );
    }
  };

  const saveNodeEditing = async () => {
    if (!nodesDialog) return;
    const { source, renames, template } = nodesDialog;
    const next = state.sources.map((item) => {
      if (item.id !== source.id) return toInput(item);
      const base = toInput(item);
      const cleaned: NodeRenames = Object.fromEntries(
        Object.entries(renames).filter(([, value]) => value.trim().length > 0)
      );
      const { nodeRenames: _ignoredRenames, nodeNameTemplate: _ignoredTemplate, ...rest } = base;
      return {
        ...rest,
        ...(Object.keys(cleaned).length > 0 ? { nodeRenames: cleaned } : {}),
        ...(template.trim() ? { nodeNameTemplate: template.trim() } : {}),
      };
    });
    setSaving(true);
    try {
      await onSave(next);
      toast({ variant: "success", title: "已保存节点名称" });
      setNodesDialog(null);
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

  const [reordering, setReordering] = React.useState(false);
  const [orderedIds, setOrderedIds] = React.useState<string[] | null>(null);
  const sourceIds = state.sources.map((source) => source.id);
  const sourceById = React.useMemo(
    () => new Map(state.sources.map((source) => [source.id, source])),
    [state.sources]
  );
  const visibleIds = orderedIds && orderedIds.length === sourceIds.length &&
    orderedIds.every((id) => sourceIds.includes(id)) ? orderedIds : sourceIds;
  const visibleSources = visibleIds.map((id) => sourceById.get(id)!);
  /**
   * 监控源与普通源在列表里分段显示。
   *
   * 分隔符插在同一个 `SortableList` 内部，而不是拆成两个列表：拖拽排序要跨两类源
   * 生效（源顺序决定节点顺序），拆开后跨组拖动会失效。分段只影响视觉。
   */
  const groupOf = (source: { kind: string }) => (source.kind === "monitor" ? "monitor" : "normal");
  const reorder = async (ids: string[]) => {
    if (!onReorder || reordering) return;
    setOrderedIds(ids);
    setReordering(true);
    try {
      await onReorder(ids);
    } catch (err) {
      setOrderedIds(null);
      toast({ variant: "destructive", title: "排序保存失败", description: err instanceof Error ? err.message : "请重试" });
    } finally {
      setReordering(false);
    }
  };

  const dialogNodes = parse.nodes;
  const renamedCount = Object.keys(draft.nodeRenames).length;

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <CardTitle>源管理</CardTitle>
          <p className="text-xs text-fg-45">导入上游订阅或手动节点，可解析节点名称/协议并逐个改名。</p>
        </div>
        <Button onClick={openCreate} className="w-full shrink-0 sm:w-auto">
          <Icon icon={Plus} />
          添加源
        </Button>
      </CardHeader>
      <CardContent>
        {state.sources.length === 0 ? (
          <EmptyState className="animate-fade-in-up" icon={<Icon icon={Boxes} size="xl" />}>
            还没有源，先添加一个上游订阅或手动节点。
          </EmptyState>
        ) : (
          /*
           * 每行是一张独立卡片，而不是表格行。
           * 表格的 <tr> 无法做出卡片轮廓与行间距，列宽还由表格算法强制对齐，
           * 源数量多时操作区被拉得很开、视线难以横向读完。改成卡片列表后
           * 每行自带边框与圆角，行间用 space-y 分隔，边界清楚。
           */
          <SortableList ids={visibleIds} onReorder={(ids) => void reorder(ids).catch(() => {})} labelOf={(id) => sourceById.get(id)?.name ?? id} disabled={reordering || !onReorder} className="space-y-2.5">
            {visibleSources.map((source, index) => {
              const status = statusBySource.get(source.id);
              const renamed = Object.keys(source.nodeRenames ?? {}).length;
              // 分组切换处插一条分隔：第一项之前不插，避免列表顶部凭空多一条线
              const prev = index > 0 ? visibleSources[index - 1] : null;
              const showDivider = prev !== null && groupOf(prev) !== groupOf(source);
              return (
                <React.Fragment key={source.id}>
                  {showDivider ? (
                    /* 文字居中：两侧各一条线，把列表切成两段，而不是贴左的小标签 */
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
                  <SortableItem key={source.id} id={source.id} label={source.name} disabled={reordering || !onReorder}>
                    {/* 窄屏改成上下两段：文本一行、操作一行贴右，避免长源名把三个图标挤出屏幕 */}
                    <div className="group flex flex-col gap-2 rounded-xl border border-card-border bg-surface py-3 pl-9 pr-3 transition-[border-color,background-color] duration-200 hover:border-card-border-hover hover:bg-ink/[0.03] sm:flex-row sm:items-center sm:gap-3 sm:pr-4">
                      <SortableHandle />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-fg">{source.name}</span>
                          <Badge variant="secondary">
                            {source.kind === "remote" ? "远程" : source.kind === "monitor" ? "监控" : "手动"}
                          </Badge>
                          {(() => {
                            const refreshOn = source.refreshEnabled ?? source.enabled;
                            return (
                              <>
                                <Badge variant={refreshOn ? "success" : "outline"}>
                                  {refreshOn ? "参与刷新" : "跳过刷新"}
                                </Badge>
                                <Badge variant={source.enabled ? "success" : "outline"}>
                                  {source.enabled ? "参与订阅" : "不进订阅"}
                                </Badge>
                              </>
                            );
                          })()}
                          {source.activation?.enabled ? <Badge variant="secondary">自动激活</Badge> : null}
                          {source.nodeNameFilter?.enabled ? <Badge variant="secondary">已筛选</Badge> : null}
                          {status?.ok === false ? <Badge variant="destructive">失败</Badge> : null}
                        </div>
                        <p className="flex flex-wrap items-center gap-x-2 text-2xs text-fg-45">
                          <span className="tabular-nums">{status?.nodeCount ?? "-"} 个节点</span>
                          {renamed > 0 ? <span>· 已改名 {renamed} 个</span> : null}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
                        <IconButton
                          label={`查看 ${source.name} 的节点`}
                          variant="ghost"
                          onClick={() => void openNodes(source).catch(() => {})}
                          className="min-h-9 min-w-9"
                        >
                          <Icon icon={Network} />
                        </IconButton>
                        <IconButton
                          label={`编辑 ${source.name}`}
                          variant="ghost"
                          onClick={() => openEdit(source)}
                          className="min-h-9 min-w-9"
                        >
                          <Icon icon={Pencil} />
                        </IconButton>
                        <IconButton
                          label={`删除 ${source.name}`}
                          variant="ghost"
                          onClick={() => handleDelete(source)}
                          className="min-h-9 min-w-9"
                        >
                          <Icon icon={Trash2} />
                        </IconButton>
                      </div>
                    </div>
                  </SortableItem>
                </React.Fragment>
              );
            })}
          </SortableList>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{editingIndex === null ? "添加源" : "编辑源"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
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
              <FormField label="订阅 URL" required description="仅支持 http/https，且必须通过 SSRF 校验。">
                <Input
                  value={draft.url}
                  onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                  placeholder="https://example.com/sub?token=..."
                />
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
                      <p className="text-2xs text-fg-45">
                        不勾选表示该实例全部服务器。
                      </p>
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
                    <p className="text-2xs text-fg-45">{monitorPreview.message || "该实例没有服务器"}</p>
                  ) : null}

                  {monitorPreview.servers.length > 0 ? (
                    <>
                      {/* 与「绑定源」列表同一种勾选卡片：方形勾选框 + 整行可点 + 高亮态，
                          裸 checkbox 与项目其它表单控件不是一套视觉 */}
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
                                    checked ? "border-primary-500 bg-primary-500/70" : "border-ink/25"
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
                        已选 {parseServerIdsInput(draft.monitorServerIds).length} / {monitorPreview.servers.length}
                      </p>
                    </>
                  ) : null}

                  {/* 列表拉不到时（或用户想手填）仍可手工输入 id */}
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
                  节点选择里，不会被测速组与业务组使用。流量上限需在监控实例里填纯数字（单位
                  GB）。
                </p>
              </>
            ) : (
              <FormField label="节点文本" required description="每行一个节点链接，最多 512 KiB。">
                <Textarea
                  value={draft.manualText}
                  onChange={(event) => setDraft({ ...draft, manualText: event.target.value })}
                  className="min-h-[160px] font-mono text-xs"
                  placeholder="ss://..."
                />
              </FormField>
            )}

            {draft.kind === "manual" ? (
              <div className="space-y-2 rounded-xl border border-ink/10 bg-ink/5 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-fg-80">解析出的节点</p>
                  {parse.status === "loading" ? (
                    <span className="flex items-center gap-1.5 text-2xs text-fg-45">
                      <Icon icon={LoaderCircle} size="xs" className="animate-spin" />
                      解析中…
                    </span>
                  ) : parse.status === "error" ? (
                    <span className="text-2xs text-danger-note-fg">{parse.message}</span>
                  ) : (
                    <span className="text-2xs text-fg-45">可直接修改节点名称</span>
                  )}
                </div>
                <NodeRenameEditor
                  nodes={dialogNodes}
                  renames={draft.nodeRenames}
                  onChange={(next) => setDraft({ ...draft, nodeRenames: next })}
                  loading={parse.status === "loading"}
                  emptyHint="粘贴节点链接后会自动解析出名称与协议。"
                />
                {parse.errors.length > 0 ? (
                  <p className="text-2xs text-warning-note-fg">
                    {parse.errors.length} 条节点解析失败：{parse.errors.slice(0, 2).join("；")}
                  </p>
                ) : null}
                {renamedCount > 0 ? (
                  <p className="text-2xs text-fg-45">保存后立即生效，订阅链接无需更换。</p>
                ) : null}
              </div>
            ) : null}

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
                              activation: { ...draft.activation, productUrl: event.target.value },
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
                          <p className={preview.ok ? "text-2xs text-success-note-fg" : "text-2xs text-warning-note-fg"}>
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
                        description={draft.activation.hasPassword ? "密码已加密保存，留空则沿用原密码。" : undefined}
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
                          placeholder={draft.activation.hasPassword ? "留空保持原密码" : "输入花云登录密码"}
                          autoComplete="current-password"
                        />
                      </FormField>
                    </div>

                    <FormField
                      label="FlareSolverr 地址"
                      description="可选。站点开启 Cloudflare 人机认证导致直连被拦时填写，激活流程改经该无头浏览器端点执行；留空则由 Worker 直连。"
                    >
                      <Input
                        value={draft.activation.flaresolverrUrl}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            activation: { ...draft.activation, flaresolverrUrl: event.target.value },
                          })
                        }
                        placeholder="https://flaresolverr.example.com/v1"
                      />
                    </FormField>
                  </div>
                ) : null}
              </div>
            ) : null}

            {draft.kind !== "monitor" ? (
              <SourceNodeFilterEditor
                value={draft.nodeNameFilter}
                onChange={(next) => setDraft({ ...draft, nodeNameFilter: next })}
                nodes={draft.kind === "manual" ? dialogNodes : filterPreview.nodes}
                loadingNodes={draft.kind === "manual" ? parse.status === "loading" : filterPreview.loading}
                nodesError={draft.kind === "manual" ? parse.message : filterPreview.error}
              />
            ) : null}

            {error ? (
              <p className="text-sm text-danger-note-fg" role="alert">
                {error}
              </p>
            ) : null}

            <DialogFooter className="gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                取消
              </Button>
              <LoadingButton type="submit" loading={saving} loadingLabel="保存中…">
                保存
              </LoadingButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={nodesDialog !== null} onOpenChange={(next) => (next ? undefined : setNodesDialog(null))}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{nodesDialog ? `节点 · ${nodesDialog.source.name}` : "节点"}</DialogTitle>
          </DialogHeader>
          {/* 内容区 min-w-0：弹窗是 grid 容器，子项默认 min-width: auto，长名称会把轨道撑宽 */}
          {nodesDialog ? (
            <div className="min-w-0 space-y-4">
              {nodesDialog.error ? (
                <p className="text-sm text-danger-note-fg" role="alert">
                  {nodesDialog.error}
                </p>
              ) : null}
              {(nodesDialog.data?.excludedCount ?? 0) > 0 ? (
                <p className="text-2xs text-fg-60">
                  {`已按源筛选规则过滤 ${nodesDialog.data?.excludedCount} 个节点（保留 ${nodesDialog.data?.nodeCount} / ${nodesDialog.data?.rawNodeCount} 个）。`}
                </p>
              ) : null}
              <NodeNameTemplateEditor
                template={nodesDialog.template}
                onChange={(next) => setNodesDialog({ ...nodesDialog, template: next })}
                sourceName={nodesDialog.source.name}
                nodes={nodesDialog.data?.nodes ?? []}
                monitorVariables={nodesDialog.source.kind === "monitor"}
              />
              {nodesDialog.source.kind === "monitor" ? (
                <InlineNote tone="warning">
                  每台服务器是一条信息节点。改名时请保留「｜ 已用/总量」后缀，否则这个节点会被当成可连接的代理节点，进入测速组与业务组。
                </InlineNote>
              ) : null}
              <NodeRenameEditor
                nodes={nodesDialog.data?.nodes ?? []}
                renames={nodesDialog.renames}
                onChange={(next) => setNodesDialog({ ...nodesDialog, renames: next })}
                loading={nodesDialog.loading}
                maxHeightClassName="max-h-[52dvh] sm:max-h-[420px]"
                emptyHint={
                  nodesDialog.source.kind === "manual"
                    ? "该源还没有可解析的节点文本。"
                    : "还没有节点快照，先刷新一次即可看到节点。"
                }
              />
              {nodesDialog.data?.parseErrors.length ? (
                <p className="text-2xs text-warning-note-fg">
                  {nodesDialog.data.parseErrors.length} 条节点解析失败：
                  {nodesDialog.data.parseErrors.slice(0, 2).join("；")}
                </p>
              ) : null}
              <DialogFooter className="gap-2">
                <Button type="button" variant="secondary" onClick={() => setNodesDialog(null)}>
                  取消
                </Button>
                <LoadingButton
                  type="button"
                  onClick={() => void saveNodeEditing().catch(() => {})}
                  disabled={nodesDialog.loading}
                  loading={saving}
                  loadingLabel="保存中…"
                >
                  保存名称
                </LoadingButton>
              </DialogFooter>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
