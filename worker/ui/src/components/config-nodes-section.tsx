import * as React from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownWideNarrow,
  ArrowLeftRight,
  Filter,
  Lock,
  RotateCcw,
  Search,
  Sparkles,
} from "lucide-react";
import { resolveNodeNameFilter } from "@subboost/core/subscription/node-name-filter";
import { NODE_ORDER_ENTRY_SEPARATOR } from "@subboost/core/subscription/node-order";
import { infoNodeKeyCore } from "@subboost/core/subscription/info-node-name";
import type { ParsedNode } from "@subboost/core/types/node";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { Icon } from "@subboost/ui/components/ui/icon";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { ProtocolBadge } from "@subboost/ui/components/ui/protocol-badge";
import { SortableGrid } from "@subboost/ui/components/ui/sortable-grid";
import { SortableItem } from "@subboost/ui/components/ui/sortable-list";
import { Switch } from "@subboost/ui/components/ui/switch";
import { cn } from "@subboost/ui/lib/utils";
import { DisclosureChevron } from "@subboost/ui/motion/disclosure-chevron";
import { MotionReveal } from "@subboost/ui/motion/motion-list";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import {
  CANVAS_HEAVY_THRESHOLD,
  GRID_COLUMN_PRESETS,
  applyVisibleOrder,
  autoOrderByRegion,
  canvasNodeId,
  canvasOrderToEntries,
  filterCanvasNodes,
  mergeOrderWithCanvas,
  readDisabledNodes,
  readGridColumns,
  readAutoFill,
  readNodeOrder,
  readSubscriptionNodeFilter,
  rebuildCanvasOrder,
  saveGridColumns,
  saveAutoFill,
  summarizeCanvasCoverage,
  writeDisabledNodes,
  writeNodeOrder,
  writeSubscriptionNodeFilter,
  type GridColumns,
} from "../lib/node-order-editor";
import type { ConfigRecord } from "../lib/rule-editor";
import type { CanvasNodeSummary, SubscriptionDto, SubscriptionNodesResponse } from "../lib/types";
import { SourceNodeFilterEditor } from "./source-node-filter-editor";

export type ConfigNodesSectionProps = {
  config: ConfigRecord;
  /** 正在排哪条订阅的节点 */
  subscription: SubscriptionDto;
  /** 读取所选订阅合并后的节点；`order: "source"` 用于「重置为源顺序」 */
  onLoadSubscriptionNodes?: (
    subscriptionId: string,
    options?: { order?: "saved" | "source" }
  ) => Promise<SubscriptionNodesResponse>;
  onChange: (next: ConfigRecord) => void;
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: SubscriptionNodesResponse }
  | { status: "error"; message: string };

const COLUMN_OPTIONS = GRID_COLUMN_PRESETS.map((value) => ({ id: String(value), label: `${value} 列` }));

/** 窄屏只放两列：三列以上时卡片里的名称会被压成一两个字 */
function useNarrowLayout(): boolean {
  const [narrow, setNarrow] = React.useState(false);
  React.useEffect(() => {
    // jsdom 与部分老环境没有 matchMedia：拿不到就按宽屏处理，不影响排序本身
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 639px)");
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return narrow;
}

/**
 * 「节点排序」画布。
 *
 * 排序结果写进当前订阅的 `config.nodeOrder`（普通节点存内容指纹，监控信息节点存「名称 + 指纹」），
 * 保存后作用于当前订阅的 `proxies:` 段与各代理组内的节点先后顺序。
 */
export function ConfigNodesSection({
  config,
  subscription,
  onLoadSubscriptionNodes,
  onChange,
}: ConfigNodesSectionProps) {
  const selectedId = subscription.id;
  const savedOrder = React.useMemo(() => readNodeOrder(config), [config]);
  const savedSignature = savedOrder.join(",");
  const disabledEntries = React.useMemo(() => readDisabledNodes(config), [config]);
  const disabledSet = React.useMemo(() => new Set(disabledEntries), [disabledEntries]);
  const nodeFilter = React.useMemo(() => readSubscriptionNodeFilter(config), [config]);

  const [columns, setColumns] = React.useState<GridColumns>(() => readGridColumns());
  // 「自动补位」是交互偏好，跟浏览器走、不进配置；没存过按开启处理
  const [autoFill, setAutoFill] = React.useState(() => readAutoFill());
  // 交换模式没有位移预览，靠这条状态给落点卡片描边
  const [swapTargetKey, setSwapTargetKey] = React.useState<string | null>(null);
  // 锁定是画布内的临时编辑辅助：不写进配置，只在本次会话里挡住重排
  const [lockedKeys, setLockedKeys] = React.useState<ReadonlySet<string>>(() => new Set<string>());
  const toggleLock = (key: string) => {
    setLockedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const [query, setQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<"all" | "enabled" | "disabled">("all");
  const [filterPanelOpen, setFilterPanelOpen] = React.useState(() => nodeFilter.enabled);
  const [highlightSourceId, setHighlightSourceId] = React.useState<string | null>(null);
  const [renderLimit, setRenderLimit] = React.useState(48);
  const [hoveredTooltip, setHoveredTooltip] = React.useState<{
    name: string;
    originName?: string;
    above: boolean;
    y: number;
    left: number;
  } | null>(null);
  const [loads, setLoads] = React.useState<Record<string, LoadState>>({});
  const [canvasOrder, setCanvasOrder] = React.useState<string[]>([]);
  const requested = React.useRef(new Set<string>());
  const narrow = useNarrowLayout();

  const loadOne = React.useCallback(
    async (subscriptionId: string, options?: { order?: "saved" | "source" }) => {
      if (!onLoadSubscriptionNodes) return;
      requested.current.add(subscriptionId);
      setLoads((current) => ({ ...current, [subscriptionId]: { status: "loading" } }));
      try {
        const data = await onLoadSubscriptionNodes(subscriptionId, options);
        setLoads((current) => ({ ...current, [subscriptionId]: { status: "ready", data } }));
      } catch (error) {
        const message = error instanceof Error ? error.message : "读取节点失败";
        setLoads((current) => ({ ...current, [subscriptionId]: { status: "error", message } }));
      }
    },
    [onLoadSubscriptionNodes]
  );

  // 选择变化时补拉还没拉过的那条订阅，来回切换不重复请求
  React.useEffect(() => {
    if (!selectedId) return;
    if (requested.current.has(selectedId)) return;
    void loadOne(selectedId).catch(() => {});
  }, [selectedId, loadOne]);

  const state = selectedId ? loads[selectedId] : undefined;
  const response = state?.status === "ready" ? state.data : null;
  const loadedNodes = React.useMemo(() => response?.nodes ?? [], [response]);
  // 画布身份不等于内容指纹：监控信息节点指纹相同，一台服务器一张卡（见 canvasNodeId）
  const loadedRefs = React.useMemo(
    () =>
      loadedNodes.map((node) => ({
        id: canvasNodeId(node),
        key: node.key,
        ...(node.legacyKey ? { legacyKey: node.legacyKey } : {}),
      })),
    [loadedNodes]
  );
  const loadedSignature = loadedRefs.map((ref) => ref.id).join(",");

  // 数据到了或已保存顺序变了，重建画布顺序：已保存的在前，用户拖过但没保存的段落保留
  React.useEffect(() => {
    setCanvasOrder((current) => rebuildCanvasOrder(current, loadedRefs, savedOrder));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadedRefs/savedOrder 用签名比较足够，避免数组身份抖动导致的重建
  }, [loadedSignature, savedSignature]);

  const nodeById = React.useMemo(
    () => new Map(loadedNodes.map((node) => [canvasNodeId(node), node])),
    [loadedNodes]
  );
  const displayNodes = React.useMemo(
    () => canvasOrder.map((id) => nodeById.get(id)).filter((node): node is CanvasNodeSummary => Boolean(node)),
    [canvasOrder, nodeById]
  );
  // 渲染前建一次 id → 序号索引：1000 个节点时不能再让每张卡片做 O(n) 的 indexOf
  const orderIndexById = React.useMemo(() => {
    const indexById = new Map<string, number>();
    canvasOrder.forEach((id, index) => indexById.set(id, index));
    return indexById;
  }, [canvasOrder]);
  React.useEffect(() => {
    setRenderLimit(48);
  }, [selectedId, query, statusFilter]);

  const regexExcludedIds = React.useMemo(() => {
    if (!nodeFilter.enabled || displayNodes.length === 0) return new Set<string>();
    try {
      const synthetic = displayNodes.map(
        (node) =>
          ({
            name: node.originName || node.name,
            type: node.type,
            _originName: node.originName || node.name,
            __canvasId: canvasNodeId(node),
          }) as unknown as ParsedNode
      );
      const result = resolveNodeNameFilter(synthetic, nodeFilter);
      const excluded = new Set<string>();
      for (const item of result.excludedNodes) {
        const id = (item as unknown as { __canvasId?: string }).__canvasId;
        if (id) excluded.add(id);
      }
      return excluded;
    } catch {
      return new Set<string>();
    }
  }, [displayNodes, nodeFilter]);

  const normalizedDisabledInfoMap = React.useMemo(() => {
    const map = new Map<string, string[]>();
    for (const item of disabledEntries) {
      const separator = item.lastIndexOf(NODE_ORDER_ENTRY_SEPARATOR);
      if (separator <= 0) continue;
      const core = infoNodeKeyCore(item.slice(0, separator));
      const keyPart = item.slice(separator + 1);
      if (!core || !keyPart) continue;
      const normalized = `${core}${NODE_ORDER_ENTRY_SEPARATOR}${keyPart}`;
      const list = map.get(normalized);
      if (list) list.push(item);
      else map.set(normalized, [item]);
    }
    return map;
  }, [disabledEntries]);

  const removeDisabledEntriesForNode = React.useCallback(
    (next: Set<string>, node: CanvasNodeSummary) => {
      const id = canvasNodeId(node);
      next.delete(id);
      next.delete(node.key);
      if (node.legacyKey) next.delete(node.legacyKey);
      for (const raw of normalizedDisabledInfoMap.get(id) ?? []) next.delete(raw);
    },
    [normalizedDisabledInfoMap]
  );

  const isManuallyDisabled = React.useCallback(
    (node: CanvasNodeSummary) => {
      const id = canvasNodeId(node);
      return (
        disabledSet.has(id) ||
        disabledSet.has(node.key) ||
        (Boolean(node.legacyKey) && disabledSet.has(node.legacyKey!)) ||
        normalizedDisabledInfoMap.has(id)
      );
    },
    [disabledSet, normalizedDisabledInfoMap]
  );

  const isNodeEffectiveEnabled = React.useCallback(
    (node: CanvasNodeSummary) => !regexExcludedIds.has(canvasNodeId(node)) && !isManuallyDisabled(node),
    [regexExcludedIds, isManuallyDisabled]
  );

  const queryMatchedNodes = React.useMemo(
    () => filterCanvasNodes(displayNodes, query),
    [displayNodes, query]
  );
  const visibleNodes = React.useMemo(() => {
    if (statusFilter === "all") return queryMatchedNodes;
    return queryMatchedNodes.filter((node) =>
      statusFilter === "enabled" ? isNodeEffectiveEnabled(node) : !isNodeEffectiveEnabled(node)
    );
  }, [queryMatchedNodes, statusFilter, isNodeEffectiveEnabled]);
  const renderedNodes = React.useMemo(
    () => visibleNodes.slice(0, renderLimit),
    [visibleNodes, renderLimit]
  );
  const hiddenCanvasCount = Math.max(0, visibleNodes.length - renderedNodes.length);
  const visibleIds = React.useMemo(() => renderedNodes.map((node) => canvasNodeId(node)), [renderedNodes]);

  const coverage = summarizeCanvasCoverage(response);
  const actualLoadedCount = displayNodes.length || coverage.loaded;
  const infoNodeCount = React.useMemo(
    () => displayNodes.filter((item) => item.infoNode).length,
    [displayNodes]
  );
  const proxyNodeCount = Math.max(0, actualLoadedCount - infoNodeCount);
  const enabledCount = React.useMemo(
    () => displayNodes.filter((node) => isNodeEffectiveEnabled(node)).length,
    [displayNodes, isNodeEffectiveEnabled]
  );
  const disabledTotalCount = Math.max(0, actualLoadedCount - enabledCount);
  const manualDisabledCount = React.useMemo(
    () => displayNodes.filter((node) => !regexExcludedIds.has(canvasNodeId(node)) && isManuallyDisabled(node)).length,
    [displayNodes, regexExcludedIds, isManuallyDisabled]
  );
  const missingSnapshots = response?.sources.filter((source) => source.missingSnapshot).map((source) => source.name) ?? [];

  const updateDisabledSet = React.useCallback(
    (mutate: (next: Set<string>) => void) => {
      const next = new Set(disabledEntries);
      mutate(next);
      onChange(writeDisabledNodes(config, Array.from(next)));
    },
    [disabledEntries, config, onChange]
  );

  const handleToggleNodeEnabled = React.useCallback(
    (node: CanvasNodeSummary, checked: boolean) => {
      const id = canvasNodeId(node);
      updateDisabledSet((next) => {
        if (checked) {
          removeDisabledEntriesForNode(next, node);
        } else {
          next.add(id);
        }
      });
    },
    [updateDisabledSet, removeDisabledEntriesForNode]
  );

  const handleEnableOnlyMatched = () => {
    const matchedIds = new Set(queryMatchedNodes.map((node) => canvasNodeId(node)));
    updateDisabledSet((next) => {
      for (const node of displayNodes) {
        const id = canvasNodeId(node);
        if (matchedIds.has(id)) {
          removeDisabledEntriesForNode(next, node);
        } else {
          next.add(id);
        }
      }
    });
  };

  const handleSetMatchedEnabled = (enabled: boolean) => {
    updateDisabledSet((next) => {
      for (const node of queryMatchedNodes) {
        const id = canvasNodeId(node);
        if (enabled) {
          removeDisabledEntriesForNode(next, node);
        } else {
          next.add(id);
        }
      }
    });
  };

  const handleEnableAll = () => {
    updateDisabledSet((next) => {
      for (const node of displayNodes) {
        removeDisabledEntriesForNode(next, node);
      }
    });
  };

  const handleDisableAll = () => {
    updateDisabledSet((next) => {
      for (const node of displayNodes) {
        next.add(canvasNodeId(node));
      }
    });
  };

  const commitOrder = React.useCallback(
    (nextDisplayOrder: string[]) => {
      const nextCanvas = rebuildCanvasOrder(nextDisplayOrder, loadedRefs, []);
      setCanvasOrder(nextCanvas);
      // 画布卡片身份就是顺序条目：普通节点是指纹，信息节点是「名称 + 指纹」。
      // 逐卡位置都要写进 nodeOrder —— 再按指纹折叠的话，同一监控源的几台服务器
      // 只剩一个条目，重新加载会整组回到源顺序，拖动等于白做。
      onChange(
        writeNodeOrder(
          config,
          mergeOrderWithCanvas(savedOrder, canvasOrderToEntries(nextCanvas), loadedRefs)
        )
      );
    },
    [config, loadedRefs, onChange, savedOrder]
  );

  const handleReorder = (nextVisible: string[]) => {
    commitOrder(
      applyVisibleOrder(displayNodes.map((node) => canvasNodeId(node)), visibleIds, nextVisible)
    );
  };

  const handleAutoRegion = () => {
    commitOrder(autoOrderByRegion(displayNodes));
  };

  const handleReset = async () => {
    // 旧格式的纯指纹条目以及 Reality 旧指纹条目在画布上均对应已有卡片，不计入隐藏条目
    const loadedEntries = new Set(loadedRefs.map((ref) => ref.id));
    const loadedKeys = new Set<string>();
    for (const ref of loadedRefs) {
      loadedKeys.add(ref.key);
      if (ref.legacyKey) loadedKeys.add(ref.legacyKey);
    }
    const hiddenSaved = savedOrder.filter(
      (entry) => !loadedEntries.has(entry) && !loadedKeys.has(entry)
    ).length;
    const confirmed = await confirmDialog({
      title: "清除全部自定义顺序？",
      description:
        hiddenSaved > 0
          ? `列表当前加载 ${loadedRefs.length} 个节点，另有 ${hiddenSaved} 个已保存的排序条目不在当前列表中。重置会把它们一起清掉，全部回到按源顺序，需要点保存才生效。`
          : "所有节点会回到按源顺序排列，需要点保存才生效。",
      confirmText: "重置",
      variant: "warning",
    });
    if (!confirmed) return;
    onChange(writeNodeOrder(config, []));
    setCanvasOrder([]);
    if (!selectedId) return;
    requested.current.clear();
    setLoads({});
    void loadOne(selectedId, { order: "source" }).catch(() => {});
  };

  const changeColumns = (id: string) => {
    const next = Number.parseInt(id, 10) as GridColumns;
    setColumns(next);
    saveGridColumns(next);
  };

  const changeAutoFill = (checked: boolean) => {
    setAutoFill(checked);
    saveAutoFill(checked);
    // 切语义时上一轮的落点高亮必须清掉，否则会留在一个已经交换过的卡片上
    setSwapTargetKey(null);
  };

  const effectiveColumns = narrow ? 2 : columns;
  const heavy = loadedRefs.length > CANVAS_HEAVY_THRESHOLD;

  return (
    <div className="space-y-4 sm:space-y-6">
      <Card>
        <CardHeader className="space-y-1">
          <CardTitle>节点管理</CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            按当前订阅单独开关节点、配置正则批量筛选，并通过拖拽决定 <span className="font-mono text-2xs">proxies</span> 与各策略组的输出顺序；停用或排除的节点不会出现在订阅链接中。
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* 订阅级正则批量筛选（可折叠，不喧宾夺主） */}
          <div className="rounded-xl border border-ink/10 bg-ink/[0.03]">
            <button
              type="button"
              onClick={() => setFilterPanelOpen((open) => !open)}
              aria-expanded={filterPanelOpen}
              className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                <Icon icon={Filter} size="sm" className="text-fg-60" />
                <span className="font-medium text-fg-80">订阅级正则筛选</span>
                {nodeFilter.enabled ? (
                  <Badge variant="secondary" className="tabular-nums">
                    {`已启用 · 排除 ${regexExcludedIds.size} 个`}
                  </Badge>
                ) : (
                  <span className="text-2xs text-fg-45">按名称自动只保留或排除（例如只保留「实验性」）</span>
                )}
              </span>
              <DisclosureChevron open={filterPanelOpen} size="sm" className="shrink-0 text-fg-45" />
            </button>
            <MotionReveal open={filterPanelOpen}>
              <div className="border-t border-ink/10 p-3">
                <SourceNodeFilterEditor
                  title="订阅级正则筛选"
                  switchLabel="启用订阅级正则筛选"
                  switchDescription="按节点原始名称的正则为当前订阅批量保留或排除节点（例如只保留「实验性」），不影响数据源快照和其他订阅。"
                  value={nodeFilter}
                  onChange={(next) => onChange(writeSubscriptionNodeFilter(config, next))}
                  nodes={displayNodes}
                  loadingNodes={state?.status === "loading"}
                  nodesError={state?.status === "error" ? state.message : undefined}
                />
              </div>
            </MotionReveal>
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="按启用状态筛选节点">
                {(
                  [
                    { id: "all", label: "全部", count: actualLoadedCount },
                    { id: "enabled", label: "已启用", count: enabledCount },
                    { id: "disabled", label: "已停用", count: disabledTotalCount },
                  ] as const
                ).map((item) => {
                  const active = statusFilter === item.id;
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      size="sm"
                      variant={active ? "secondary" : "ghost"}
                      aria-pressed={active}
                      onClick={() => setStatusFilter(item.id)}
                      className="h-8 gap-1.5 px-2.5 text-xs"
                    >
                      <span>{item.label}</span>
                      <span className="text-2xs tabular-nums text-fg-45">{item.count}</span>
                    </Button>
                  );
                })}
              </div>
              <SegmentedControl
                label="每行显示几个节点"
                layoutGroupId="node-canvas-columns"
                options={COLUMN_OPTIONS}
                activeId={String(columns)}
                onSelect={changeColumns}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0">
                <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-35">
                  <Icon icon={Search} size="sm" />
                </span>
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索节点名或协议"
                  aria-label="搜索节点"
                  className="h-9 pl-8 text-xs sm:h-9"
                />
              </div>
              {query.trim() && queryMatchedNodes.length > 0 ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleEnableOnlyMatched}
                    title="只保留当前搜索命中的节点，其余节点设为停用"
                  >
                    仅启用匹配 ({queryMatchedNodes.length})
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => handleSetMatchedEnabled(true)}
                  >
                    启用匹配
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => handleSetMatchedEnabled(false)}
                  >
                    关闭匹配
                  </Button>
                </>
              ) : displayNodes.length > 0 ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={manualDisabledCount === 0}
                    onClick={handleEnableAll}
                  >
                    全部启用
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={enabledCount === 0}
                    onClick={handleDisableAll}
                  >
                    全部关闭
                  </Button>
                </>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleAutoRegion}
                disabled={displayNodes.length === 0 || lockedKeys.size > 0}
                title={lockedKeys.size > 0 ? "已锁定节点的位置，先点开锁再整批排序" : undefined}
              >
                <Icon icon={Sparkles} />
                按地区排序
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void handleReset().catch(() => {})}
                disabled={displayNodes.length === 0 || lockedKeys.size > 0}
                title={lockedKeys.size > 0 ? "已锁定节点的位置，先点开锁再重置" : undefined}
              >
                <Icon icon={RotateCcw} />
                重置为源顺序
              </Button>
            </div>
          </div>

          {response && response.sources.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="按源高亮">
              <span className="text-2xs text-fg-35">按源高亮</span>
              {response.sources.map((source) => {
                const active = highlightSourceId === source.id;
                return (
                  <Button
                    key={source.id}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    aria-pressed={active}
                    onClick={() => setHighlightSourceId(active ? null : source.id)}
                  >
                    {source.name}
                    <span className="text-2xs tabular-nums text-fg-45">{source.nodeCount} 节点</span>
                  </Button>
                );
              })}
            </div>
          ) : null}

          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-45" role="status">
            <Icon icon={ArrowDownWideNarrow} size="sm" className="text-fg-45" />
            <span className="tabular-nums">已加载 {actualLoadedCount} 个节点</span>
            {actualLoadedCount > 0 ? (
              <span className="tabular-nums text-2xs text-fg-45">
                {disabledTotalCount > 0
                  ? `· 实际输出 ${enabledCount} 个 · 已停用/排除 ${disabledTotalCount} 个`
                  : infoNodeCount > 0
                    ? `· ${proxyNodeCount} 个代理 · ${infoNodeCount} 个信息/公告`
                    : "· 全部启用"}
              </span>
            ) : null}
            {coverage.truncated > 0 ? (
              <span className="tabular-nums text-warning-note-fg">
                · 另有 {coverage.truncated} 个超出列表上限，按源顺序排在末尾
              </span>
            ) : null}
          </p>

          {actualLoadedCount > 0 && enabledCount === 0 ? (
            <InlineNote tone="danger">
              当前订阅的所有节点均已停用或被正则筛选排除，订阅将无法生成，请至少保留 1 个节点。
            </InlineNote>
          ) : null}

          {heavy ? (
            <InlineNote tone="warning">
              当前列表有 {loadedRefs.length} 个节点，拖拽可能掉帧；建议拆成多条订阅分别管理。
            </InlineNote>
          ) : null}
          {missingSnapshots.length > 0 ? (
            <InlineNote tone="warning">
              {missingSnapshots.join("、")} 暂无可用节点快照，节点列表与订阅输出都会缺这些节点；如源处于失败状态，请先到「数据源」检查链接配置后再重试刷新。
            </InlineNote>
          ) : null}
          {state?.status === "error" ? (
            <InlineNote tone="danger" alert>
              <span className="break-all">{state.message}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-1 h-7 px-2"
                onClick={() => {
                  if (!selectedId) return;
                  requested.current.delete(selectedId);
                  void loadOne(selectedId).catch(() => {});
                }}
              >
                重试
              </Button>
            </InlineNote>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
          <CardTitle className="text-sm">{`节点列表 · ${subscription.name}`}</CardTitle>
          <div className="flex shrink-0 items-center gap-2">
            <p className="hidden text-2xs text-fg-35 sm:block">
              {autoFill
                ? "拖到某个位置时沿途卡片依次让位；点击卡片锁定位置"
                : "拖到另一张卡片上直接交换位置；点击卡片锁定位置"}
            </p>
            <Button
              type="button"
              size="sm"
              variant={autoFill ? "secondary" : "ghost"}
              aria-pressed={autoFill}
              title={
                autoFill
                  ? "自动补位已开启：拖到某个位置时沿途卡片依次让位"
                  : "自动补位已关闭：拖到另一张卡片上直接交换位置"
              }
              onClick={() => changeAutoFill(!autoFill)}
              className="h-7 gap-1.5 px-2"
            >
              <Icon icon={ArrowLeftRight} />
              自动补位
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {!selectedId ? (
            <EmptyState>选一条订阅后，这里会铺出它的节点卡片。</EmptyState>
          ) : state?.status === "loading" || !state ? (
            <p className="py-6 text-center text-xs text-fg-45">正在读取节点…</p>
          ) : state.status === "error" ? (
            <EmptyState>读取节点失败，按上面的提示重试。</EmptyState>
          ) : loadedNodes.length === 0 ? (
            <EmptyState>这条订阅还没有可管理的节点快照。先去「数据源」刷新源，再回到这里。</EmptyState>
          ) : visibleNodes.length === 0 ? (
            <EmptyState
              action={
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setQuery("");
                    setStatusFilter("all");
                  }}
                >
                  清除筛选
                </Button>
              }
            >
              {query.trim() ? `没有匹配「${query.trim()}」的节点。` : "当前状态下没有节点。"}
            </EmptyState>
          ) : (
            <div className="stable-scrollbar max-h-[65dvh] overflow-y-auto pr-1">
              <SortableGrid
                ids={visibleIds}
                onReorder={handleReorder}
                mode={autoFill ? "insert" : "swap"}
                locked={lockedKeys}
                onOverChange={autoFill ? undefined : setSwapTargetKey}
                labelOf={(id) => nodeById.get(id)?.name ?? id}
                className="gap-2.5"
                style={{ gridTemplateColumns: `repeat(${effectiveColumns}, minmax(0, 1fr))` }}
              >
              {(() => {
                const showSourceName =
                  new Set(loadedNodes.map((item) => item.sourceName).filter(Boolean)).size > 1;
                return renderedNodes.map((node) => {
                  const id = canvasNodeId(node);
                  const index = orderIndexById.get(id) ?? -1;
                  const highlighted = highlightSourceId !== null && highlightSourceId === node.sourceId;
                  const locked = lockedKeys.has(id);
                  const excludedByRule = regexExcludedIds.has(id);
                  const manualDisabled = isManuallyDisabled(node);
                  const effectiveEnabled = !excludedByRule && !manualDisabled;
                  // 锁定的卡片不参与交换，别用落点描边暗示它能换
                  const swapTarget = !autoFill && !locked && swapTargetKey === id;
                  const cardTitle = `${node.name}${node.renamed ? `（原名：${node.originName}）` : ""} · ${
                    excludedByRule
                      ? "已被正则筛选排除"
                      : manualDisabled
                        ? "已停用（不输出到订阅）"
                        : locked
                          ? "已锁定位置，点击解锁"
                          : "点击锁定位置，按住拖动排序"
                  }`;
                  return (
                    <SortableItem
                      key={id}
                      id={id}
                      label={node.name}
                      activator="card"
                      disabled={locked}
                      onTap={() => toggleLock(id)}
                    >
                      <div
                        data-locked={locked ? "true" : undefined}
                        data-node-disabled={!effectiveEnabled ? "true" : undefined}
                        title={cardTitle}
                        onMouseEnter={(event) => {
                          const rect = event.currentTarget.getBoundingClientRect();
                          const left = Math.min(
                            Math.max(12, rect.left),
                            Math.max(12, window.innerWidth - 284)
                          );
                          const above = rect.top > 80;
                          setHoveredTooltip({
                            name: node.name,
                            originName: node.renamed ? node.originName : undefined,
                            above,
                            y: above ? window.innerHeight - rect.top + 6 : rect.bottom + 6,
                            left,
                          });
                        }}
                        onMouseLeave={() => setHoveredTooltip(null)}
                        onPointerDown={() => setHoveredTooltip(null)}
                        className={cn(
                          "group relative flex h-full flex-col gap-2 rounded-xl border bg-surface px-3 py-2.5",
                          "transition-colors duration-200 hover:border-card-border-hover",
                          !effectiveEnabled
                            ? "border-dashed border-ink/15 bg-ink/[0.02] opacity-75"
                            : swapTarget
                              ? "border-focus-ring bg-ink/5"
                              : locked
                                ? "border-dashed border-card-border-hover bg-ink/5"
                                : node.infoNode
                                  ? "border-dashed border-ink/15 bg-ink/[0.03]"
                                  : highlighted
                                    ? "border-card-border-hover bg-ink/5"
                                    : "border-card-border"
                        )}
                      >
                        <div className="flex items-start gap-1.5">
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-xs font-medium",
                              effectiveEnabled ? "text-fg" : "text-fg-45 line-through"
                            )}
                            title={node.renamed ? `${node.name}（原名：${node.originName}）` : node.name}
                          >
                            {node.name}
                          </span>
                          {locked ? (
                            <span className="shrink-0 text-fg-45" aria-hidden="true">
                              <Icon icon={Lock} size="xs" />
                            </span>
                          ) : null}
                          <span className="shrink-0 text-2xs tabular-nums text-fg-45">{index + 1}</span>
                        </div>
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 flex-wrap items-center gap-1">
                            <ProtocolBadge type={node.type} />
                            {showSourceName && node.sourceName ? (
                              <span className="truncate text-2xs text-fg-45" title={node.sourceName}>
                                {node.sourceName}
                              </span>
                            ) : null}
                            {excludedByRule ? (
                              <Badge variant="outline" title="已被订阅级正则筛选排除">
                                规则排除
                              </Badge>
                            ) : null}
                            {node.infoNode ? <Badge variant="outline">信息</Badge> : null}
                            {node.chainLanding ? <Badge variant="outline">链落地</Badge> : null}
                          </div>
                          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- 隔离内部开关事件，避免冒泡触发卡片拖拽或锁定 */}
                          <div
                            className="shrink-0"
                            onClick={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                          >
                            <Switch
                              aria-label={effectiveEnabled ? `停用节点 ${node.name}` : `启用节点 ${node.name}`}
                              title={
                                excludedByRule
                                  ? "已被订阅级正则筛选规则排除，请在上方正则筛选中调整"
                                  : effectiveEnabled
                                    ? "当前已启用，点击停用（不输出到此订阅）"
                                    : "当前已停用，点击重新启用"
                              }
                              checked={effectiveEnabled}
                              disabled={excludedByRule}
                              onCheckedChange={(checked) => handleToggleNodeEnabled(node, checked)}
                            />
                          </div>
                        </div>
                      </div>
                    </SortableItem>
                  );
                });
              })()}
              </SortableGrid>
              {hiddenCanvasCount > 0 ? (
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2 border-t border-ink/10 pt-3">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setRenderLimit((current) => current + 48)}
                  >
                    再显示 {Math.min(48, hiddenCanvasCount)} 张（剩余 {hiddenCanvasCount} 张）
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setRenderLimit(visibleNodes.length)}
                  >
                    展开全部 {visibleNodes.length} 张
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>

      {hoveredTooltip && typeof document !== "undefined"
        ? createPortal(
            <div
              role="tooltip"
              style={
                hoveredTooltip.above
                  ? { bottom: hoveredTooltip.y, left: hoveredTooltip.left }
                  : { top: hoveredTooltip.y, left: hoveredTooltip.left }
              }
              className="pointer-events-none fixed z-50 max-w-[17rem] rounded-lg border border-card-border bg-header px-2.5 py-1.5 text-xs text-fg shadow-(--popover-shadow)"
            >
              <p className="break-all font-medium">{hoveredTooltip.name}</p>
              {hoveredTooltip.originName ? (
                <p className="mt-0.5 break-all text-2xs text-fg-45">
                  原名：{hoveredTooltip.originName}
                </p>
              ) : null}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
