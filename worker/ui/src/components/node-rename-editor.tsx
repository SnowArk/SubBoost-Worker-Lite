import * as React from "react";
import { RotateCcw, Search } from "lucide-react";
import { isSubscriptionInfoNodeName } from "@subboost/core/subscription/info-node-name";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { Input } from "@subboost/ui/components/ui/input";
import { ProtocolBadge } from "@subboost/ui/components/ui/protocol-badge";
import { MotionItem, MotionList } from "@subboost/ui/motion/motion-list";
import { cn } from "@subboost/ui/lib/utils";
import type { NodeRenames, NodeSummary } from "../lib/types";

export type NodeRenameEditorProps = {
  nodes: NodeSummary[];
  renames: NodeRenames;
  onChange: (next: NodeRenames) => void;
  loading?: boolean;
  emptyHint?: string;
  maxHeightClassName?: string;
  className?: string;
};

/**
 * 改名表的键。
 *
 * 监控信息节点的内容指纹完全相同，用 `key` 改名会把整源所有服务器改成同一个名字；
 * 后端按 `nodeOrderEntry`（普通节点 = 指纹，信息节点 = 原名 + 指纹）存改名，
 * 这里必须用同一个键，否则保存后一条都对不上。
 */
function renameKeyOf(node: NodeSummary): string {
  return node.renameKey ?? node.key;
}

function matchesQuery(node: NodeSummary, query: string): boolean {
  if (!query) return true;
  const haystack = `${node.name} ${node.originName} ${node.type} ${node.server ?? ""}`.toLowerCase();
  return haystack.includes(query);
}

/**
 * 节点列表 + 逐节点改名。
 * 名称留空或改回原名时会自动移除覆盖项，避免存一堆无效映射。
 */
export function NodeRenameEditor({
  nodes,
  renames,
  onChange,
  loading = false,
  emptyHint = "还没有解析到节点。",
  maxHeightClassName = "max-h-[320px]",
  className,
}: NodeRenameEditorProps) {
  const [query, setQuery] = React.useState("");
  const [limit, setLimit] = React.useState(40);
  React.useEffect(() => {
    setLimit(40);
  }, [query]);
  /**
   * 输入框的临时值。
   *
   * `renames` 里不保留「改成原名」这种空操作，所以输入框不能直接由它派生：
   * 用户把原名粘进来准备改一改时，值会立刻等于原名、条目被删，输入框随即清空，
   * 根本没法在原名基础上编辑。草稿让「等于原名」成为一个合法的中间态，
   * 失焦时再收敛回空。
   */
  const [draft, setDraft] = React.useState<Record<string, string>>({});
  const savedRenameOf = React.useCallback(
    (node: NodeSummary): string | undefined => {
      const key = renameKeyOf(node);
      if (renames[key] !== undefined) return renames[key];
      if (node.legacyKey && renames[node.legacyKey] !== undefined) return renames[node.legacyKey];
      return undefined;
    },
    [renames]
  );
  const valueOf = (node: NodeSummary): string => {
    const key = renameKeyOf(node);
    return draft[key] ?? savedRenameOf(node) ?? "";
  };
  const normalizedQuery = query.trim().toLowerCase();
  const visible = React.useMemo(
    () => nodes.filter((node) => matchesQuery(node, normalizedQuery)),
    [nodes, normalizedQuery]
  );
  const pagedVisible = React.useMemo(() => visible.slice(0, limit), [visible, limit]);
  const hiddenByPage = Math.max(0, visible.length - pagedVisible.length);
  const renamedCount = React.useMemo(
    () => nodes.filter((node) => Boolean(savedRenameOf(node))).length,
    [nodes, savedRenameOf]
  );

  const setName = (node: NodeSummary, rawValue: string) => {
    const key = renameKeyOf(node);
    setDraft((current) => ({ ...current, [key]: rawValue }));
    const value = rawValue.trim();
    const next: NodeRenames = { ...renames };
    if (node.legacyKey && node.legacyKey !== key) delete next[node.legacyKey];
    // 等于原名等价于没改：不写进 renames，但草稿保留，用户还能继续编辑
    if (!value || value === node.originName.trim()) delete next[key];
    else next[key] = value;
    onChange(next);
  };

  /** 失焦收敛：空值与「仍是原名」的草稿不再留在输入框里，视觉上回到未改名 */
  const commitDraft = (node: NodeSummary) => {
    const key = renameKeyOf(node);
    setDraft((current) => {
      const value = (current[key] ?? "").trim();
      if (value && value !== node.originName.trim()) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const infoCount = React.useMemo(
    () =>
      nodes.filter((node) => node.type === "direct" || isSubscriptionInfoNodeName(node.name)).length,
    [nodes]
  );

  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-fg-45">
          共 {nodes.length} 个节点
          {infoCount > 0 ? `（含 ${infoCount} 个信息节点）` : ""}
          {renamedCount > 0 ? ` · 已改名 ${renamedCount} 个` : ""}
        </p>
        {nodes.length > 6 ? (
          // 窄屏铺满一行：固定 14rem 宽在 320px 屏上会溢出弹窗
          <div className="relative w-full sm:w-56">
            <Icon
              icon={Search}
              size="sm"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-45"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索名称 / 协议 / 服务器"
              aria-label="搜索节点"
              className="h-9 pl-8 text-base sm:h-8 sm:text-xs"
            />
          </div>
        ) : null}
      </div>

      {loading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((index) => (
            <div key={index} className="skeleton h-10 w-full animate-shimmer" aria-hidden="true" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          className="px-3 py-6 text-xs"
          action={
            nodes.length > 0 && query.trim() ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => setQuery("")}>
                清除搜索
              </Button>
            ) : undefined
          }
        >
          {nodes.length === 0 ? emptyHint : `没有匹配「${query.trim()}」的节点。`}
        </EmptyState>
      ) : (
        <MotionList
          as="ul"
          className={cn("stable-scrollbar space-y-1.5 overflow-y-auto pr-1", maxHeightClassName)}
          animateOnMount
          /* 搜索过滤会一次移除多条，popLayout 让剩余项立即补位，不会留下空档 */
          mode="popLayout"
        >
          {pagedVisible.map((node) => {
            const renameKey = renameKeyOf(node);
            const renamed = Boolean(savedRenameOf(node));
            // 服务端的 renamed 也包含规则改名：规则命中的节点同样要显示「原名」，
            // 否则用户在列表里只看到一个空输入框，不知道当前生效的是什么名字。
            const showsOrigin = node.renamed || renamed;
            // 原名 + 服务器合成一行：窄屏省略显示，悬停 title 给出完整内容
            const originLabel = `${showsOrigin ? "原名 " : ""}${node.originName || "—"}${
              node.server ? ` · ${node.server}${node.port ? `:${node.port}` : ""}` : ""
            }`;
            const isInfo = node.type === "direct" || isSubscriptionInfoNodeName(node.name);
            return (
              <MotionItem
                key={renameKey}
                itemKey={renameKey}
                /* 入场只淡入（不位移），滚动容器内也不会撑出滚动条 */
                className={cn(
                  "flex items-center gap-2 rounded-xl border px-2.5 py-2 transition-colors",
                  isInfo
                    ? "border-dashed border-ink/15 bg-ink/[0.03]"
                    : renamed
                      ? "border-primary-500/40 bg-primary-500/10"
                      : "border-ink/10 bg-ink/5"
                )}
              >
                <ProtocolBadge type={node.type} className="shrink-0" />
                <div className="min-w-0 flex-1">
                  {/* 原名（含服务器）在上作为说明，输入框（节点名）在下作为主体 */}
                  <div className="mb-1 flex items-baseline gap-1.5">
                    {/* 这一行刻意单行省略；长原名靠 title 看全 */}
                    <p className="min-w-0 truncate text-2xs text-fg-45" title={originLabel}>
                      {originLabel}
                    </p>
                    {isInfo ? (
                      <Badge variant="outline" className="shrink-0">
                        信息
                      </Badge>
                    ) : null}
                    {node.renameSource === "template" ? (
                      <Badge variant="outline" className="shrink-0">
                        模板
                      </Badge>
                    ) : null}
                  </div>
                  <Input
                    value={valueOf(node)}
                    onChange={(event) => setName(node, event.target.value)}
                    onBlur={() => commitDraft(node)}
                    placeholder={
                      node.renameSource === "template" && !renamed ? node.name : "填入新名称"
                    }
                    aria-label={`重命名节点 ${node.originName || node.key}`}
                    className="h-9 text-base sm:h-8 sm:text-sm"
                  />
                </div>
                {renamed ? (
                  <IconButton
                    label={`恢复 ${node.originName || node.key} 的原名`}
                    variant="ghost"
                    onClick={() => setName(node, "")}
                    className="min-h-9 min-w-9"
                  >
                    <Icon icon={RotateCcw} />
                  </IconButton>
                ) : null}
              </MotionItem>
            );
          })}
        </MotionList>
      )}

      {hiddenByPage > 0 ? (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setLimit((current) => current + 40)}
          >
            再显示 {Math.min(40, hiddenByPage)} 个（剩余 {hiddenByPage} 个）
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setLimit(visible.length)}>
            展开全部 {visible.length} 个
          </Button>
        </div>
      ) : null}

      {nodes.length > visible.length ? (
        <p className="text-2xs text-fg-35">
          已隐藏 {nodes.length - visible.length} 个不匹配的节点。
        </p>
      ) : null}
    </div>
  );
}
