import * as React from "react";
import { Check } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { Icon } from "@subboost/ui/components/ui/icon";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { MotionItem, MotionList } from "@subboost/ui/motion/motion-list";
import { cn } from "@subboost/ui/lib/utils";
import { EMPTY_SUBSCRIPTION_NODE_NAME } from "@subboost/core/subscription/empty-subscription-node";
import type {
  SourceDto,
  SubscriptionMonitorNodesResponse,
  SubscriptionSourceMode,
} from "../lib/types";

export type SubscriptionMetaDraft = {
  name: string;
  sourceMode: SubscriptionSourceMode;
  sourceIds: string[];
  monitorNodeIds: string[];
};

export type ConfigSourcesSectionProps = {
  draft: SubscriptionMetaDraft;
  sources: SourceDto[];
  danglingCount: number;
  monitorNodeOptions: SubscriptionMonitorNodesResponse["nodes"];
  monitorNodesLoading: boolean;
  nameError?: string | null;
  onChange: (next: SubscriptionMetaDraft) => void;
};

function SourceToggleCard({
  name,
  kindLabel,
  enabled,
  checked,
  onToggle,
}: {
  name: string;
  kindLabel: string;
  enabled: boolean;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={checked}
      className={cn(
        "flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left text-sm transition-[border-color,background-color,color] duration-200",
        checked
          ? "border-primary-500/50 bg-primary-500/20 text-fg"
          : "border-ink/10 bg-ink/5 text-fg-70 hover:border-ink/20 hover:bg-ink/10"
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className={cn(
            "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
            checked ? "border-primary-500 bg-primary-500/70" : "border-ink/25"
          )}
        >
          {checked ? <Icon icon={Check} size="xs" className="text-fg" /> : null}
        </span>
        <span className="min-w-0 truncate">{name}</span>
      </span>
      <span className="shrink-0 text-xs text-fg-45">
        {kindLabel}
        {enabled ? "" : " · 不进订阅"}
      </span>
    </button>
  );
}

/** 订阅工作台 → 绑定源与基础信息 */
export function ConfigSourcesSection({
  draft,
  sources,
  danglingCount,
  monitorNodeOptions,
  monitorNodesLoading,
  nameError,
  onChange,
}: ConfigSourcesSectionProps) {
  const boundNormalSources = React.useMemo(
    () => sources.filter((source) => source.kind !== "monitor"),
    [sources]
  );
  const boundMonitorSources = React.useMemo(
    () => sources.filter((source) => source.kind === "monitor"),
    [sources]
  );

  const bindAllSources = draft.sourceMode === "all";

  const toggleSource = (id: string) => {
    const nextIds = draft.sourceIds.includes(id)
      ? draft.sourceIds.filter((item) => item !== id)
      : [...draft.sourceIds, id];
    onChange({ ...draft, sourceIds: nextIds });
  };

  const toggleMonitorNode = (value: string) => {
    const nextIds = draft.monitorNodeIds.includes(value)
      ? draft.monitorNodeIds.filter((item) => item !== value)
      : [...draft.monitorNodeIds, value];
    onChange({ ...draft, monitorNodeIds: nextIds });
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <Card>
        <CardHeader className="space-y-1">
          <CardTitle>基础信息与绑定源</CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            修改名称、绑定数据源或监控节点白名单不会改变订阅链接，点击底部保存后生效。
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label="订阅名称" required error={nameError ?? undefined} className="sm:max-w-md">
            <Input
              value={draft.name}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
              placeholder="例如：默认订阅"
            />
          </FormField>

          <div className="space-y-2.5">
            <p className="text-sm font-medium text-fg-80">绑定数据源</p>
            <SwitchField
              checked={bindAllSources}
              onCheckedChange={(checked) =>
                onChange({ ...draft, sourceMode: checked ? "all" : "explicit" })
              }
              label="聚合全部启用源"
              description="打开时聚合所有启用的源；关掉可以逐个勾选，一个都不勾时订阅只输出一个提示节点，不会退化成全部启用源。"
            />

            {bindAllSources ? (
              <p className="text-xs text-fg-45">
                当前共有 {sources.length} 个数据源，其中{" "}
                {sources.filter((source) => source.enabled).length} 个参与订阅。
              </p>
            ) : (
              <div className="space-y-3 pt-1">
                {danglingCount > 0 ? (
                  <InlineNote tone="warning">
                    该订阅原本还挂着 {danglingCount} 个已被删除的源（下方列表不再显示它们），保存后将自动清理。
                  </InlineNote>
                ) : null}
                {draft.sourceIds.length === 0 ? (
                  <InlineNote tone="danger">
                    没有勾选任何源：订阅里只会有一个「{EMPTY_SUBSCRIPTION_NODE_NAME}」提示节点。
                  </InlineNote>
                ) : null}

                {boundNormalSources.length > 0 ? (
                  <MotionList as="div" className="grid gap-2 sm:grid-cols-2" mode="sync">
                    {boundNormalSources.map((source) => (
                      <MotionItem as="div" key={source.id} itemKey={source.id}>
                        <SourceToggleCard
                          name={source.name}
                          kindLabel={source.kind === "remote" ? "远程" : "手动"}
                          enabled={source.enabled}
                          checked={draft.sourceIds.includes(source.id)}
                          onToggle={() => toggleSource(source.id)}
                        />
                      </MotionItem>
                    ))}
                  </MotionList>
                ) : null}

                {boundMonitorSources.length > 0 ? (
                  <div className="space-y-2">
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      className="flex items-center gap-3 pt-1"
                    >
                      <span aria-hidden="true" className="h-px flex-1 bg-ink/10" />
                      <span className="shrink-0 text-2xs font-medium text-fg-45">监控源</span>
                      <span aria-hidden="true" className="h-px flex-1 bg-ink/10" />
                    </div>
                    <p className="text-2xs text-fg-45">
                      监控源产出的是流量信息节点，不是可连接的代理节点。
                    </p>
                    <MotionList as="div" className="grid gap-2 sm:grid-cols-2" mode="sync">
                      {boundMonitorSources.map((source) => (
                        <MotionItem as="div" key={source.id} itemKey={source.id}>
                          <SourceToggleCard
                            name={source.name}
                            kindLabel="监控"
                            enabled={source.enabled}
                            checked={draft.sourceIds.includes(source.id)}
                            onToggle={() => toggleSource(source.id)}
                          />
                        </MotionItem>
                      ))}
                    </MotionList>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="space-y-1">
          <CardTitle>服务器监控节点白名单</CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            监控源里一台服务器就是一个节点。勾选后只有这几台会出现在这条订阅里；一个都不勾表示全部。
          </p>
        </CardHeader>
        <CardContent className="space-y-2.5">
          {monitorNodesLoading ? (
            <p className="text-xs text-fg-45">正在读取监控节点…</p>
          ) : monitorNodeOptions.length === 0 ? (
            <p className="text-xs text-fg-45">
              这条订阅没有绑定已启用的监控源，或监控源还没有刷新过。
            </p>
          ) : (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                {monitorNodeOptions.map((node) => {
                  const value = node.serverId ?? node.name;
                  const checked = draft.monitorNodeIds.includes(value);
                  return (
                    <button
                      key={`${node.sourceId}-${value}`}
                      type="button"
                      onClick={() => toggleMonitorNode(value)}
                      aria-pressed={checked}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-xl border px-4 py-2.5 text-left text-sm transition-[border-color,background-color,color] duration-200",
                        checked
                          ? "border-primary-500/50 bg-primary-500/20 text-fg"
                          : "border-ink/10 bg-ink/5 text-fg-70 hover:border-ink/20 hover:bg-ink/10"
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
                      <span className="min-w-0 flex-1 break-all">{node.name}</span>
                      <span className="shrink-0 text-2xs text-fg-45">{node.sourceName}</span>
                    </button>
                  );
                })}
              </div>
              <p className="text-2xs text-fg-45">
                已选 {draft.monitorNodeIds.length} / {monitorNodeOptions.length}
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
