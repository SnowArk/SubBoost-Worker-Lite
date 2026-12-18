import * as React from "react";
import { RefreshCw } from "lucide-react";
import { isSubscriptionInfoNodeName } from "@subboost/core/subscription/info-node-name";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Icon } from "@subboost/ui/components/ui/icon";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Button } from "@subboost/ui/components/ui/button";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { ProtocolBadge } from "@subboost/ui/components/ui/protocol-badge";
import { cn } from "@subboost/ui/lib/utils";
import { formatCount, formatRelativeTime } from "../lib/format";
import type { SourceNodesResponse } from "../lib/types";

/** 仪表板上「源健康」行展开后的节点加载状态 */
export type SourceNodesLoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: SourceNodesResponse };

/** 单次渲染的节点条数，节点多的源分批展开，避免一次渲染几百行 */
export const INLINE_NODE_PAGE = 30;

export type SourceNodesInlineProps = {
  state: SourceNodesLoadState;
  /** 重新读取该源的节点（读取失败时重试，或就地刷新预览） */
  onRetry?: () => void;
  /** 顶部是否显示就地重载图标；当外层行头已有单源刷新按钮时可关闭避免重复 */
  showReload?: boolean;
  /** 跳到源管理页做改名等操作 */
  onOpenSourceManager?: () => void;
  emptyHint?: string;
};

/**
 * 只读的节点预览列表，供概览页内联展开使用。
 */
export function SourceNodesInline({
  state,
  onRetry,
  showReload = true,
  onOpenSourceManager,
  emptyHint = "还没有节点快照，先刷新一次即可看到节点。",
}: SourceNodesInlineProps) {
  const [limit, setLimit] = React.useState(INLINE_NODE_PAGE);

  if (state.status === "loading") {
    return (
      <div className="space-y-2" aria-busy="true">
        {[0, 1, 2].map((index) => (
          <div key={index} className="skeleton h-9 w-full animate-shimmer" aria-hidden="true" />
        ))}
        <p className="text-2xs text-fg-45">正在读取节点…</p>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger-note-border bg-danger-note-bg px-3 py-2">
        <p className="min-w-0 break-words text-xs text-danger-note-fg">{state.message}</p>
        {onRetry ? (
          <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
            <Icon icon={RefreshCw} />
            重试
          </Button>
        ) : null}
      </div>
    );
  }

  const { data } = state;
  const nodes = data.nodes;
  const infoCount = nodes.filter(
    (node) => node.type === "direct" || isSubscriptionInfoNodeName(node.name)
  ).length;
  const visible = nodes.slice(0, limit);
  const hidden = nodes.length - visible.length;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-2xs text-fg-45">
          共 {formatCount(data.nodeCount)} 个可用节点
          {infoCount > 0 ? `（含 ${formatCount(infoCount)} 个信息节点）` : ""}
          {data.excludedCount && data.excludedCount > 0
            ? ` · 已过滤 ${formatCount(data.excludedCount)} 个`
            : ""}
          {data.renamedCount > 0 ? ` · 已改名 ${formatCount(data.renamedCount)} 个` : ""}
          {data.fetchedAt ? ` · 抓取于 ${formatRelativeTime(data.fetchedAt)}` : ""}
          {data.nodeCount > nodes.length ? ` · 仅列出前 ${formatCount(nodes.length)} 个` : ""}
        </p>
        <div className="flex items-center gap-1">
          {onOpenSourceManager && nodes.length > 0 ? (
            <Button type="button" variant="ghost" size="sm" onClick={onOpenSourceManager}>
              去改名
            </Button>
          ) : null}
          {onRetry && showReload ? (
            <IconButton label="重新读取节点" variant="ghost" onClick={onRetry}>
              <Icon icon={RefreshCw} />
            </IconButton>
          ) : null}
        </div>
      </div>

      {nodes.length === 0 ? (
        <EmptyState className="px-3 py-4 text-2xs">{emptyHint}</EmptyState>
      ) : (
        <ul className="max-h-[42dvh] space-y-1 overflow-y-auto pr-1 sm:max-h-[260px]">
          {visible.map((node, index) => {
            const isInfo = node.type === "direct" || isSubscriptionInfoNodeName(node.name);
            const displayName = node.name || "未命名节点";
            const serverLabel = node.server ? `${node.server}${node.port ? `:${node.port}` : ""}` : "";
            const subLine = node.renamed
              ? [node.originName ? `原名 ${node.originName}` : "", serverLabel].filter(Boolean).join(" · ")
              : serverLabel;
            return (
              <li
                key={node.key}
                className={cn(
                  "animate-settle-in flex items-center gap-2 rounded-lg border px-2.5 py-1.5",
                  isInfo
                    ? "border-dashed border-ink/15 bg-ink/[0.03]"
                    : node.renamed
                      ? "border-primary-500/30 bg-primary-500/10"
                      : "border-ink/10 bg-ink/5"
                )}
                style={{ animationDelay: `${Math.min(index, 8) * 25}ms` }}
              >
                <ProtocolBadge type={node.type} className="shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <p
                      title={displayName}
                      className={cn(
                        "min-w-0 truncate text-xs",
                        isInfo
                          ? "text-fg-60"
                          : node.renamed
                            ? "text-primary-200"
                            : "text-fg-80"
                      )}
                    >
                      {displayName}
                    </p>
                    {isInfo ? (
                      <Badge variant="outline" className="shrink-0">
                        信息
                      </Badge>
                    ) : null}
                  </div>
                  {subLine ? (
                    <p title={subLine} className="mt-0.5 truncate text-2xs text-fg-45">
                      {subLine}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {hidden > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full"
          onClick={() => setLimit((current) => current + INLINE_NODE_PAGE)}
        >
          再显示 {formatCount(Math.min(INLINE_NODE_PAGE, hidden))} 个
        </Button>
      ) : null}

      {data.parseErrors.length > 0 ? (
        <InlineNote variant="plain">
          {formatCount(data.parseErrors.length)} 条节点解析失败：
          {data.parseErrors.slice(0, 2).join("；")}
        </InlineNote>
      ) : null}
    </div>
  );
}
