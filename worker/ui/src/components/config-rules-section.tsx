/**
 * 生成配置 → 规则与分流代理组。
 *
 * 采用原版 subboost 的模块化分流代理组体系（36 个内置分流组 + .mrs 规则集 + 自定义代理组），
 * 同时保留「通用规则 / Clash 专用」模式开关以兼容非 mihomo 内核。
 */
import * as React from "react";
import { ListOrdered } from "lucide-react";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { Icon } from "@subboost/ui/components/ui/icon";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { cn } from "@subboost/ui/lib/utils";
import { DisclosureChevron } from "@subboost/ui/motion/disclosure-chevron";
import { MotionReveal } from "@subboost/ui/motion/motion-list";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import { DEFAULT_SUBBOOST_CONFIG } from "@subboost/core/config/defaults";
import { resolveRuleMode, type RuleMode } from "@subboost/core/generator/dns";
import { readRuleProviderBaseUrl, setRuleProviderBaseUrl } from "../lib/proxy-group-editor";
import { mergeSourceNodesForGroupPreview } from "../lib/proxy-group-members";
import {
  buildRuleEditorView,
  deleteCustomRule,
  deleteCustomRuleSet,
  getEnabledModuleIds,
  importCustomEntries,
  readCustomRules,
  type ConfigRecord,
  type CustomRuleInput,
} from "../lib/rule-editor";
import type { SourceDto, SourceNodesResponse } from "../lib/types";
import { CustomRulesCard, RuleSetsCard } from "./config-rules-custom";
import { BuiltinProxyGroupsCard, CustomProxyGroupsCard } from "./config-rules-groups";

export type ConfigRulesSectionProps = {
  config: ConfigRecord;
  sources?: SourceDto[];
  onLoadNodes?: (sourceId: string) => Promise<SourceNodesResponse>;
  onChange: (next: ConfigRecord) => void;
};

function readFlag(config: ConfigRecord, field: string, fallback: boolean): boolean {
  const value = config[field];
  return typeof value === "boolean" ? value : fallback;
}

function writeRuleMode(config: ConfigRecord, mode: RuleMode): ConfigRecord {
  const { dnsMode: _legacy, ...rest } = config;
  return { ...rest, ruleMode: mode };
}

function replaceCustomRules(config: ConfigRecord, rules: CustomRuleInput[]): ConfigRecord {
  let next = config;
  for (const rule of readCustomRules(config).rules) next = deleteCustomRule(next, rule.id);
  return importCustomEntries(
    next,
    rules.map((rule) => ({ kind: "rule" as const, rule }))
  );
}

export function ConfigRulesSection({
  config,
  sources = [],
  onLoadNodes,
  onChange,
}: ConfigRulesSectionProps) {
  const view = React.useMemo(() => buildRuleEditorView(config), [config]);
  const [previewOpen, setPreviewOpen] = React.useState(false);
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

  const ruleMode = resolveRuleMode(config);
  const clashMode = ruleMode === "clash-meta";
  const cnIpNoResolve = readFlag(config, "cnIpNoResolve", DEFAULT_SUBBOOST_CONFIG.cnIpNoResolve);
  const experimentalCnUseCnRuleSet = readFlag(
    config,
    "experimentalCnUseCnRuleSet",
    DEFAULT_SUBBOOST_CONFIG.experimentalCnUseCnRuleSet
  );
  const ruleProviderBaseUrl = readRuleProviderBaseUrl(config);
  const isDefaultProviderUrl = ruleProviderBaseUrl === DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl;

  const enabledModuleSet = React.useMemo(() => new Set(getEnabledModuleIds(config)), [config]);
  const previewRows = React.useMemo(
    () =>
      view.rows.filter(
        (row) => row.enabled || (row.moduleId !== null && enabledModuleSet.has(row.moduleId))
      ),
    [view.rows, enabledModuleSet]
  );
  const disabledPreviewRows = previewRows.filter((row) => !row.enabled).length;
  const previewCounts = [
    `当前输出 ${view.counts.lines} 条：内置 ${view.counts.builtin}`,
    disabledPreviewRows > 0 ? `（另有 ${disabledPreviewRows} 条已停用）` : "",
    ` · 自定义 ${view.counts.customRules} · 规则集 ${view.counts.customRuleSets}`,
    view.clashOnlyHidden > 0 ? `；另有 ${view.clashOnlyHidden} 条 Clash 专用规则当前不生成` : "",
    "。",
  ].join("");

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <span className="flex items-center gap-2">
              规则与规则集设置
              {clashMode ? (
                <Badge variant="secondary" className="shrink-0">Clash 专用</Badge>
              ) : (
                <Badge variant="outline" className="shrink-0">通用规则</Badge>
              )}
            </span>
          </CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            {`默认使用「Clash 专用」模式输出完整的 .mrs 规则集、RULE-SET 分流与防 DNS 泄露配置；需要兼容其他内核时可切到「通用规则」。`}
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <SegmentedControl
              label="规则模式"
              layoutGroupId="rule-mode"
              options={[
                { id: "clash-meta", label: "Clash 专用" },
                { id: "generic", label: "通用规则" },
              ]}
              activeId={ruleMode}
              onSelect={(id) => onChange(writeRuleMode(config, id === "generic" ? "generic" : "clash-meta"))}
              className="self-start"
            />
            <InlineNote tone={clashMode ? "success" : "warning"} variant="plain">
              {clashMode
                ? "当前是 Clash 专用：输出完整的 .mrs rule-providers、RULE-SET 规则与防泄露 DNS，适配 Clash Meta / mihomo。"
                : "当前是通用规则：跳过 RULE-SET / GEOSITE / GEOIP / PROCESS-* 与 dns 段，仅输出通用规则与 MATCH。"}
            </InlineNote>
          </div>

          <FormField
            label="规则集 URL（ruleProviderBaseUrl）"
            description="所有内置 .mrs 规则集都会基于这个地址拼接；可改成自己的镜像源。"
          >
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                value={ruleProviderBaseUrl}
                onChange={(event) => onChange(setRuleProviderBaseUrl(config, event.target.value))}
                placeholder={DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl}
                aria-label="规则集 URL"
                className="flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                variant="ghost"
                disabled={isDefaultProviderUrl}
                onClick={() => onChange(setRuleProviderBaseUrl(config, DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl))}
              >
                恢复默认
              </Button>
            </div>
          </FormField>

          <div aria-disabled={!clashMode} className={cn("space-y-2", !clashMode && "opacity-60")}>
            <SwitchField
              label="国内 IP 规则跳过 DNS 解析（no-resolve）"
              description="避免访问国内 IP 规则时提前在本地触发 DNS 查询（默认开启）。"
              checked={cnIpNoResolve}
              disabled={!clashMode}
              onCheckedChange={(checked) => onChange({ ...config, cnIpNoResolve: checked })}
            />
            <SwitchField
              label="国内服务追加完整 cn 规则集"
              description="在「🌍 非中国」之后追加 geosite/cn.mrs 补充直连，提高国内域名命中率（默认开启）。"
              checked={experimentalCnUseCnRuleSet}
              disabled={!clashMode}
              onCheckedChange={(checked) => onChange({ ...config, experimentalCnUseCnRuleSet: checked })}
            />
          </div>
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

      <RuleSetsCard
        config={config}
        clashMode={clashMode}
        onChange={onChange}
        onDelete={(id) => onChange(deleteCustomRuleSet(config, id))}
      />

      <CustomRulesCard
        config={config}
        clashMode={clashMode}
        onApply={(rules) => onChange(replaceCustomRules(config, rules))}
        onDelete={(id) => onChange(deleteCustomRule(config, id))}
      />

      <Card>
        <CardHeader className="flex flex-col gap-3 pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="space-y-1">
            <CardTitle>最终规则预览</CardTitle>
            <p className="text-xs leading-relaxed text-fg-45">
              {`${previewCounts}自上而下逐条匹配、命中即停，MATCH 固定在最后。`}
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setPreviewOpen((open) => !open)}
            aria-expanded={previewOpen}
            aria-controls={previewOpen ? "config-rule-preview" : undefined}
            className="w-full shrink-0 sm:w-auto"
          >
            {previewOpen ? "收起预览" : "展开预览"}
            <DisclosureChevron open={previewOpen} />
          </Button>
        </CardHeader>
        <MotionReveal open={previewOpen} id="config-rule-preview">
          <CardContent className="pt-4">
            <ol
              aria-label="最终规则预览"
              className="custom-scrollbar max-h-96 space-y-0.5 overflow-y-auto rounded-xl border border-ink/10 bg-ink/5 p-2"
            >
              {previewRows.map((row) => (
                <li
                  key={row.key}
                  className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-2 rounded-md px-1 py-0.5"
                >
                  <span
                    className="text-right font-mono text-2xs tabular-nums text-fg-35"
                    title={row.line ? `第 ${row.line} 行` : "已停用，不会生成"}
                  >
                    {row.line ?? "–"}
                  </span>
                  <span
                    className={cn(
                      "break-all font-mono text-xs leading-relaxed",
                      row.enabled ? "text-fg-70" : "text-fg-45 line-through"
                    )}
                  >
                    {row.text}
                  </span>
                </li>
              ))}
              <li className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-2 rounded-md px-1 py-0.5">
                <span className="text-right font-mono text-2xs tabular-nums text-fg-35" title={`第 ${view.matchLine} 行`}>
                  {view.matchLine}
                </span>
                <span className="break-all font-mono text-xs leading-relaxed text-fg-80">{view.matchText}</span>
              </li>
            </ol>
            <p className="mt-2 flex items-center gap-1.5 text-2xs text-fg-45">
              <Icon icon={ListOrdered} size="sm" />
              {disabledPreviewRows > 0
                ? `带删除线的 ${disabledPreviewRows} 条已停用，不会生成。`
                : "所有启用规则都会按此顺序生成。"}
              {view.clashOnlyHidden > 0
                ? ` 另有 ${view.clashOnlyHidden} 条 Clash 专用规则在通用模式下跳过。`
                : ""}
            </p>
          </CardContent>
        </MotionReveal>
      </Card>
    </>
  );
}
