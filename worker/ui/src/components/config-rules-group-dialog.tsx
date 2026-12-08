/**
 * 分流代理组与自定义代理组的编辑弹窗：
 * 支持改名、切换代理组类型（select / url-test / fallback / load-balance），
 * 按导入源/地区/正则表达式筛选节点，以及手动添加、排除和排序已启用成员。
 */
import * as React from "react";
import { ArrowDown, ArrowUp, GripVertical, Plus, RefreshCw, RotateCcw, X } from "lucide-react";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@subboost/ui/components/ui/dialog";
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
import { REGION_PRESETS, normalizeProxyGroupAdvancedConfig } from "@subboost/core/proxy-group-advanced";
import {
  DEFAULT_LOAD_BALANCE_STRATEGY,
  type CustomProxyGroup,
  type LoadBalanceStrategy,
  type NodeRegion,
  type ProxyGroupAdvancedConfig,
  type ProxyGroupGroupType,
} from "@subboost/core/types/config";
import type { ParsedNode } from "@subboost/core/types/node";
import {
  buildAddAllMembersPatch,
  buildDisableMemberPatch,
  buildEnableMemberPatch,
  buildRemoveAllMembersPatch,
  buildReorderMembersPatch,
  buildRestoreDefaultMembersPatch,
  memberKindLabel,
  memberLabel,
  normalizeRefList,
  resolveGroupMemberPreview,
  toggleStringValue,
  type ResolvedGroupMember,
} from "../lib/proxy-group-members";
import type { ConfigRecord } from "../lib/rule-editor";
import type { SourceDto } from "../lib/types";

export const GROUP_TYPE_LABELS: Record<ProxyGroupGroupType, string> = {
  select: "手动选择",
  "url-test": "自动测速",
  fallback: "故障转移",
  "load-balance": "负载均衡",
  "direct-first": "直连优先",
  "reject-first": "拦截优先",
};

const STRATEGY_LABELS: Record<LoadBalanceStrategy, string> = {
  "consistent-hashing": "同域名固定节点",
  "round-robin": "轮询分配",
  "sticky-sessions": "会话保持",
};

export type GroupDialogSavePayload = {
  name: string;
  description: string;
  groupType: ProxyGroupGroupType;
  strategy: LoadBalanceStrategy;
  memberSource?: "filtered-nodes";
  includeInGroupMembers: boolean;
  advanced: ProxyGroupAdvancedConfig;
};

export type GroupEditDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "module" | "custom";
  targetId?: string;
  config?: ConfigRecord;
  sources?: SourceDto[];
  nodes?: ParsedNode[];
  loadingNodes?: boolean;
  nodesError?: string | null;
  onEnsureNodesLoaded?: () => void;
  onReloadNodes?: () => void;
  title: string;
  initialName: string;
  defaultModuleName?: string;
  initialDescription?: string;
  initialGroupType: ProxyGroupGroupType;
  initialStrategy?: LoadBalanceStrategy;
  initialMemberSource?: "filtered-nodes";
  initialIncludeInGroupMembers?: boolean;
  initialAdvanced?: ProxyGroupAdvancedConfig;
  onSave: (payload: GroupDialogSavePayload) => void;
};

export function GroupEditDialog({
  open,
  onOpenChange,
  mode,
  targetId = "preview-custom",
  config = {},
  sources = [],
  nodes = [],
  loadingNodes = false,
  nodesError = null,
  onEnsureNodesLoaded,
  onReloadNodes,
  title,
  initialName,
  defaultModuleName,
  initialDescription = "",
  initialGroupType,
  initialStrategy = DEFAULT_LOAD_BALANCE_STRATEGY,
  initialMemberSource,
  initialIncludeInGroupMembers = false,
  initialAdvanced = {},
  onSave,
}: GroupEditDialogProps) {
  const [name, setName] = React.useState(initialName);
  const [description, setDescription] = React.useState(initialDescription);
  const [groupType, setGroupType] = React.useState<ProxyGroupGroupType>(initialGroupType);
  const [strategy, setStrategy] = React.useState<LoadBalanceStrategy>(initialStrategy);
  const [testUrl, setTestUrl] = React.useState(initialAdvanced.testUrl ?? "");
  const [includeRegex, setIncludeRegex] = React.useState(initialAdvanced.includeRegex ?? "");
  const [excludeRegex, setExcludeRegex] = React.useState(initialAdvanced.excludeRegex ?? "");
  const [regions, setRegions] = React.useState<NodeRegion[]>(initialAdvanced.regions ?? []);
  const [sourceIds, setSourceIds] = React.useState<string[]>(initialAdvanced.sourceIds ?? []);
  const [extraMembers, setExtraMembers] = React.useState(normalizeRefList(initialAdvanced.extraMembers));
  const [excludedMembers, setExcludedMembers] = React.useState(normalizeRefList(initialAdvanced.excludedMembers));
  const [memberOrder, setMemberOrder] = React.useState(normalizeRefList(initialAdvanced.memberOrder));
  const [filteredOnly, setFilteredOnly] = React.useState(initialMemberSource === "filtered-nodes");
  const [includeInGroupMembers, setIncludeInGroupMembers] = React.useState(initialIncludeInGroupMembers);
  const [memberQuery, setMemberQuery] = React.useState("");
  const [draggingIndex, setDraggingIndex] = React.useState<number | null>(null);
  const [cycleNotice, setCycleNotice] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    onEnsureNodesLoaded?.();
    const normalized = normalizeProxyGroupAdvancedConfig(initialAdvanced);
    setName(initialName);
    setDescription(initialDescription);
    setGroupType(initialGroupType);
    setStrategy(initialStrategy);
    setTestUrl(normalized.testUrl ?? "");
    setIncludeRegex(normalized.includeRegex ?? "");
    setExcludeRegex(normalized.excludeRegex ?? "");
    setRegions(normalized.regions ?? []);
    setSourceIds(normalized.sourceIds ?? []);
    setExtraMembers(normalizeRefList(normalized.extraMembers));
    setExcludedMembers(normalizeRefList(normalized.excludedMembers));
    setMemberOrder(normalizeRefList(normalized.memberOrder));
    setFilteredOnly(initialMemberSource === "filtered-nodes");
    setIncludeInGroupMembers(initialIncludeInGroupMembers);
    setMemberQuery("");
    setDraggingIndex(null);
    setCycleNotice(null);
    setError(null);
  }, [
    open,
    onEnsureNodesLoaded,
    initialName,
    initialDescription,
    initialGroupType,
    initialStrategy,
    initialAdvanced,
    initialMemberSource,
    initialIncludeInGroupMembers,
  ]);

  const draftAdvanced = React.useMemo<ProxyGroupAdvancedConfig>(
    () =>
      normalizeProxyGroupAdvancedConfig({
        groupType,
        ...(groupType === "load-balance" ? { strategy } : {}),
        ...(groupType === "url-test" && testUrl.trim() ? { testUrl: testUrl.trim() } : {}),
        ...(sourceIds.length > 0 ? { sourceIds } : {}),
        ...(regions.length > 0 ? { regions } : {}),
        ...(includeRegex.trim() ? { includeRegex: includeRegex.trim() } : {}),
        ...(excludeRegex.trim() ? { excludeRegex: excludeRegex.trim() } : {}),
        ...(extraMembers.length > 0 ? { extraMembers } : {}),
        ...(excludedMembers.length > 0 ? { excludedMembers } : {}),
        ...(memberOrder.length > 0 ? { memberOrder } : {}),
      }),
    [
      groupType,
      strategy,
      testUrl,
      sourceIds,
      regions,
      includeRegex,
      excludeRegex,
      extraMembers,
      excludedMembers,
      memberOrder,
    ]
  );

  const previewCustomDraft = React.useMemo<CustomProxyGroup | undefined>(() => {
    if (mode !== "custom") return undefined;
    return {
      id: targetId,
      name: name.trim() || "自定义代理组",
      emoji: "",
      groupType,
      ...(groupType === "load-balance" ? { strategy } : {}),
      ...(filteredOnly ? { memberSource: "filtered-nodes" as const } : {}),
      ...(includeInGroupMembers ? { includeInGroupMembers: true } : {}),
      advanced: draftAdvanced,
    };
  }, [mode, targetId, name, groupType, strategy, filteredOnly, includeInGroupMembers, draftAdvanced]);

  const memberPreview = React.useMemo(
    () =>
      resolveGroupMemberPreview({
        config,
        target: {
          kind: mode,
          id: targetId,
          name: name.trim() || defaultModuleName || "代理组",
        },
        advancedDraft: draftAdvanced,
        customGroupDraft: previewCustomDraft,
        nodes,
      }),
    [config, mode, targetId, name, defaultModuleName, draftAdvanced, previewCustomDraft, nodes]
  );

  const enabledSources = React.useMemo(() => sources.filter((source) => source.enabled), [sources]);

  const applyMemberPatch = (patch: Partial<ProxyGroupAdvancedConfig> | null) => {
    if (!patch) return;
    if (patch.extraMembers !== undefined) setExtraMembers(patch.extraMembers);
    if (patch.excludedMembers !== undefined) setExcludedMembers(patch.excludedMembers);
    if (patch.memberOrder !== undefined) setMemberOrder(patch.memberOrder);
    setCycleNotice(null);
  };

  const handleEnableMember = (member: ResolvedGroupMember) => {
    if (memberPreview.cycleGroupKeys.has(member.key)) {
      setCycleNotice(`「${memberLabel(member)}」当前引用了本组，添加后会形成循环引用。`);
      return;
    }
    applyMemberPatch(buildEnableMemberPatch(draftAdvanced, memberPreview.included, member));
  };

  const handleAddAllGroups = () => {
    if (memberPreview.addableGroups.length > 0) {
      applyMemberPatch(
        buildAddAllMembersPatch({
          advanced: draftAdvanced,
          currentMembers: memberPreview.included,
          membersToAdd: memberPreview.addableGroups,
        })
      );
    }
    const skipped = memberPreview.excludedGroups.length - memberPreview.addableGroups.length;
    if (skipped > 0) {
      setCycleNotice(`已跳过 ${skipped} 个会形成循环引用的代理组。`);
    }
  };

  const filteredExcludedMembers = React.useMemo(() => {
    const q = memberQuery.trim().toLowerCase();
    if (!q) return memberPreview.excluded;
    return memberPreview.excluded.filter((member) => memberLabel(member).toLowerCase().includes(q));
  }, [memberPreview.excluded, memberQuery]);

  const hasMemberOverrides =
    extraMembers.length > 0 || excludedMembers.length > 0 || memberOrder.length > 0;

  const handleToggleFilteredOnly = (checked: boolean) => {
    setFilteredOnly(checked);
    if (checked) {
      setExtraMembers((current) =>
        current.filter((item) => item.kind !== "direct" && item.kind !== "reject")
      );
      setMemberOrder((current) =>
        current.filter((item) => item.kind !== "direct" && item.kind !== "reject")
      );
      setExcludedMembers((current) => {
        const hasDirect = current.some((item) => item.kind === "direct");
        const hasReject = current.some((item) => item.kind === "reject");
        return [
          ...current,
          ...(hasDirect ? [] : [{ kind: "direct" as const }]),
          ...(hasReject ? [] : [{ kind: "reject" as const }]),
        ];
      });
    } else {
      setExcludedMembers((current) =>
        current.filter((item) => item.kind !== "direct" && item.kind !== "reject")
      );
    }
    setCycleNotice(null);
  };

  const toggleRegion = (region: NodeRegion) => {
    setRegions((current) =>
      current.includes(region) ? current.filter((item) => item !== region) : [...current, region]
    );
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (mode === "custom" && !trimmedName) {
      setError("请填写分组名称");
      return;
    }
    const validateRegex = (pattern: string, label: string): boolean => {
      if (!pattern.trim()) return true;
      try {
        new RegExp(pattern.trim(), "i");
        return true;
      } catch {
        setError(`${label}不是有效的正则表达式`);
        return false;
      }
    };
    if (!validateRegex(includeRegex, "包含正则") || !validateRegex(excludeRegex, "排除正则")) return;
    const trimmedTestUrl = testUrl.trim();
    if (trimmedTestUrl && !/^https?:\/\//i.test(trimmedTestUrl)) {
      setError("测速 URL 必须以 http:// 或 https:// 开头");
      return;
    }

    const advanced: ProxyGroupAdvancedConfig = {
      ...(mode === "module" ? { groupType } : {}),
      ...(mode === "module" && groupType === "load-balance" ? { strategy } : {}),
      ...(groupType === "url-test" && trimmedTestUrl ? { testUrl: trimmedTestUrl } : {}),
      ...(sourceIds.length > 0 ? { sourceIds } : {}),
      ...(regions.length > 0 ? { regions } : {}),
      ...(includeRegex.trim() ? { includeRegex: includeRegex.trim() } : {}),
      ...(excludeRegex.trim() ? { excludeRegex: excludeRegex.trim() } : {}),
      ...(extraMembers.length > 0 ? { extraMembers } : {}),
      ...(excludedMembers.length > 0 ? { excludedMembers } : {}),
      ...(memberOrder.length > 0 ? { memberOrder } : {}),
    };

    onSave({
      name: trimmedName,
      description: description.trim(),
      groupType,
      strategy,
      ...(mode === "custom" && filteredOnly ? { memberSource: "filtered-nodes" } : {}),
      includeInGroupMembers,
      advanced,
    });
    onOpenChange(false);
  };

  const groupTypeOptions: ProxyGroupGroupType[] = [
    "select",
    "url-test",
    "fallback",
    "load-balance",
    "direct-first",
    "reject-first",
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {mode === "module"
              ? "修改分组名称、策略类型、筛选条件，以及手动勾选、排除与排序成员；留空名称会恢复默认名称。"
              : "配置自定义分流代理组的名称、策略类型、筛选条件与成员选择。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <FormField
            label={mode === "module" ? "显示名称（支持保留或替换 Emoji）" : "分组名称（可带 Emoji 前缀）"}
            description={defaultModuleName ? `默认名称：${defaultModuleName}` : "例如：✨ 低倍率节点（优先使用）"}
          >
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={defaultModuleName || "✨ 低倍率节点（优先使用）"}
              aria-label="分组名称"
            />
          </FormField>

          {mode === "custom" ? (
            <FormField label="分组说明（可选）">
              <Input
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="例如：优先走实验性低倍率专线"
                aria-label="分组说明"
              />
            </FormField>
          ) : null}

          <div className="grid items-start gap-3 sm:grid-cols-2">
            <FormField label="代理组类型">
              <Select
                value={groupType}
                onValueChange={(value) => setGroupType(value as ProxyGroupGroupType)}
              >
                <SelectTrigger aria-label="代理组类型">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {groupTypeOptions.map((item) => (
                    <SelectItem key={item} value={item}>
                      {GROUP_TYPE_LABELS[item]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>

            {groupType === "load-balance" ? (
              <FormField label="负载均衡策略">
                <Select
                  value={strategy}
                  onValueChange={(value) => setStrategy(value as LoadBalanceStrategy)}
                >
                  <SelectTrigger aria-label="负载均衡策略">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(STRATEGY_LABELS) as LoadBalanceStrategy[]).map((item) => (
                      <SelectItem key={item} value={item}>
                        {STRATEGY_LABELS[item]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            ) : null}

            {groupType === "url-test" ? (
              <FormField label="测速 URL（可选）" description="留空使用全局默认测速地址">
                <Input
                  value={testUrl}
                  onChange={(event) => setTestUrl(event.target.value)}
                  placeholder="https://www.gstatic.com/generate_204"
                  aria-label="分组测速 URL"
                />
              </FormField>
            ) : null}
          </div>

          {mode === "custom" ? (
            <div className="space-y-2">
              <SwitchField
                density="compact"
                label="仅包含筛选出的节点（独立节点组）"
                description="开启后该组排在代理组列表靠前位置，并自动排除 DIRECT / REJECT（如需使用可在下方「未启用成员」加回）。"
                checked={filteredOnly}
                onCheckedChange={handleToggleFilteredOnly}
              />
              <SwitchField
                density="compact"
                label="加入其他分流组的可选代理列表"
                description="开启后「🚀 节点选择」「🤖 AI 服务」等分组里可以直接选中该组。"
                checked={includeInGroupMembers}
                onCheckedChange={setIncludeInGroupMembers}
              />
            </div>
          ) : null}

          <div className="space-y-3 rounded-xl border border-ink/10 bg-ink/5 p-3">
            {enabledSources.length > 0 ? (
              <div className="space-y-1.5 border-b border-ink/10 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-fg-70">导入源限定（不勾选表示匹配全部导入源）</span>
                  {sourceIds.length > 0 ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setSourceIds([])}>
                      清空导入源
                    </Button>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {enabledSources.map((source) => {
                    const checked = sourceIds.includes(source.id);
                    return (
                      <label
                        key={source.id}
                        className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-ink/10 bg-surface px-2.5 py-1 text-xs text-fg-80"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setSourceIds((current) => toggleStringValue(current, source.id))}
                          className="h-3.5 w-3.5 accent-indigo-500"
                        />
                        <span>{source.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-fg-70">按地区筛选节点（可多选，不选表示全部）</span>
              {regions.length > 0 ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setRegions([])}>
                  清空地区
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {REGION_PRESETS.map((preset) => {
                const selected = regions.includes(preset.id);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleRegion(preset.id)}
                    className="rounded-lg focus:outline-none focus:ring-2 focus:ring-focus-ring"
                  >
                    <Badge variant={selected ? "default" : "outline"}>
                      {`${preset.emoji} ${preset.label}`}
                    </Badge>
                  </button>
                );
              })}
            </div>

            <div className="grid items-start gap-3 pt-1 sm:grid-cols-2">
              <FormField label="包含节点正则（可选）" description="忽略大小写，例如：实验性|低倍率">
                <Input
                  value={includeRegex}
                  onChange={(event) => setIncludeRegex(event.target.value)}
                  placeholder="实验性|低倍率"
                  aria-label="包含节点正则"
                  className="font-mono text-xs"
                />
              </FormField>
              <FormField label="排除节点正则（可选）" description="例如：倍率|过期|官网">
                <Input
                  value={excludeRegex}
                  onChange={(event) => setExcludeRegex(event.target.value)}
                  placeholder="过期|官网"
                  aria-label="排除节点正则"
                  className="font-mono text-xs"
                />
              </FormField>
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-ink/10 bg-ink/5 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-fg-80">已启用成员</span>
                <Badge variant="secondary" className="tabular-nums">
                  {memberPreview.included.length}
                </Badge>
                {loadingNodes ? <span className="text-2xs text-fg-45">正在加载节点…</span> : null}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {onReloadNodes ? (
                  <Button type="button" variant="ghost" size="sm" onClick={onReloadNodes} disabled={loadingNodes}>
                    <Icon icon={RefreshCw} size="sm" />
                    刷新节点
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!hasMemberOverrides}
                  onClick={() => {
                    const patch = buildRestoreDefaultMembersPatch();
                    applyMemberPatch(
                      mode === "custom" && filteredOnly
                        ? { ...patch, excludedMembers: [{ kind: "direct" }, { kind: "reject" }] }
                        : patch
                    );
                  }}
                >
                  <Icon icon={RotateCcw} size="sm" />
                  恢复默认成员
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={memberPreview.includedNodes.length === 0}
                  onClick={() =>
                    applyMemberPatch(
                      buildRemoveAllMembersPatch({
                        advanced: draftAdvanced,
                        membersToRemove: memberPreview.includedNodes,
                      })
                    )
                  }
                >
                  <Icon icon={X} size="sm" />
                  移除全部节点
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={memberPreview.includedGroups.length === 0}
                  onClick={() =>
                    applyMemberPatch(
                      buildRemoveAllMembersPatch({
                        advanced: draftAdvanced,
                        membersToRemove: memberPreview.includedGroups,
                      })
                    )
                  }
                >
                  <Icon icon={X} size="sm" />
                  移除全部代理组
                </Button>
              </div>
            </div>

            {nodesError ? <InlineNote tone="warning">{nodesError}</InlineNote> : null}

            {memberPreview.included.length === 0 ? (
              <p className="rounded-lg border border-ink/10 bg-surface px-3 py-2.5 text-xs text-fg-45">
                暂无已启用成员。可以从下方「未启用成员」点击添加，或调整上方筛选条件。
              </p>
            ) : (
              <ul
                aria-label="已启用成员"
                className="custom-scrollbar max-h-52 space-y-1.5 overflow-y-auto pr-1"
              >
                {memberPreview.included.map((member, index) => (
                  <li
                    key={member.key}
                    draggable
                    onDragStart={() => setDraggingIndex(index)}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => {
                      if (draggingIndex !== null) {
                        applyMemberPatch(buildReorderMembersPatch(memberPreview.included, draggingIndex, index));
                      }
                      setDraggingIndex(null);
                    }}
                    onDragEnd={() => setDraggingIndex(null)}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-lg border border-ink/10 bg-surface px-2.5 py-1.5",
                      draggingIndex === index && "opacity-60"
                    )}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="cursor-grab text-fg-35" aria-hidden="true">
                        <Icon icon={GripVertical} size="sm" />
                      </span>
                      <span className="truncate text-xs font-medium text-fg">{memberLabel(member)}</span>
                      <Badge variant="outline" className="shrink-0">
                        {memberKindLabel(member)}
                      </Badge>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconButton
                        label={`上移成员 ${memberLabel(member)}`}
                        variant="ghost"
                        disabled={index === 0}
                        onClick={() =>
                          applyMemberPatch(buildReorderMembersPatch(memberPreview.included, index, index - 1))
                        }
                      >
                        <Icon icon={ArrowUp} size="xs" />
                      </IconButton>
                      <IconButton
                        label={`下移成员 ${memberLabel(member)}`}
                        variant="ghost"
                        disabled={index === memberPreview.included.length - 1}
                        onClick={() =>
                          applyMemberPatch(buildReorderMembersPatch(memberPreview.included, index, index + 1))
                        }
                      >
                        <Icon icon={ArrowDown} size="xs" />
                      </IconButton>
                      <IconButton
                        label={`排除成员 ${memberLabel(member)}`}
                        variant="ghost"
                        onClick={() => applyMemberPatch(buildDisableMemberPatch(draftAdvanced, member))}
                      >
                        <Icon icon={X} size="xs" />
                      </IconButton>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="space-y-2 border-t border-ink/10 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-fg-70">未启用成员</span>
                  <Badge variant="outline" className="tabular-nums">
                    {memberPreview.excluded.length}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={memberPreview.excludedNodes.length === 0}
                    onClick={() =>
                      applyMemberPatch(
                        buildAddAllMembersPatch({
                          advanced: draftAdvanced,
                          currentMembers: memberPreview.included,
                          membersToAdd: memberPreview.excludedNodes,
                        })
                      )
                    }
                  >
                    <Icon icon={Plus} size="sm" />
                    添加全部节点
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={memberPreview.excludedGroups.length === 0}
                    onClick={handleAddAllGroups}
                  >
                    <Icon icon={Plus} size="sm" />
                    添加全部代理组
                  </Button>
                </div>
              </div>

              {cycleNotice ? <InlineNote tone="warning">{cycleNotice}</InlineNote> : null}

              {memberPreview.excluded.length > 6 ? (
                <Input
                  value={memberQuery}
                  onChange={(event) => setMemberQuery(event.target.value)}
                  placeholder="搜索未启用成员…"
                  aria-label="搜索未启用成员"
                  className="h-8 text-xs"
                />
              ) : null}

              {filteredExcludedMembers.length === 0 ? (
                <p className="text-xs text-fg-45">
                  {memberPreview.excluded.length === 0
                    ? nodes.length === 0
                      ? "暂无未启用成员（如未显示具体节点，请先在「导入源」刷新获取节点快照）。"
                      : "当前所有候选成员均已启用。"
                    : "没有匹配的未启用成员。"}
                </p>
              ) : (
                <div
                  aria-label="未启用成员"
                  className="custom-scrollbar flex max-h-40 flex-wrap gap-1.5 overflow-y-auto pr-1"
                >
                  {filteredExcludedMembers.map((member) => (
                    <Button
                      key={member.key}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleEnableMember(member)}
                      className="h-auto max-w-full gap-1 px-2 py-1 text-xs"
                    >
                      <Icon icon={Plus} size="xs" />
                      <span className="truncate">{memberLabel(member)}</span>
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {error ? (
            <p className="text-xs text-danger-note-fg" role="alert">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit">确定</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
