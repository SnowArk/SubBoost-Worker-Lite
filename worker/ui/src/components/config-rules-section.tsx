/**
 * 生成配置 → 规则与分流代理组。
 *
 * 采用原版 subboost 的模块化分流代理组体系（36 个内置分流组 + .mrs 规则集 + 自定义代理组），
 * 同时保留「通用规则 / Clash 专用」模式开关以兼容非 mihomo 内核。
 */
import * as React from "react";
import { ArrowDown, ArrowUp, ListOrdered } from "lucide-react";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { Icon } from "@subboost/ui/components/ui/icon";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@subboost/ui/components/ui/select";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { cn } from "@subboost/ui/lib/utils";
import { DisclosureChevron } from "@subboost/ui/motion/disclosure-chevron";
import { MotionReveal } from "@subboost/ui/motion/motion-list";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import { DEFAULT_SUBBOOST_CONFIG } from "@subboost/core/config/defaults";
import { resolveRuleMode, type RuleMode } from "@subboost/core/generator/dns";
import { normalizeProxyGroupTargetRef } from "@subboost/core/proxy-group-targets";
import { readRuleProviderBaseUrl, setRuleProviderBaseUrl } from "../lib/proxy-group-editor";
import { mergeSourceNodesForGroupPreview } from "../lib/proxy-group-members";
import {
  buildRuleEditorView,
  deleteCustomRuleSet,
  getEnabledModuleIds,
  fromTargetValue,
  listRuleTargetOptions,
  moveRule,
  type ConfigRecord,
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

/** 下拉框里「直连下载」的取值；空字符串会被下拉组件当成未选择，所以单独占一个值 */
const DIRECT_DOWNLOAD_VALUE = "none";

function readUrlTestTolerance(config: ConfigRecord): string {
  return typeof config.urlTestTolerance === "number" ? String(config.urlTestTolerance) : "";
}

/** 输入过程中允许为空和超出上限的数字，落库前由接口校验拦截 */
function setUrlTestTolerance(config: ConfigRecord, text: string): ConfigRecord {
  const digits = text.replace(/\D/g, "").slice(0, 4);
  if (!digits || Number(digits) === 0) {
    const { urlTestTolerance: _dropped, ...rest } = config;
    return rest;
  }
  return { ...config, urlTestTolerance: Number(digits) };
}

function readRuleProviderProxyValue(config: ConfigRecord): string {
  const target = normalizeProxyGroupTargetRef(config.ruleProviderProxy);
  if (target) return `${target.kind}:${target.id}`;
  const name = typeof config.ruleProviderProxy === "string" ? config.ruleProviderProxy.trim() : "";
  if (!name) return DIRECT_DOWNLOAD_VALUE;
  return name === "DIRECT" ? "policy:DIRECT" : `raw:${name}`;
}

function setRuleProviderProxyValue(config: ConfigRecord, value: string): ConfigRecord {
  if (value === DIRECT_DOWNLOAD_VALUE) {
    const { ruleProviderProxy: _dropped, ...rest } = config;
    return rest;
  }
  return { ...config, ruleProviderProxy: fromTargetValue(value) };
}

function writeRuleMode(config: ConfigRecord, mode: RuleMode): ConfigRecord {
  const { dnsMode: _legacy, ...rest } = config;
  return { ...rest, ruleMode: mode };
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
  const downloadProxyValue = readRuleProviderProxyValue(config);
  const downloadProxyOptions = React.useMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: DIRECT_DOWNLOAD_VALUE, label: "直连下载（不指定）" },
      ...listRuleTargetOptions(config).filter((option) => option.value !== "policy:REJECT"),
    ];
    // 指向的分组已停用或已删除时保留当前取值，让用户看得到它不会再生效
    if (downloadProxyValue !== DIRECT_DOWNLOAD_VALUE && !options.some((option) => option.value === downloadProxyValue)) {
      options.push({ value: downloadProxyValue, label: `${downloadProxyValue}（当前未生成，下载时直连）` });
    }
    return options;
  }, [config, downloadProxyValue]);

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

          <FormField
            label="规则集下载代理（ruleProviderProxy）"
            description="规则集通过所选策略组下载，不选则直连。国内直连 GitHub 容易超时，规则集拉不下来时整份配置无法加载。"
          >
            <Select
              value={downloadProxyValue}
              onValueChange={(value) => onChange(setRuleProviderProxyValue(config, value))}
            >
              <SelectTrigger aria-label="规则集下载代理" className="w-full sm:max-w-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {downloadProxyOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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

          <SwitchField
            label="测速分组只在被使用时测速（lazy）"
            description="打开后 url-test、fallback、load-balance 分组不再按固定间隔探测组内全部节点，后台连接明显减少；代价是分组闲置后再次使用需要重新测速（默认关闭）。"
            checked={readFlag(config, "urlTestLazy", false)}
            onCheckedChange={(checked) => onChange({ ...config, urlTestLazy: checked })}
          />

          <FormField
            label="测速切换容差（urlTestTolerance）"
            description="单位毫秒，0–5000。新节点的延迟要比当前节点低出这个数值才切换，避免延迟小幅波动时频繁换节点；留空或 0 表示按最低延迟直接切换。"
          >
            <Input
              value={readUrlTestTolerance(config)}
              inputMode="numeric"
              onChange={(event) => onChange(setUrlTestTolerance(config, event.target.value))}
              placeholder="0"
              aria-label="测速切换容差"
              className="w-full font-mono text-xs sm:max-w-xs"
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

      <RuleSetsCard
        config={config}
        clashMode={clashMode}
        onChange={onChange}
        onDelete={(id) => onChange(deleteCustomRuleSet(config, id))}
      />

      <CustomRulesCard
        config={config}
        clashMode={clashMode}
        onChange={onChange}
      />

      <Card>
        <CardHeader className="flex flex-col gap-3 pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="space-y-1">
            <CardTitle>最终规则预览</CardTitle>
            <p className="text-xs leading-relaxed text-fg-45">
              {`${previewCounts}自上而下逐条匹配、命中即停，MATCH 固定在最后。内置规则与自定义规则都可以用右侧按钮调整顺序。`}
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
              {previewRows.map((row, index) => (
                <li
                  key={row.key}
                  className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] gap-2 rounded-md px-1 py-0.5"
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
                  {row.movable ? (
                    <span className="flex items-center gap-0.5">
                      <IconButton
                        label={`上移规则 ${row.text}`}
                        variant="ghost"
                        disabled={index === 0}
                        onClick={() => onChange(moveRule(config, row.key, -1))}
                        className="size-7"
                      >
                        <Icon icon={ArrowUp} size="sm" />
                      </IconButton>
                      <IconButton
                        label={`下移规则 ${row.text}`}
                        variant="ghost"
                        disabled={index === previewRows.length - 1}
                        onClick={() => onChange(moveRule(config, row.key, 1))}
                        className="size-7"
                      >
                        <Icon icon={ArrowDown} size="sm" />
                      </IconButton>
                    </span>
                  ) : (
                    <span aria-hidden="true" />
                  )}
                </li>
              ))}
              <li className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] gap-2 rounded-md px-1 py-0.5">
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
