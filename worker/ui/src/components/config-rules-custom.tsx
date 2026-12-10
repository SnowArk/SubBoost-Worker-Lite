/**
 * 自定义完整规则（整段文本）与规则集库（搜索精选库 / 添加 .mrs 链接 / 管理已添加规则集）。
 */
import * as React from "react";
import { ArrowDown, ArrowUp, ArrowUpToLine, Check, FileCode2, Plus, Search, Trash2, Undo2 } from "lucide-react";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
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
import { Textarea } from "@subboost/ui/components/ui/textarea";
import { cn } from "@subboost/ui/lib/utils";
import { parseCustomRuleBatchImport } from "@subboost/core/rules/custom-rule-batch-import";
import { isLogicalRuleType } from "@subboost/core/rules/custom-rule-utils";
import {
  dedupeCustomRulesInConfig,
  inspectCustomRuleDuplicates,
  upsertCustomRulesInConfig,
  type CustomRuleDuplicateEntry,
  type CustomRuleInsertPosition,
  type CustomRuleMergeMode,
} from "@subboost/core/rules/custom-rule-api";
import { normalizeRuleModelFromConfig } from "@subboost/core/rules/rule-model";
import { ALL_RULES } from "@subboost/core/rules-database";
import { isMihomoOnlyCustomRule } from "@subboost/core/generator/rules";
import type { CustomRule, RuleSetBehavior } from "@subboost/core/types/config";
import { RULE_BEHAVIOR_LABELS, setCustomRuleSetTarget } from "../lib/proxy-group-editor";
import {
  CUSTOM_RULE_TYPE_META,
  catalogRuleSetPath,
  deleteCustomRule,
  fromTargetValue,
  inspectRuleSetLink,
  listOrderedCustomRules,
  listRuleTargetNames,
  listRuleTargetOptions,
  moveCustomRuleOrder,
  pinCustomRuleToTop,
  saveCustomRule,
  saveCustomRuleSet,
  supportsNoResolve,
  validateCustomRuleInput,
  type ConfigRecord,
  type CustomRuleInput,
  type OrderedCustomRuleEntry,
  type RuleTargetOption,
} from "../lib/rule-editor";

const PROBLEM_LIMIT = 6;
const CATALOG_PREVIEW_LIMIT = 24;

type NameLookup = Map<string, string>;

function targetName(target: CustomRule["target"], nameByValue: NameLookup): string {
  if (typeof target === "string") return target;
  return nameByValue.get(`${target.kind}:${target.id}`) ?? `${target.kind}:${target.id}`;
}

function targetSelectValue(target: CustomRule["target"]): string {
  if (typeof target === "string") {
    return target === "DIRECT" || target === "REJECT" ? `policy:${target}` : `raw:${target}`;
  }
  return `${target.kind}:${target.id}`;
}

function serializeRule(rule: Pick<CustomRule, "type" | "value" | "target" | "noResolve">, nameByValue: NameLookup): string {
  const text = [rule.type, rule.value, targetName(rule.target, nameByValue)].join(",");
  return rule.noResolve ? `${text},no-resolve` : text;
}

function useNameLookup(config: ConfigRecord) {
  const names = React.useMemo(() => listRuleTargetNames(config), [config]);
  const options = React.useMemo(() => listRuleTargetOptions(config), [config]);
  const nameByValue = React.useMemo(() => new Map(names.map((item) => [item.value, item.name])), [names]);
  const valueByName = React.useMemo(() => new Map(names.map((item) => [item.name, item.value])), [names]);
  return { names, options, nameByValue, valueByName };
}

// ---------------------------------------------------------------------------
// 自定义完整规则
// ---------------------------------------------------------------------------

const CUSTOM_RULE_TYPES = Object.keys(CUSTOM_RULE_TYPE_META) as CustomRule["type"][];

function matcherKeyOf(type: CustomRule["type"], value: string): string {
  return `${type}\u0000${value.trim().toLowerCase()}`;
}

function withFallbackTargetOption(
  options: RuleTargetOption[],
  value: string,
  fallbackLabel: string
): RuleTargetOption[] {
  if (options.some((item) => item.value === value)) return options;
  return [...options, { value, label: fallbackLabel }];
}

export type CustomRulesCardProps = {
  config: ConfigRecord;
  clashMode?: boolean;
  onChange: (next: ConfigRecord) => void;
};

type CustomRuleRowProps = {
  config: ConfigRecord;
  entry: OrderedCustomRuleEntry;
  rowIndex: number;
  total: number;
  clashMode: boolean;
  options: RuleTargetOption[];
  nameByValue: NameLookup;
  duplicate?: CustomRuleDuplicateEntry;
  displayIndexById: Map<string, number>;
  onChange: (next: ConfigRecord) => void;
};

function CustomRuleRow({
  config,
  entry,
  rowIndex,
  total,
  clashMode,
  options,
  nameByValue,
  duplicate,
  displayIndexById,
  onChange,
}: CustomRuleRowProps) {
  const { rule, generatedLine } = entry;
  const rowNumber = rowIndex + 1;
  const savedTargetValue = targetSelectValue(rule.target);
  const savedNoResolve = Boolean(rule.noResolve) && supportsNoResolve(rule.type);

  const [draftType, setDraftType] = React.useState<CustomRule["type"]>(rule.type);
  const [draftValue, setDraftValue] = React.useState(rule.value);
  const [draftTarget, setDraftTarget] = React.useState(savedTargetValue);
  const [draftNoResolve, setDraftNoResolve] = React.useState(savedNoResolve);
  const [rowError, setRowError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setDraftType(rule.type);
    setDraftValue(rule.value);
    setDraftTarget(savedTargetValue);
    setDraftNoResolve(savedNoResolve);
    setRowError(null);
  }, [rule.id, rule.type, rule.value, savedTargetValue, savedNoResolve]);

  const effectiveNoResolve = supportsNoResolve(draftType) && draftNoResolve;
  const isDirty =
    draftType !== rule.type ||
    draftValue.trim() !== rule.value ||
    draftTarget !== savedTargetValue ||
    effectiveNoResolve !== savedNoResolve;

  const rowOptions = React.useMemo(
    () => withFallbackTargetOption(options, draftTarget, targetName(rule.target, nameByValue)),
    [options, draftTarget, rule.target, nameByValue]
  );

  const commitDraft = React.useCallback(
    (next: {
      type: CustomRule["type"];
      value: string;
      target: string;
      noResolve: boolean;
    }) => {
      const input: CustomRuleInput = {
        type: next.type,
        value: next.value.trim(),
        target: next.target,
        noResolve: supportsNoResolve(next.type) && next.noResolve,
      };
      const error = validateCustomRuleInput(
        { type: input.type, value: input.value, target: fromTargetValue(input.target) },
        config,
        rule.id
      );
      if (error) {
        setRowError(error);
        return false;
      }
      setRowError(null);
      onChange(saveCustomRule(config, input, rule.id).config);
      return true;
    },
    [config, onChange, rule.id]
  );

  const handleTypeChange = (nextTypeValue: string) => {
    const nextType = nextTypeValue as CustomRule["type"];
    const nextNoResolve = supportsNoResolve(nextType) && draftNoResolve;
    setDraftType(nextType);
    setDraftNoResolve(nextNoResolve);
    commitDraft({
      type: nextType,
      value: draftValue,
      target: draftTarget,
      noResolve: nextNoResolve,
    });
  };

  const handleTargetChange = (nextTarget: string) => {
    setDraftTarget(nextTarget);
    commitDraft({
      type: draftType,
      value: draftValue,
      target: nextTarget,
      noResolve: draftNoResolve,
    });
  };

  const handleToggleNoResolve = () => {
    const nextNoResolve = !draftNoResolve;
    setDraftNoResolve(nextNoResolve);
    commitDraft({
      type: draftType,
      value: draftValue,
      target: draftTarget,
      noResolve: nextNoResolve,
    });
  };

  const handleResetDraft = () => {
    setDraftType(rule.type);
    setDraftValue(rule.value);
    setDraftTarget(savedTargetValue);
    setDraftNoResolve(savedNoResolve);
    setRowError(null);
  };

  const ruleText = serializeRule(rule, nameByValue);
  const winnerIndex = duplicate ? displayIndexById.get(duplicate.winnerId) : undefined;
  const duplicateLabel = duplicate
    ? duplicate.kind === "exact"
      ? winnerIndex
        ? `与第 ${winnerIndex} 条重复`
        : "完全重复"
      : winnerIndex
        ? `被第 ${winnerIndex} 条遮蔽`
        : "同条件冲突"
    : null;

  return (
    <li className="space-y-2 rounded-xl border border-ink/10 bg-ink/5 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-2xs font-medium tabular-nums text-fg-60">
            {`#${rowNumber}`}
          </span>
          {duplicateLabel ? (
            <Badge variant="outline" className="border-warning-note-border bg-warning-note-bg text-warning-note-fg">
              {duplicateLabel}
            </Badge>
          ) : null}
          {!clashMode && isMihomoOnlyCustomRule(rule) ? (
            <Badge variant="outline">仅 Clash 专用</Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {isDirty ? (
            <>
              <IconButton
                label={`保存第 ${rowNumber} 条规则`}
                variant="secondary"
                onClick={() =>
                  commitDraft({
                    type: draftType,
                    value: draftValue,
                    target: draftTarget,
                    noResolve: draftNoResolve,
                  })
                }
                className="size-7"
              >
                <Icon icon={Check} />
              </IconButton>
              <IconButton
                label={`还原第 ${rowNumber} 条规则`}
                variant="ghost"
                onClick={handleResetDraft}
                className="size-7"
              >
                <Icon icon={Undo2} />
              </IconButton>
            </>
          ) : null}
          {supportsNoResolve(draftType) ? (
            <Button
              type="button"
              size="sm"
              variant={draftNoResolve ? "secondary" : "ghost"}
              aria-pressed={draftNoResolve}
              aria-label={`第 ${rowNumber} 条跳过 DNS 解析 (no-resolve)`}
              onClick={handleToggleNoResolve}
              className="h-7 px-2 font-mono text-2xs"
            >
              no-resolve
            </Button>
          ) : null}
          <IconButton
            label={`置顶规则 ${ruleText}`}
            variant="ghost"
            disabled={rowIndex === 0 && generatedLine === 1}
            onClick={() => onChange(pinCustomRuleToTop(config, rule.id))}
            className="size-7"
          >
            <Icon icon={ArrowUpToLine} />
          </IconButton>
          <IconButton
            label={`上移规则 ${ruleText}`}
            variant="ghost"
            disabled={rowIndex === 0}
            onClick={() => onChange(moveCustomRuleOrder(config, rule.id, -1))}
            className="size-7"
          >
            <Icon icon={ArrowUp} />
          </IconButton>
          <IconButton
            label={`下移规则 ${ruleText}`}
            variant="ghost"
            disabled={rowIndex === total - 1}
            onClick={() => onChange(moveCustomRuleOrder(config, rule.id, 1))}
            className="size-7"
          >
            <Icon icon={ArrowDown} />
          </IconButton>
          <IconButton
            label={`删除规则 ${ruleText}`}
            variant="ghost"
            onClick={() => onChange(deleteCustomRule(config, rule.id))}
            className="size-7"
          >
            <Icon icon={Trash2} />
          </IconButton>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_12.5rem] lg:grid-cols-[19rem_minmax(0,1fr)_13rem]">
        <Select value={draftType} onValueChange={handleTypeChange}>
          <SelectTrigger aria-label={`第 ${rowNumber} 条规则类型`} className="h-8 px-3 text-xs sm:order-1 lg:order-none">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CUSTOM_RULE_TYPES.map((typeOption) => (
              <SelectItem key={typeOption} value={typeOption}>
                {CUSTOM_RULE_TYPE_META[typeOption].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Input
          value={draftValue}
          onChange={(event) => {
            setDraftValue(event.target.value);
            if (rowError) setRowError(null);
          }}
          onBlur={() => {
            if (isDirty) {
              commitDraft({
                type: draftType,
                value: draftValue,
                target: draftTarget,
                noResolve: draftNoResolve,
              });
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitDraft({
                type: draftType,
                value: draftValue,
                target: draftTarget,
                noResolve: draftNoResolve,
              });
            } else if (event.key === "Escape") {
              event.preventDefault();
              handleResetDraft();
            }
          }}
          aria-label={`第 ${rowNumber} 条规则值`}
          placeholder={CUSTOM_RULE_TYPE_META[draftType].placeholder}
          spellCheck={false}
          className="h-8 font-mono text-xs sm:order-3 sm:col-span-2 lg:order-none lg:col-span-1"
        />

        <Select value={draftTarget} onValueChange={handleTargetChange}>
          <SelectTrigger aria-label={`第 ${rowNumber} 条规则目标`} className="h-8 px-3 text-xs sm:order-2 lg:order-none">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {rowOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {rowError ? (
        <p className="text-xs text-danger-note-fg" role="alert">
          {rowError}
        </p>
      ) : null}
    </li>
  );
}

export function CustomRulesCard({ config, clashMode = true, onChange }: CustomRulesCardProps) {
  const { names, options, nameByValue, valueByName } = useNameLookup(config);
  const { items, invalidCount } = React.useMemo(() => listOrderedCustomRules(config), [config]);
  const duplicateReport = React.useMemo(() => inspectCustomRuleDuplicates(config), [config]);
  const clashOnlyCount = React.useMemo(
    () => items.filter((item) => isMihomoOnlyCustomRule(item.rule)).length,
    [items]
  );

  const duplicateById = React.useMemo(
    () => new Map(duplicateReport.entries.map((entry) => [entry.id, entry])),
    [duplicateReport.entries]
  );
  const displayIndexById = React.useMemo(
    () => new Map(items.map((item, index) => [item.rule.id, index + 1])),
    [items]
  );

  // 按规则类型分类筛选
  const [typeFilter, setTypeFilter] = React.useState<CustomRule["type"] | "ALL">("ALL");
  const typeCounts = React.useMemo(() => {
    const counts = new Map<CustomRule["type"], number>();
    for (const item of items) {
      counts.set(item.rule.type, (counts.get(item.rule.type) ?? 0) + 1);
    }
    return CUSTOM_RULE_TYPES
      .map((type) => ({ type, count: counts.get(type) ?? 0 }))
      .filter((item) => item.count > 0);
  }, [items]);

  React.useEffect(() => {
    if (typeFilter !== "ALL" && !typeCounts.some((item) => item.type === typeFilter)) {
      setTypeFilter("ALL");
    }
  }, [typeCounts, typeFilter]);

  const visibleEntries = React.useMemo(
    () =>
      items
        .map((entry, realIndex) => ({ entry, realIndex }))
        .filter(({ entry }) => typeFilter === "ALL" || entry.rule.type === typeFilter),
    [items, typeFilter]
  );

  // 新增单行表单
  const defaultTarget = options[0]?.value ?? "policy:DIRECT";
  const [newType, setNewType] = React.useState<CustomRule["type"]>("DOMAIN-SUFFIX");
  const [newValue, setNewValue] = React.useState("");
  const [newTarget, setNewTarget] = React.useState(defaultTarget);
  const [newNoResolve, setNewNoResolve] = React.useState(false);
  const [insertPosition, setInsertPosition] = React.useState<CustomRuleInsertPosition>("top");
  const [addError, setAddError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!options.some((item) => item.value === newTarget)) {
      setNewTarget(defaultTarget);
    }
  }, [defaultTarget, options, newTarget]);

  const trimmedNewValue = newValue.trim();
  const matchedExistingIndex = React.useMemo(() => {
    if (!trimmedNewValue) return -1;
    const key = matcherKeyOf(newType, trimmedNewValue);
    return items.findIndex((item) => matcherKeyOf(item.rule.type, item.rule.value) === key);
  }, [items, newType, trimmedNewValue]);

  const matchedExisting = matchedExistingIndex >= 0 ? items[matchedExistingIndex] : null;
  const isExactExistingMatch = Boolean(
    matchedExisting &&
      targetSelectValue(matchedExisting.rule.target) === newTarget &&
      (Boolean(matchedExisting.rule.noResolve) && supportsNoResolve(newType)) ===
        (newNoResolve && supportsNoResolve(newType))
  );
  const isConflictExistingMatch = Boolean(matchedExisting && !isExactExistingMatch);

  const submitSingleRule = (event: React.FormEvent) => {
    event.preventDefault();
    const candidateTarget = fromTargetValue(newTarget);
    if (isExactExistingMatch) {
      setAddError("已经有一条相同的规则");
      return;
    }
    const validationError = validateCustomRuleInput(
      { type: newType, value: newValue, target: candidateTarget },
      config,
      matchedExisting?.rule.id
    );
    if (validationError) {
      setAddError(validationError);
      return;
    }

    const result = upsertCustomRulesInConfig(config, {
      rule: {
        type: newType,
        value: trimmedNewValue,
        target: candidateTarget,
        noResolve: supportsNoResolve(newType) && newNoResolve,
      },
      mode: isConflictExistingMatch ? "upsert" : "append",
      position: insertPosition,
    });
    if (!result.ok) {
      setAddError(result.error);
      return;
    }
    setAddError(null);
    setNewValue("");
    setNewNoResolve(false);
    if (typeFilter !== "ALL" && typeFilter !== newType) {
      setTypeFilter("ALL");
    }
    if (result.changed) {
      onChange(result.config);
    }
  };

  // 折叠式批量粘贴导入
  const [batchOpen, setBatchOpen] = React.useState(false);
  const [batchText, setBatchText] = React.useState("");
  const [batchMode, setBatchMode] = React.useState<CustomRuleMergeMode>("upsert");
  const [batchPosition, setBatchPosition] = React.useState<CustomRuleInsertPosition>("top");
  const [batchError, setBatchError] = React.useState<string | null>(null);

  const existingByMatcher = React.useMemo(() => {
    const map = new Map<string, OrderedCustomRuleEntry>();
    for (const item of items) {
      const key = matcherKeyOf(item.rule.type, item.rule.value);
      if (!map.has(key)) map.set(key, item);
    }
    return map;
  }, [items]);

  const batchParsed = React.useMemo(
    () =>
      parseCustomRuleBatchImport({
        text: batchText,
        defaultType: "DOMAIN-SUFFIX",
        defaultTarget: "",
        defaultNoResolve: false,
        targetOptions: names.map((item) => item.name),
        existingRules: batchMode === "append" ? items.map((item) => item.rule) : [],
        existingRuleSets: [],
      }),
    [batchMode, batchText, items, names]
  );

  const batchSummary = React.useMemo(() => {
    const seenBatchMatchers = new Set<string>();
    const readyRules: CustomRule[] = [];
    let batchCollapsed = 0;
    let willAdd = 0;
    let willUpdate = 0;
    let skipExact = batchParsed.duplicateCount;

    for (const rule of batchParsed.rules) {
      const key = matcherKeyOf(rule.type, rule.value);
      const ruleTargetValue =
        typeof rule.target === "string"
          ? valueByName.get(rule.target) ?? targetSelectValue(rule.target)
          : targetSelectValue(rule.target);
      if (batchMode === "upsert") {
        if (seenBatchMatchers.has(key)) {
          batchCollapsed += 1;
          continue;
        }
        seenBatchMatchers.add(key);
        const existing = existingByMatcher.get(key);
        if (existing) {
          const sameTarget =
            targetSelectValue(existing.rule.target) === ruleTargetValue &&
            (Boolean(existing.rule.noResolve) && supportsNoResolve(rule.type)) ===
              (Boolean(rule.noResolve) && supportsNoResolve(rule.type));
          if (sameTarget) {
            skipExact += 1;
            continue;
          }
          willUpdate += 1;
        } else {
          willAdd += 1;
        }
      } else {
        willAdd += 1;
      }
      readyRules.push(rule);
    }

    const ruleSetLines = batchParsed.items.filter((item) => item.rule?.type === "RULE-SET").length;
    const problems = batchParsed.items.filter((item) => item.status === "error");

    return {
      readyRules,
      willAdd,
      willUpdate,
      skipExact: skipExact + batchCollapsed,
      ruleSetLines,
      problems,
    };
  }, [batchMode, batchParsed, existingByMatcher, valueByName]);

  const submitBatchImport = () => {
    if (batchSummary.problems.length > 0 || batchSummary.readyRules.length === 0) return;
    const result = upsertCustomRulesInConfig(config, {
      rules: batchSummary.readyRules.map((rule) => ({
        type: rule.type,
        value: rule.value,
        target:
          typeof rule.target === "string"
            ? valueByName.get(rule.target) ?? rule.target
            : rule.target,
        noResolve: Boolean(rule.noResolve),
      })),
      mode: batchMode,
      position: batchPosition,
    });
    if (!result.ok) {
      setBatchError(result.error);
      return;
    }
    setBatchError(null);
    setBatchText("");
    setBatchOpen(false);
    setTypeFilter("ALL");
    if (result.changed) {
      onChange(result.config);
    }
  };

  const applyDedupe = (scope: "all" | "exact") => {
    const result = dedupeCustomRulesInConfig(config, { scope });
    if (result.ok && result.changed) {
      onChange(result.config);
    }
  };

  return (
    <Card aria-label="自定义完整规则">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="space-y-1.5">
          <CardTitle>{`自定义完整规则（${items.length}）`}</CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            逐行管理自定义规则，可直接修改类型、匹配值、目标分组与优先级顺序；支持添加前冲突提醒与一键去重。
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant={batchOpen ? "secondary" : "outline"}
          aria-expanded={batchOpen}
          onClick={() => {
            setBatchOpen((open) => !open);
            setBatchError(null);
          }}
          className="shrink-0 self-start"
        >
          <Icon icon={FileCode2} size="sm" />
          {batchOpen ? "收起批量导入" : "批量导入"}
        </Button>
      </CardHeader>

      <CardContent className="space-y-3">
        {clashMode || clashOnlyCount === 0 ? null : (
          <InlineNote tone="warning">
            {`其中 ${clashOnlyCount} 条是 GEOSITE / GEOIP / PROCESS-NAME / NETWORK / 复合逻辑规则，只有 Clash Meta / mihomo 支持，当前模式下不生成；配置本身保留，切到「Clash 专用」即恢复。`}
          </InlineNote>
        )}

        <form onSubmit={submitSingleRule} className="space-y-2.5 rounded-xl border border-ink/10 bg-ink/5 p-3">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_12.5rem] lg:grid-cols-[19rem_minmax(0,1fr)_13rem]">
            <Select
              value={newType}
              onValueChange={(value) => {
                const nextType = value as CustomRule["type"];
                setNewType(nextType);
                if (!supportsNoResolve(nextType)) setNewNoResolve(false);
                setAddError(null);
              }}
            >
              <SelectTrigger aria-label="新规则类型" className="px-3 text-xs sm:order-1 lg:order-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CUSTOM_RULE_TYPES.map((typeOption) => (
                  <SelectItem key={typeOption} value={typeOption}>
                    {CUSTOM_RULE_TYPE_META[typeOption].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Input
              value={newValue}
              onChange={(event) => {
                setNewValue(event.target.value);
                if (addError) setAddError(null);
              }}
              aria-label="新规则匹配值"
              placeholder={CUSTOM_RULE_TYPE_META[newType].placeholder}
              spellCheck={false}
              className="font-mono text-xs sm:order-3 sm:col-span-2 lg:order-none lg:col-span-1"
            />

            <Select
              value={newTarget}
              onValueChange={(value) => {
                setNewTarget(value);
                setAddError(null);
              }}
            >
              <SelectTrigger aria-label="新规则目标分组" className="px-3 text-xs sm:order-2 lg:order-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={insertPosition}
                onValueChange={(value) => setInsertPosition(value === "bottom" ? "bottom" : "top")}
              >
                <SelectTrigger aria-label="新规则插入位置" className="h-8 w-auto min-w-[13rem] px-3 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="top">插入到最前（高优先级）</SelectItem>
                  <SelectItem value="bottom">追加到规则段末尾</SelectItem>
                </SelectContent>
              </Select>

              {supportsNoResolve(newType) ? (
                <Button
                  type="button"
                  size="sm"
                  variant={newNoResolve ? "secondary" : "outline"}
                  aria-pressed={newNoResolve}
                  aria-label="新规则跳过 DNS 解析 (no-resolve)"
                  onClick={() => setNewNoResolve((checked) => !checked)}
                  className="h-8 font-mono text-2xs"
                >
                  no-resolve
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isExactExistingMatch && matchedExisting && matchedExisting.generatedLine !== 1 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onChange(pinCustomRuleToTop(config, matchedExisting.rule.id));
                    setNewValue("");
                    setAddError(null);
                  }}
                >
                  置顶已有规则
                </Button>
              ) : null}
              <Button type="submit" size="sm" disabled={isExactExistingMatch}>
                <Icon icon={Plus} size="sm" />
                {isConflictExistingMatch ? "覆盖已有规则" : "添加规则"}
              </Button>
            </div>
          </div>

          {isLogicalRuleType(newType) ? (
            <p className="text-2xs leading-relaxed text-fg-45">
              复合规则填写带外层括号的条件表达式（内层子条件不写目标分组），例如{" "}
              <code className="font-mono">((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))</code>。
            </p>
          ) : null}

          {matchedExisting ? (
            <InlineNote tone="warning" variant="plain">
              {isExactExistingMatch
                ? `第 ${matchedExistingIndex + 1} 条已是相同规则，无需重复添加。`
                : `第 ${matchedExistingIndex + 1} 条已有同条件规则（当前指向「${targetName(matchedExisting.rule.target, nameByValue)}」），提交后将直接覆盖更新，避免冲突。`}
            </InlineNote>
          ) : null}
          {addError ? (
            <p className="text-xs text-danger-note-fg" role="alert">
              {addError}
            </p>
          ) : null}
        </form>

        {batchOpen ? (
          <div className="space-y-2.5 rounded-xl border border-ink/10 bg-surface p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-medium text-fg-80">从 Clash 规则文本批量导入</h4>
              <span className="text-2xs text-fg-45">空行与注释（# 或 //）自动跳过，重复条目自动过滤或覆盖</span>
            </div>
            <Textarea
              value={batchText}
              onChange={(event) => {
                setBatchText(event.target.value);
                setBatchError(null);
              }}
              aria-label="批量导入规则文本"
              placeholder={"DOMAIN-SUFFIX,example.net,🚀 节点选择\nIP-CIDR,192.0.2.0/24,DIRECT,no-resolve"}
              spellCheck={false}
              className="min-h-[112px] resize-y font-mono text-xs"
            />
            {batchText.trim() ? (
              <p className="text-xs text-fg-60">
                {[
                  `可新增 ${batchSummary.willAdd} 条`,
                  batchSummary.willUpdate > 0 ? `可覆盖 ${batchSummary.willUpdate} 条` : "",
                  batchSummary.skipExact > 0 ? `自动跳过重复 ${batchSummary.skipExact} 条` : "",
                  batchSummary.problems.length > 0 ? `无法解析 ${batchSummary.problems.length} 行` : "",
                  batchSummary.ruleSetLines > 0 ? `RULE-SET ${batchSummary.ruleSetLines} 行跳过` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            ) : null}
            {batchSummary.problems.length > 0 ? (
              <InlineNote tone="warning">
                <div className="space-y-1">
                  {batchSummary.problems.slice(0, PROBLEM_LIMIT).map((item) => (
                    <p key={item.lineNumber} className="break-all">
                      {`第 ${item.lineNumber} 行：${item.message}`}
                    </p>
                  ))}
                  {batchSummary.problems.length > PROBLEM_LIMIT ? (
                    <p>{`另有 ${batchSummary.problems.length - PROBLEM_LIMIT} 行存在格式问题。`}</p>
                  ) : null}
                </div>
              </InlineNote>
            ) : null}
            {batchSummary.ruleSetLines > 0 ? (
              <InlineNote variant="plain" tone="warning">
                {`有 ${batchSummary.ruleSetLines} 行是 RULE-SET 规则集，请在上方「自定义规则集」分区添加。`}
              </InlineNote>
            ) : null}
            {batchError ? (
              <p className="text-xs text-danger-note-fg" role="alert">
                {batchError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={batchMode}
                  onValueChange={(value) => setBatchMode(value === "append" ? "append" : "upsert")}
                >
                  <SelectTrigger aria-label="批量导入去重策略" className="h-8 w-auto min-w-[12.5rem] px-3 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="upsert">同条件覆盖已有规则</SelectItem>
                    <SelectItem value="append">跳过所有重复规则</SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  value={batchPosition}
                  onValueChange={(value) => setBatchPosition(value === "bottom" ? "bottom" : "top")}
                >
                  <SelectTrigger aria-label="批量导入插入位置" className="h-8 w-auto min-w-[10.5rem] px-3 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="top">插入到最前</SelectItem>
                    <SelectItem value="bottom">追加到末尾</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!batchText}
                  onClick={() => {
                    setBatchText("");
                    setBatchError(null);
                  }}
                >
                  清空
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={batchSummary.problems.length > 0 || batchSummary.readyRules.length === 0}
                  onClick={submitBatchImport}
                >
                  {`确认导入（${batchSummary.readyRules.length} 条）`}
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {duplicateReport.redundantCount > 0 ? (
          <InlineNote tone="warning">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {duplicateReport.conflictCount === 0
                  ? `检测到 ${duplicateReport.exactCount} 条完全重复的规则，可一键清理保留靠前规则。`
                  : duplicateReport.exactCount === 0
                    ? `检测到 ${duplicateReport.conflictCount} 条同类型同值但目标不同的冲突规则，排在后面的规则会被前方命中的规则遮蔽。`
                    : `检测到 ${duplicateReport.redundantCount} 条重复或冲突规则（完全重复 ${duplicateReport.exactCount} 条、被遮蔽 ${duplicateReport.conflictCount} 条）。`}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {duplicateReport.exactCount > 0 && duplicateReport.conflictCount > 0 ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => applyDedupe("exact")}>
                    {`仅清完全重复（${duplicateReport.exactCount}）`}
                  </Button>
                ) : null}
                <Button type="button" size="sm" variant="secondary" onClick={() => applyDedupe("all")}>
                  {`一键去重（移除 ${duplicateReport.redundantCount} 条）`}
                </Button>
              </div>
            </div>
          </InlineNote>
        ) : null}

        <div className="space-y-2 border-t border-ink/10 pt-3">
          {items.length > 0 ? (
            <div role="group" aria-label="按规则类型筛选" className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={typeFilter === "ALL" ? "secondary" : "ghost"}
                aria-pressed={typeFilter === "ALL"}
                onClick={() => setTypeFilter("ALL")}
                className="h-7 px-2.5 text-xs"
              >
                {`全部 (${items.length})`}
              </Button>
              {typeCounts.map(({ type, count }) => (
                <Button
                  key={type}
                  type="button"
                  size="sm"
                  variant={typeFilter === type ? "secondary" : "ghost"}
                  aria-pressed={typeFilter === type}
                  onClick={() => setTypeFilter(type)}
                  className="h-7 px-2.5 font-mono text-2xs"
                >
                  {`${type} (${count})`}
                </Button>
              ))}
            </div>
          ) : null}
          {items.length === 0 ? (
            <EmptyState>还没有自定义规则。在上方填写类型、匹配值和目标分组即可逐行添加。</EmptyState>
          ) : (
            <ul aria-label="现有自定义规则" className="space-y-2">
              {visibleEntries.map(({ entry, realIndex }) => (
                <CustomRuleRow
                  key={entry.rule.id}
                  config={config}
                  entry={entry}
                  rowIndex={realIndex}
                  total={items.length}
                  clashMode={clashMode}
                  options={options}
                  nameByValue={nameByValue}
                  duplicate={duplicateById.get(entry.rule.id)}
                  displayIndexById={displayIndexById}
                  onChange={onChange}
                />
              ))}
            </ul>
          )}
          {invalidCount > 0 ? (
            <InlineNote tone="warning">
              {`有 ${invalidCount} 条自定义规则格式无效，生成时会被忽略，可在「高级 JSON」里修改。`}
            </InlineNote>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 规则集库与自定义规则集
// ---------------------------------------------------------------------------

export type RuleSetsCardProps = {
  config: ConfigRecord;
  clashMode?: boolean;
  onChange: (next: ConfigRecord) => void;
  onDelete: (id: string) => void;
};

export function RuleSetsCard({ config, clashMode = true, onChange, onDelete }: RuleSetsCardProps) {
  const { options, nameByValue } = useNameLookup(config);
  const ruleSets = React.useMemo(() => normalizeRuleModelFromConfig(config).customRuleSets, [config]);
  const rawCount = Array.isArray(config.customRuleSets) ? config.customRuleSets.length : 0;
  const invalidCount = Math.max(0, rawCount - ruleSets.length);

  const defaultTarget = options[0]?.value ?? "policy:DIRECT";
  const [target, setTarget] = React.useState(defaultTarget);
  React.useEffect(() => {
    if (!options.some((item) => item.value === target)) {
      setTarget(defaultTarget);
    }
  }, [defaultTarget, options, target]);

  const [keyword, setKeyword] = React.useState("");
  const [linkInput, setLinkInput] = React.useState("");
  const [manualBehavior, setManualBehavior] = React.useState<RuleSetBehavior>("domain");
  const [linkError, setLinkError] = React.useState<string | null>(null);

  const existingPaths = React.useMemo(
    () => new Set(ruleSets.map((item) => item.path.trim())),
    [ruleSets]
  );

  const matchedCatalog = React.useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return [];
    return ALL_RULES.filter(
      (item) =>
        item.id.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.nameZh.toLowerCase().includes(q)
    ).slice(0, CATALOG_PREVIEW_LIMIT);
  }, [keyword]);

  const inspectedLink = React.useMemo(
    () => (linkInput.trim() ? inspectRuleSetLink(linkInput) : null),
    [linkInput]
  );

  const addFromCatalog = (item: (typeof ALL_RULES)[number]) => {
    const path = catalogRuleSetPath(item);
    const { config: next } = saveCustomRuleSet(config, {
      idHint: item.id,
      name: item.nameZh || item.name,
      behavior: item.behavior,
      path,
      target,
      noResolve: item.behavior === "ipcidr",
    });
    onChange(next);
  };

  const addManualLink = (event: React.FormEvent) => {
    event.preventDefault();
    const result = inspectRuleSetLink(linkInput);
    if (!result.ok) {
      setLinkError(result.error);
      return;
    }
    const behavior = result.behavior ?? manualBehavior;
    const { config: next } = saveCustomRuleSet(config, {
      idHint: result.name,
      name: result.name,
      behavior,
      path: result.path,
      target,
      noResolve: behavior === "ipcidr",
    });
    setLinkError(null);
    setLinkInput("");
    onChange(next);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{`自定义规则集（${ruleSets.length}）`}</CardTitle>
        <p className="text-xs leading-relaxed text-fg-45">
          {`内置 36 个分流组已自带常用 .mrs 规则集；如需补充其他规则，可从内置 300+ MetaCubeX 精选规则库搜索添加，或粘贴自定义 .mrs 链接。`}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {clashMode ? null : (
          <InlineNote tone="warning">
            规则集依赖 RULE-SET 与 rule-providers，只在「Clash 专用」模式输出；当前模式下配置保留但不生成。
          </InlineNote>
        )}

        <div className={cn("space-y-3 rounded-xl border border-ink/10 bg-ink/5 p-3", !clashMode && "opacity-60")}>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_14rem]">
            <div className="relative">
              <Input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜索精选规则库（如 openai、bilibili、netflix、cn）"
                aria-label="搜索精选规则库"
              />
            </div>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger aria-label="添加规则集的目标分组">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {keyword.trim() ? (
            matchedCatalog.length === 0 ? (
              <p className="flex items-center gap-1.5 text-xs text-fg-45">
                <Icon icon={Search} size="sm" />
                没有匹配的精选规则集，可以在下方直接粘贴 .mrs 链接。
              </p>
            ) : (
              <ul aria-label="规则库搜索结果" className="max-h-56 space-y-1.5 overflow-y-auto custom-scrollbar pr-1">
                {matchedCatalog.map((item) => {
                  const path = catalogRuleSetPath(item);
                  const added = existingPaths.has(path);
                  return (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-ink/10 bg-surface px-2.5 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-fg">{`${item.name}（${item.nameZh}）`}</span>
                          <Badge variant="outline">{RULE_BEHAVIOR_LABELS[item.behavior] ?? item.behavior}</Badge>
                        </div>
                        <p className="truncate font-mono text-2xs text-fg-45">{path}</p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={added ? "ghost" : "secondary"}
                        disabled={added}
                        onClick={() => addFromCatalog(item)}
                      >
                        <Icon icon={Plus} size="sm" />
                        {added ? "已添加" : "添加"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}

          <form onSubmit={addManualLink} className="space-y-2 border-t border-ink/10 pt-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                value={linkInput}
                onChange={(event) => {
                  setLinkInput(event.target.value);
                  setLinkError(null);
                }}
                placeholder="https://example.com/geosite/custom.mrs"
                aria-label="自定义规则集 .mrs 链接"
                className="flex-1 font-mono text-xs"
              />
              {inspectedLink?.ok && inspectedLink.behavior === null ? (
                <Select value={manualBehavior} onValueChange={(v) => setManualBehavior(v as RuleSetBehavior)}>
                  <SelectTrigger aria-label="规则集行为类型" className="sm:w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="domain">域名规则</SelectItem>
                    <SelectItem value="ipcidr">IP 段规则</SelectItem>
                  </SelectContent>
                </Select>
              ) : null}
              <Button type="submit" variant="secondary" className="shrink-0">
                添加链接
              </Button>
            </div>
            {linkError ? (
              <p className="text-xs text-danger-note-fg" role="alert">
                {linkError}
              </p>
            ) : null}
          </form>
        </div>

        <div className={cn("space-y-2", !clashMode && "opacity-60")}>
          {ruleSets.length === 0 ? (
            <EmptyState>还没有额外添加的自定义规则集。内置 36 个分流组自带的规则集已在各组内生效。</EmptyState>
          ) : (
            <ul aria-label="自定义规则集" className="space-y-1.5">
              {ruleSets.map((ruleSet) => (
                <li
                  key={ruleSet.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-ink/10 bg-ink/5 px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="break-all text-xs font-medium text-fg-80">{ruleSet.name}</span>
                      <Badge variant="outline">
                        {RULE_BEHAVIOR_LABELS[ruleSet.behavior] ?? ruleSet.behavior}
                      </Badge>
                    </div>
                    <p className="break-all font-mono text-2xs leading-relaxed text-fg-45">{ruleSet.path}</p>
                  </div>
                  <Select
                    value={targetSelectValue(ruleSet.target)}
                    onValueChange={(value) => onChange(setCustomRuleSetTarget(config, ruleSet.id, value))}
                  >
                    <SelectTrigger
                      aria-label={`规则集 ${ruleSet.name} 目标`}
                      className="h-8 w-40 shrink-0 text-xs"
                    >
                      <SelectValue placeholder={targetName(ruleSet.target, nameByValue)} />
                    </SelectTrigger>
                    <SelectContent>
                      {options.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <IconButton
                    label={`删除规则集 ${ruleSet.name}`}
                    variant="ghost"
                    onClick={() => onDelete(ruleSet.id)}
                    className="size-7 shrink-0"
                  >
                    <Icon icon={Trash2} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
          {invalidCount > 0 ? (
            <InlineNote tone="warning">
              {`有 ${invalidCount} 个规则集格式无效或 id 重复，生成时会被忽略。`}
            </InlineNote>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
