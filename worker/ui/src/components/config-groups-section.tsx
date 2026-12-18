import * as React from "react";
import { Gauge } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Input } from "@subboost/ui/components/ui/input";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { resolveRuleMode } from "@subboost/core/generator/dns";
import { mergeSourceNodesForGroupPreview } from "../lib/proxy-group-members";
import type { ConfigRecord } from "../lib/rule-editor";
import type { SourceDto, SourceNodesResponse } from "../lib/types";
import { BuiltinProxyGroupsCard, CustomProxyGroupsCard } from "./config-rules-groups";

export type ConfigGroupsSectionProps = {
  config: ConfigRecord;
  sources?: SourceDto[];
  onLoadNodes?: (sourceId: string) => Promise<SourceNodesResponse>;
  onChange: (next: ConfigRecord) => void;
};

function readFlag(config: ConfigRecord, field: string, fallback: boolean): boolean {
  const value = config[field];
  return typeof value === "boolean" ? value : fallback;
}

function readUrlTestTolerance(config: ConfigRecord): string {
  return typeof config.urlTestTolerance === "number" ? String(config.urlTestTolerance) : "";
}

function setUrlTestTolerance(config: ConfigRecord, text: string): ConfigRecord {
  const digits = text.replace(/\D/g, "").slice(0, 4);
  if (!digits || Number(digits) === 0) {
    const { urlTestTolerance: _dropped, ...rest } = config;
    return rest;
  }
  return { ...config, urlTestTolerance: Number(digits) };
}

/** 订阅工作台 → 策略组（测速通用参数 + 内置分流代理组 + 自定义代理组） */
export function ConfigGroupsSection({
  config,
  sources = [],
  onLoadNodes,
  onChange,
}: ConfigGroupsSectionProps) {
  const [loadedBySourceId, setLoadedBySourceId] = React.useState<Record<string, SourceNodesResponse>>({});
  const [loadingNodes, setLoadingNodes] = React.useState(false);
  const [nodesError, setNodesError] = React.useState<string | null>(null);
  const loadedIdsRef = React.useRef<Set<string>>(new Set());
  const inflightRef = React.useRef(false);

  const loadAllSourceNodes = React.useCallback(
    async (force: boolean) => {
      if (!onLoadNodes) return;
      const enabled = sources.filter((source) => source.enabled);
      const targets = force ? enabled : enabled.filter((source) => !loadedIdsRef.current.has(source.id));
      if (targets.length === 0 || inflightRef.current) return;

      inflightRef.current = true;
      setLoadingNodes(true);
      setNodesError(null);
      try {
        const entries = await Promise.all(
          targets.map(async (source) => [source.id, await onLoadNodes(source.id)] as const)
        );
        for (const [id] of entries) loadedIdsRef.current.add(id);
        setLoadedBySourceId((current) => {
          const next = { ...current };
          for (const [id, data] of entries) next[id] = data;
          return next;
        });
      } catch (err) {
        setNodesError(err instanceof Error ? err.message : "读取节点失败，请稍后重试。");
      } finally {
        inflightRef.current = false;
        setLoadingNodes(false);
      }
    },
    [onLoadNodes, sources]
  );

  const ensureNodesLoaded = React.useCallback(() => {
    void loadAllSourceNodes(false);
  }, [loadAllSourceNodes]);

  const reloadNodes = React.useCallback(() => {
    void loadAllSourceNodes(true);
  }, [loadAllSourceNodes]);

  const mergedNodes = React.useMemo(
    () => mergeSourceNodesForGroupPreview(sources, loadedBySourceId),
    [sources, loadedBySourceId]
  );

  const clashMode = resolveRuleMode(config) === "clash-meta";

  return (
    <div className="space-y-4 sm:space-y-6">
      <Card>
        <CardHeader className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <Icon icon={Gauge} size="md" className="text-primary-300" />
            测速通用参数
          </CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            作用于所有自动测速、故障转移与负载均衡策略组。
          </p>
        </CardHeader>
        <CardContent className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-start">
          <SwitchField
            label="测速分组只在被使用时测速（lazy）"
            description="打开后 url-test、fallback、load-balance 分组不再按固定间隔探测全部节点，后台连接明显减少（默认关闭）。"
            checked={readFlag(config, "urlTestLazy", false)}
            onCheckedChange={(checked) => onChange({ ...config, urlTestLazy: checked })}
          />
          <FormField
            label="测速切换容差（ms）"
            description="0–5000，留空或 0 按最低延迟直接切换。"
          >
            <Input
              value={readUrlTestTolerance(config)}
              inputMode="numeric"
              onChange={(event) => onChange(setUrlTestTolerance(config, event.target.value))}
              placeholder="0"
              aria-label="测速切换容差"
              className="font-mono text-xs"
            />
          </FormField>
        </CardContent>
      </Card>

      <BuiltinProxyGroupsCard
        config={config}
        clashMode={clashMode}
        sources={sources}
        nodes={mergedNodes}
        loadingNodes={loadingNodes}
        nodesError={nodesError}
        onEnsureNodesLoaded={ensureNodesLoaded}
        onReloadNodes={onLoadNodes ? reloadNodes : undefined}
        onChange={onChange}
      />

      <CustomProxyGroupsCard
        config={config}
        sources={sources}
        nodes={mergedNodes}
        loadingNodes={loadingNodes}
        nodesError={nodesError}
        onEnsureNodesLoaded={ensureNodesLoaded}
        onReloadNodes={onLoadNodes ? reloadNodes : undefined}
        onChange={onChange}
      />
    </div>
  );
}
