/**
 * 分流代理组管理区：
 * 1. BuiltinProxyGroupsCard：按 8 个分类展示 36 个内置分流代理组，支持启停、改名、类型/筛选编辑与查看内置规则。
 * 2. CustomProxyGroupsCard：管理用户自定义的代理组（如低倍率节点组、特定地区自动选择组）。
 */
import * as React from "react";
import { ChevronDown, LayoutTemplate, Plus, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import { ActionMenu, ActionMenuItem } from "@subboost/ui/components/ui/action-menu";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { Icon } from "@subboost/ui/components/ui/icon";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { Switch } from "@subboost/ui/components/ui/switch";
import { DisclosureChevron } from "@subboost/ui/motion/disclosure-chevron";
import { MotionReveal } from "@subboost/ui/motion/motion-list";
import { CATEGORY_INFO, PROXY_GROUP_MODULES, type ProxyGroupModule } from "@subboost/core/generator/proxy-groups";
import { getModuleRuleOrderKey } from "@subboost/core/generator/module-rules";
import { resolveModuleName } from "@subboost/core/generator/rules";
import { normalizeProxyGroupTargetRef } from "@subboost/core/proxy-group-targets";
import { normalizeRuleModelFromConfig } from "@subboost/core/rules/rule-model";
import {
  DEFAULT_LOAD_BALANCE_STRATEGY,
  type CustomProxyGroup,
  type ProxyGroupAdvancedConfig,
  type ProxyGroupGroupType,
  type TemplateType,
} from "@subboost/core/types/config";
import type { ParsedNode } from "@subboost/core/types/node";
import type { SourceDto } from "../lib/types";
import {
  applyTemplatePreset,
  deleteCustomProxyGroup,
  readCustomProxyGroups,
  readModuleAdvanced,
  RULE_BEHAVIOR_LABELS,
  saveCustomProxyGroup,
  setCustomProxyGroupEnabled,
  setModuleAdvancedConfig,
  setModuleNameOverride,
  summarizeEnabledTemplateMatch,
} from "../lib/proxy-group-editor";
import {
  getEnabledModuleIds,
  listRuleTargetOptions,
  LOCKED_MODULE_IDS,
  readCustomRules,
  readNameOverrides,
  setBuiltinRuleEnabled,
  setBuiltinRuleTarget,
  setModuleEnabled,
  type ConfigRecord,
} from "../lib/rule-editor";
import { GROUP_TYPE_LABELS, GroupEditDialog, type GroupDialogSavePayload } from "./config-rules-group-dialog";

const TEMPLATE_PRESETS: Array<{ id: TemplateType; label: string; description: string }> = [
  { id: "minimal", label: "精简版 (7 组)", description: "仅保留基础核心分组，轻量简洁" },
  { id: "standard", label: "标准版 (14 组)", description: "覆盖主流服务与常用地区分组" },
  { id: "full", label: "完整版 (33 组)", description: "启用全部内置分流代理组" },
];

function summarizeAdvanced(groupType: ProxyGroupGroupType, advanced?: ProxyGroupAdvancedConfig): string[] {
  const tags: string[] = [];
  if (groupType !== "select") tags.push(GROUP_TYPE_LABELS[groupType] ?? groupType);
  if (advanced?.sourceIds && advanced.sourceIds.length > 0) tags.push(`${advanced.sourceIds.length} 个源`);
  if (advanced?.regions && advanced.regions.length > 0) tags.push(`${advanced.regions.length} 个地区`);
  if (advanced?.includeRegex || advanced?.excludeRegex) tags.push("正则筛选");
  if (
    (advanced?.extraMembers?.length ?? 0) > 0 ||
    (advanced?.excludedMembers?.length ?? 0) > 0 ||
    (advanced?.memberOrder?.length ?? 0) > 0
  ) {
    tags.push("已选成员");
  }
  return tags;
}

export type BuiltinProxyGroupsCardProps = {
  config: ConfigRecord;
  clashMode?: boolean;
  sources?: SourceDto[];
  nodes?: ParsedNode[];
  loadingNodes?: boolean;
  nodesError?: string | null;
  onEnsureNodesLoaded?: () => void;
  onReloadNodes?: () => void;
  onChange: (next: ConfigRecord) => void;
};

export function BuiltinProxyGroupsCard({
  config,
  clashMode = true,
  sources = [],
  nodes = [],
  loadingNodes = false,
  nodesError = null,
  onEnsureNodesLoaded,
  onReloadNodes,
  onChange,
}: BuiltinProxyGroupsCardProps) {
  const enabledSet = React.useMemo(() => new Set(getEnabledModuleIds(config)), [config]);
  const overrides = React.useMemo(() => readNameOverrides(config), [config]);
  const model = React.useMemo(() => normalizeRuleModelFromConfig(config), [config]);
  const customRules = React.useMemo(() => readCustomRules(config).rules, [config]);
  const targetOptions = React.useMemo(() => listRuleTargetOptions(config), [config]);
  const targetLabelByValue = React.useMemo(
    () => new Map(targetOptions.map((opt) => [opt.value, opt.label])),
    [targetOptions]
  );
  const activePreset = React.useMemo(() => summarizeEnabledTemplateMatch(config), [config]);

  const [expandedCategories, setExpandedCategories] = React.useState<Set<string>>(() => new Set(["core", "service"]));
  const [expandedRulesModuleId, setExpandedRulesModuleId] = React.useState<string | null>(null);
  const [editingModule, setEditingModule] = React.useState<ProxyGroupModule | null>(null);
  const [groupQuery, setGroupQuery] = React.useState("");

  const normalizedGroupQuery = groupQuery.trim().toLowerCase();

  const modulesByCategory = React.useMemo(() => {
    const grouped = new Map<string, ProxyGroupModule[]>();
    for (const mod of PROXY_GROUP_MODULES) {
      if (normalizedGroupQuery) {
        const displayName = resolveModuleName(mod.id, overrides).toLowerCase();
        const desc = mod.description.toLowerCase();
        if (
          !displayName.includes(normalizedGroupQuery) &&
          !mod.name.toLowerCase().includes(normalizedGroupQuery) &&
          !desc.includes(normalizedGroupQuery)
        ) {
          continue;
        }
      }
      grouped.set(mod.category, [...(grouped.get(mod.category) ?? []), mod]);
    }
    return Object.entries(CATEGORY_INFO)
      .filter(([category]) => grouped.has(category))
      .sort(([, a], [, b]) => a.order - b.order)
      .map(([category, info]) => ({
        category,
        label: info.name,
        modules: grouped.get(category) ?? [],
      }));
  }, [normalizedGroupQuery, overrides]);

  const toggleCategory = (category: string) => {
    setExpandedCategories((current) => {
      const next = new Set(current);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  };

  const handleSaveModuleEdit = (payload: GroupDialogSavePayload) => {
    if (!editingModule) return;
    let next = setModuleNameOverride(config, editingModule.id, payload.name);
    const nextAdvanced = { ...payload.advanced };
    if (nextAdvanced.groupType === editingModule.groupType) {
      delete nextAdvanced.groupType;
      delete nextAdvanced.strategy;
    }
    next = setModuleAdvancedConfig(next, editingModule.id, nextAdvanced);
    onChange(next);
  };

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <CardTitle>
            <span className="flex flex-wrap items-center gap-2">
              内置分流代理组
              <Badge variant="secondary" className="tabular-nums">
                {`已启用 ${enabledSet.size}/${PROXY_GROUP_MODULES.length}`}
              </Badge>
            </span>
          </CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            按需自由开关或重命名内置分流代理组；也可以通过「应用模板」快速套用一套常用初始组合。
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 sm:w-52">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-35"
            >
              <Icon icon={Search} size="sm" />
            </span>
            <Input
              value={groupQuery}
              onChange={(event) => setGroupQuery(event.target.value)}
              placeholder="搜索代理组…"
              aria-label="搜索内置代理组"
              className="h-9 pl-8 text-base sm:text-xs"
            />
          </div>
          <ActionMenu
            label="应用代理组模板"
            panelClassName="min-w-[16rem]"
            trigger={({ ref, open, menuId, onClick }) => (
              <Button
                ref={ref}
                type="button"
                variant="secondary"
                size="sm"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={open ? menuId : undefined}
                onClick={onClick}
                className="w-full shrink-0 sm:w-auto"
              >
                <Icon icon={LayoutTemplate} />
                应用模板
                <Icon icon={ChevronDown} size="xs" className="text-fg-45" />
              </Button>
            )}
          >
            <div className="px-2.5 py-1.5 text-2xs text-fg-45">
              套用模板会覆盖当前分组启停勾选，保存前可放弃。
            </div>
            {TEMPLATE_PRESETS.map((preset) => (
              <ActionMenuItem
                key={preset.id}
                onSelect={() => onChange(applyTemplatePreset(config, preset.id))}
                className="flex-col items-start gap-0.5 py-2"
              >
                <span className="flex w-full items-center justify-between gap-2 text-sm font-medium text-fg">
                  <span>{preset.label}</span>
                  {activePreset === preset.id ? (
                    <Badge variant="secondary" className="text-2xs">
                      当前匹配
                    </Badge>
                  ) : null}
                </span>
                <span className="text-2xs text-fg-45">{preset.description}</span>
              </ActionMenuItem>
            ))}
          </ActionMenu>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {clashMode ? null : (
          <InlineNote tone="warning" variant="plain">
            当前处于「通用规则」模式：各分组会照常生成以选择节点，但组内的 .mrs 规则集（RULE-SET）只在「Clash 专用」模式输出。
          </InlineNote>
        )}

        {modulesByCategory.length === 0 ? (
          <EmptyState>没有匹配「{groupQuery}」的内置代理组。</EmptyState>
        ) : (
          modulesByCategory.map(({ category, label, modules }) => {
            const isOpen = normalizedGroupQuery.length > 0 || expandedCategories.has(category);
            const enabledCount = modules.filter((mod) => enabledSet.has(mod.id)).length;
            return (
            <div key={category} className="rounded-xl border border-ink/10 bg-ink/5">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleCategory(category)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
              >
                <span className="flex items-center gap-2 text-sm font-medium text-fg-80">
                  <span>{label}</span>
                  <Badge variant="outline" className="tabular-nums">
                    {`${enabledCount}/${modules.length}`}
                  </Badge>
                </span>
                <DisclosureChevron open={isOpen} />
              </button>

              <MotionReveal open={isOpen}>
                <div className="space-y-2 border-t border-ink/10 p-3">
                  {modules.map((mod) => {
                    const enabled = enabledSet.has(mod.id);
                    const locked = LOCKED_MODULE_IDS.has(mod.id);
                    const displayName = resolveModuleName(mod.id, overrides);
                    const advanced = readModuleAdvanced(config, mod.id);
                    const effectiveType = advanced.groupType ?? mod.groupType;
                    const tags = summarizeAdvanced(effectiveType, advanced);
                    const rulesExpanded = expandedRulesModuleId === mod.id;
                    const targetsThisModule = (target: unknown) => {
                      const ref = normalizeProxyGroupTargetRef(target);
                      if (ref) return ref.kind === "module" && ref.id === mod.id;
                      return typeof target === "string" && target.trim() === displayName;
                    };
                    const incomingRuleSets = model.customRuleSets.filter((rs) => targetsThisModule(rs.target));
                    const incomingCustomRules = customRules.filter((r) => targetsThisModule(r.target));
                    const totalRulesCount = mod.rules.length + incomingRuleSets.length + incomingCustomRules.length;

                    return (
                      <div
                        key={mod.id}
                        className="rounded-xl border border-ink/10 bg-surface px-3 py-2.5"
                      >
                        {/* 窄屏下右侧两个按钮不收缩，与文字同行会把名称、标签和说明挤成一字一行，所以上下堆叠 */}
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
                            <Switch
                              aria-label={`启用 ${displayName}`}
                              checked={enabled}
                              disabled={locked}
                              title={locked ? "基础必选策略组，不可关闭" : undefined}
                              onCheckedChange={(checked) => onChange(setModuleEnabled(config, mod.id, checked))}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-medium text-fg">{displayName}</span>
                                {locked ? (
                                  <Badge variant="outline" title="基础必选策略组，不可关闭">
                                    必选
                                  </Badge>
                                ) : null}
                                {tags.map((tag) => (
                                  <Badge key={tag} variant="outline">
                                    {tag}
                                  </Badge>
                                ))}
                                {mod.rules.length > 0 ? (
                                  <Badge variant="secondary" className="tabular-nums">
                                    {`${mod.rules.length} 条规则集`}
                                  </Badge>
                                ) : null}
                              </div>
                              <p className="text-xs text-fg-45">{mod.description}</p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
                            {totalRulesCount > 0 ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-expanded={rulesExpanded}
                                onClick={() =>
                                  setExpandedRulesModuleId((current) => (current === mod.id ? null : mod.id))
                                }
                              >
                                {rulesExpanded ? "收起规则" : "管理规则"}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              aria-label={`编辑分流组 ${displayName}`}
                              onClick={() => setEditingModule(mod)}
                            >
                              <Icon icon={SlidersHorizontal} size="sm" />
                              成员与设置
                            </Button>
                          </div>
                        </div>

                        {rulesExpanded && totalRulesCount > 0 ? (
                          <div className="mt-2.5 space-y-2 border-t border-ink/10 pt-2.5">
                            <p className="text-2xs leading-relaxed text-fg-45">
                              {`以下规则属于「${displayName}」；可通过开关单独启用或停用某条内置规则。如需将特定域名或 IP 指定到其他分组，请在下方「自定义规则集」或「自定义完整规则」中配置。`}
                              {!clashMode ? "（当前为通用规则模式，内置 .mrs 规则集将在切回 Clash 专用后生效）" : ""}
                            </p>
                            {mod.rules.map((rule) => {
                              const key = getModuleRuleOrderKey(mod.id, rule.id);
                              const edit = model.builtinRuleEdits[key];
                              const ruleEnabled = edit?.enabled !== false;
                              const targetValue = (() => {
                                if (!edit?.target) return `module:${mod.id}`;
                                if (typeof edit.target === "string") {
                                  if (edit.target === "DIRECT" || edit.target === "REJECT") {
                                    return `policy:${edit.target}`;
                                  }
                                  return `raw:${edit.target}`;
                                }
                                return `${edit.target.kind}:${edit.target.id}`;
                              })();
                              const resolvedTargetName = targetLabelByValue.get(targetValue) ?? displayName;
                              const rulePreviewText = `RULE-SET,${rule.id},${resolvedTargetName}${rule.noResolve ? ",no-resolve" : ""}`;
                              const redirected = Boolean(edit?.target && targetValue !== `module:${mod.id}`);

                              return (
                                <div
                                  key={rule.id}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink/10 bg-ink/5 px-2.5 py-1.5"
                                >
                                  <div className="flex min-w-0 flex-1 items-center gap-2">
                                    <Switch
                                      aria-label={`启用规则 ${rule.name}`}
                                      checked={ruleEnabled}
                                      onCheckedChange={(checked) =>
                                        onChange(setBuiltinRuleEnabled(config, key, checked))
                                      }
                                    />
                                    <div className="min-w-0">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <p className="text-xs font-medium text-fg-80">{rule.name}</p>
                                        <Badge variant="outline">
                                          {RULE_BEHAVIOR_LABELS[rule.behavior] ?? rule.behavior}
                                        </Badge>
                                        {redirected ? (
                                          <Badge variant="secondary">{`已改派至 ${resolvedTargetName}`}</Badge>
                                        ) : null}
                                      </div>
                                      <p className="break-all font-mono text-2xs text-fg-45">
                                        {`${rulePreviewText} · ${rule.path}`}
                                      </p>
                                    </div>
                                  </div>
                                  {redirected ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => onChange(setBuiltinRuleTarget(config, key, `module:${mod.id}`))}
                                    >
                                      恢复归属
                                    </Button>
                                  ) : null}
                                </div>
                              );
                            })}
                            {incomingRuleSets.map((rs) => (
                              <div
                                key={`rs:${rs.id}`}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink/10 bg-ink/5 px-2.5 py-1.5"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <p className="text-xs font-medium text-fg-80">{rs.name}</p>
                                    <Badge variant="outline">自定义规则集</Badge>
                                  </div>
                                  <p className="break-all font-mono text-2xs text-fg-45">
                                    {`RULE-SET,${rs.id},${displayName}${rs.noResolve ? ",no-resolve" : ""} · ${rs.path}`}
                                  </p>
                                </div>
                              </div>
                            ))}
                            {incomingCustomRules.map((rule) => (
                              <div
                                key={`cr:${rule.id}`}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink/10 bg-ink/5 px-2.5 py-1.5"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge variant="outline">自定义规则</Badge>
                                    <span className="break-all font-mono text-xs text-fg-80">
                                      {`${rule.type},${rule.value},${displayName}${rule.noResolve ? ",no-resolve" : ""}`}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </MotionReveal>
            </div>
            );
          })
        )}
      </CardContent>

      <GroupEditDialog
        open={editingModule !== null}
        onOpenChange={(open) => {
          if (!open) setEditingModule(null);
        }}
        mode="module"
        targetId={editingModule?.id}
        config={config}
        sources={sources}
        nodes={nodes}
        loadingNodes={loadingNodes}
        nodesError={nodesError}
        onEnsureNodesLoaded={onEnsureNodesLoaded}
        onReloadNodes={onReloadNodes}
        title={editingModule ? `编辑分流组 · ${resolveModuleName(editingModule.id, overrides)}` : "编辑分流组"}
        initialName={editingModule ? resolveModuleName(editingModule.id, overrides) : ""}
        defaultModuleName={editingModule?.name}
        initialGroupType={
          editingModule
            ? (readModuleAdvanced(config, editingModule.id).groupType ?? editingModule.groupType)
            : "select"
        }
        initialStrategy={
          editingModule
            ? (readModuleAdvanced(config, editingModule.id).strategy ?? DEFAULT_LOAD_BALANCE_STRATEGY)
            : DEFAULT_LOAD_BALANCE_STRATEGY
        }
        initialAdvanced={editingModule ? readModuleAdvanced(config, editingModule.id) : {}}
        onSave={handleSaveModuleEdit}
      />
    </Card>
  );
}

export type CustomProxyGroupsCardProps = {
  config: ConfigRecord;
  sources?: SourceDto[];
  nodes?: ParsedNode[];
  loadingNodes?: boolean;
  nodesError?: string | null;
  onEnsureNodesLoaded?: () => void;
  onReloadNodes?: () => void;
  onChange: (next: ConfigRecord) => void;
};

export function CustomProxyGroupsCard({
  config,
  sources = [],
  nodes = [],
  loadingNodes = false,
  nodesError = null,
  onEnsureNodesLoaded,
  onReloadNodes,
  onChange,
}: CustomProxyGroupsCardProps) {
  const customGroups = React.useMemo(() => readCustomProxyGroups(config), [config]);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editingGroup, setEditingGroup] = React.useState<CustomProxyGroup | null>(null);

  const openCreate = () => {
    setEditingGroup(null);
    setDialogOpen(true);
  };

  const openEdit = (group: CustomProxyGroup) => {
    setEditingGroup(group);
    setDialogOpen(true);
  };

  const handleSave = (payload: GroupDialogSavePayload) => {
    onChange(
      saveCustomProxyGroup(
        config,
        {
          name: payload.name,
          description: payload.description,
          groupType: payload.groupType,
          strategy: payload.strategy,
          memberSource: payload.memberSource,
          includeInGroupMembers: payload.includeInGroupMembers,
          advanced: payload.advanced,
          enabled: editingGroup?.enabled ?? true,
        },
        editingGroup?.id
      )
    );
  };

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <CardTitle>{`自定义代理组（${customGroups.length}）`}</CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            {`创建独立策略组（例如按正则筛选低倍率节点做故障转移，或按地区分组供其他分流组选用）。`}
          </p>
        </div>
        <Button type="button" variant="secondary" onClick={openCreate} className="shrink-0 self-start sm:self-auto">
          <Icon icon={Plus} />
          新建代理组
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {customGroups.length === 0 ? (
          <EmptyState>
            还没有自定义代理组。点击右上角「新建代理组」可按地区或正则筛选节点（如低倍率备用组）。
          </EmptyState>
        ) : (
          <ul aria-label="自定义代理组" className="space-y-2">
            {customGroups.map((group) => {
              const enabled = group.enabled !== false;
              const tags = [
                ...summarizeAdvanced(group.groupType, group.advanced),
                ...(group.groupType === "select" ? [GROUP_TYPE_LABELS.select] : []),
                ...(group.memberSource === "filtered-nodes" ? ["独立节点组"] : []),
                ...(group.includeInGroupMembers ? ["供其他组引用"] : []),
              ];
              return (
                <li
                  key={group.id}
                  className="flex flex-col gap-2 rounded-xl border border-ink/10 bg-ink/5 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
                    <Switch
                      aria-label={`启用自定义代理组 ${group.name}`}
                      checked={enabled}
                      onCheckedChange={(checked) => onChange(setCustomProxyGroupEnabled(config, group.id, checked))}
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-fg">{group.name}</span>
                        {tags.map((tag) => (
                          <Badge key={tag} variant="outline">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                      {group.description ? (
                        <p className="text-xs text-fg-45">{group.description}</p>
                      ) : null}
                      {group.advanced?.includeRegex ? (
                        <p className="font-mono text-2xs text-fg-45">{`包含正则: ${group.advanced.includeRegex}`}</p>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`编辑自定义代理组 ${group.name}`}
                      onClick={() => openEdit(group)}
                    >
                      <Icon icon={SlidersHorizontal} size="sm" />
                      成员与设置
                    </Button>
                    <IconButton
                      label={`删除自定义代理组 ${group.name}`}
                      variant="ghost"
                      onClick={() => onChange(deleteCustomProxyGroup(config, group.id))}
                    >
                      <Icon icon={Trash2} />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      <GroupEditDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        mode="custom"
        targetId={editingGroup?.id ?? "draft-custom-group"}
        config={config}
        sources={sources}
        nodes={nodes}
        loadingNodes={loadingNodes}
        nodesError={nodesError}
        onEnsureNodesLoaded={onEnsureNodesLoaded}
        onReloadNodes={onReloadNodes}
        title={editingGroup ? `编辑自定义代理组 · ${editingGroup.name}` : "新建自定义代理组"}
        initialName={editingGroup?.name ?? ""}
        initialDescription={editingGroup?.description ?? ""}
        initialGroupType={editingGroup?.groupType ?? "select"}
        initialStrategy={editingGroup?.strategy ?? DEFAULT_LOAD_BALANCE_STRATEGY}
        initialMemberSource={editingGroup?.memberSource}
        initialIncludeInGroupMembers={editingGroup?.includeInGroupMembers ?? false}
        initialAdvanced={editingGroup?.advanced ?? {}}
        onSave={handleSave}
      />
    </Card>
  );
}
