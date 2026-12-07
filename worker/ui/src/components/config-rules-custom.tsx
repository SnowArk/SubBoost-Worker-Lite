/**
 * 自定义完整规则（整段文本）与规则集库（搜索精选库 / 添加 .mrs 链接 / 管理已添加规则集）。
 */
import * as React from "react";
import { Plus, Search, Trash2 } from "lucide-react";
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
import { normalizeRuleModelFromConfig } from "@subboost/core/rules/rule-model";
import { ALL_RULES } from "@subboost/core/rules-database";
import { isMihomoOnlyCustomRule } from "@subboost/core/generator/rules";
import type { CustomRule, RuleSetBehavior } from "@subboost/core/types/config";
import { RULE_BEHAVIOR_LABELS, setCustomRuleSetTarget } from "../lib/proxy-group-editor";
import {
  catalogRuleSetPath,
  inspectRuleSetLink,
  listRuleTargetNames,
  listRuleTargetOptions,
  readCustomRules,
  saveCustomRuleSet,
  type ConfigRecord,
  type CustomRuleInput,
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

export type CustomRulesCardProps = {
  config: ConfigRecord;
  clashMode?: boolean;
  onApply: (rules: CustomRuleInput[]) => void;
  onDelete: (id: string) => void;
};

export function CustomRulesCard({ config, clashMode = true, onApply, onDelete }: CustomRulesCardProps) {
  const { names, nameByValue, valueByName } = useNameLookup(config);
  const { rules, invalidCount } = React.useMemo(() => readCustomRules(config), [config]);
  const clashOnlyCount = React.useMemo(() => rules.filter(isMihomoOnlyCustomRule).length, [rules]);
  const rulesText = React.useMemo(
    () => rules.map((rule) => serializeRule(rule, nameByValue)).join("\n"),
    [rules, nameByValue]
  );

  const [text, setText] = React.useState(rulesText);
  React.useEffect(() => setText(rulesText), [rulesText]);

  const parsed = React.useMemo(
    () =>
      parseCustomRuleBatchImport({
        text,
        defaultType: "DOMAIN-SUFFIX",
        defaultTarget: "",
        defaultNoResolve: false,
        targetOptions: names.map((item) => item.name),
        existingRules: [],
        existingRuleSets: [],
      }),
    [text, names]
  );

  const appliedText = React.useMemo(
    () => parsed.rules.map((rule) => serializeRule(rule, nameByValue)).join("\n"),
    [parsed.rules, nameByValue]
  );
  const ruleSetLines = parsed.items.filter((item) => item.rule?.type === "RULE-SET").length;
  const problems = parsed.items.filter((item) => item.status === "error" || item.status === "duplicate");
  const canApply =
    parsed.rules.length > 0 &&
    parsed.errorCount === 0 &&
    parsed.duplicateCount === 0 &&
    appliedText !== rulesText;

  const apply = () => {
    if (!canApply) return;
    onApply(
      parsed.rules.map((rule) => ({
        type: rule.type,
        value: rule.value,
        target:
          typeof rule.target === "string"
            ? valueByName.get(rule.target) ?? `raw:${rule.target}`
            : `${rule.target.kind}:${rule.target.id}`,
        noResolve: Boolean(rule.noResolve),
      }))
    );
  };

  const statusText = [
    `可写入 ${parsed.rules.length} 条`,
    parsed.duplicateCount > 0 ? `重复 ${parsed.duplicateCount} 行` : "",
    parsed.errorCount > 0 ? `无法解析 ${parsed.errorCount} 行` : "",
    ruleSetLines > 0 ? `规则集行 ${ruleSetLines} 不写入` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Card>
      <CardHeader>
        <CardTitle>自定义完整规则</CardTitle>
        <p className="text-xs leading-relaxed text-fg-45">
          {`每行一条完整 Clash 规则，例如 DOMAIN-SUFFIX,example.net,🚀 节点选择；目标写分流组名称或 DIRECT / REJECT。空行与注释（# 或 //）会跳过；应用时用这些行整段替换现有的自定义规则。`}
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {clashMode || clashOnlyCount === 0 ? null : (
          <InlineNote tone="warning">
            {`其中 ${clashOnlyCount} 条是 GEOSITE / GEOIP / PROCESS-NAME，只有 Clash Meta / mihomo 支持，当前模式下不生成；配置本身保留，切到「Clash 专用」即恢复。`}
          </InlineNote>
        )}
        <Textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label="自定义完整规则"
          placeholder={"DOMAIN-SUFFIX,example.net,🚀 节点选择\nIP-CIDR,192.0.2.0/24,DIRECT,no-resolve"}
          spellCheck={false}
          className="min-h-[132px] resize-y font-mono text-xs"
        />
        {text.trim() ? <p className="text-xs text-fg-60">{statusText}</p> : null}
        {problems.length > 0 ? (
          <InlineNote tone="warning">
            <div className="space-y-1">
              {problems.slice(0, PROBLEM_LIMIT).map((item) => (
                <p key={item.lineNumber} className="break-all">
                  {`第 ${item.lineNumber} 行：${item.message}`}
                </p>
              ))}
              {problems.length > PROBLEM_LIMIT ? <p>{`另有 ${problems.length - PROBLEM_LIMIT} 行有同样的问题。`}</p> : null}
              <p>有错误或重复的行时不能应用，改掉后再试。</p>
            </div>
          </InlineNote>
        ) : null}
        {ruleSetLines > 0 ? (
          <InlineNote variant="plain" tone="warning">
            {`有 ${ruleSetLines} 行是 RULE-SET 规则集，请在上方「规则集库」分区添加，这些行不会写进自定义规则。`}
          </InlineNote>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" onClick={apply} disabled={!canApply}>
            应用规则
          </Button>
          <Button type="button" variant="ghost" onClick={() => setText(rulesText)} disabled={text === rulesText}>
            还原
          </Button>
          <span className="text-2xs text-fg-45">应用后文本框会按实际写入的规则重排。</span>
        </div>

        <div className="space-y-2 border-t border-ink/10 pt-3">
          <h4 className="text-xs font-medium text-fg-60">{`现有自定义规则（${rules.length}）`}</h4>
          {rules.length === 0 ? (
            <EmptyState>还没有自定义规则。把整条规则粘贴到上面的文本框并应用，它就会出现在这里。</EmptyState>
          ) : (
            <ul aria-label="现有自定义规则" className="space-y-1.5">
              {rules.map((rule) => {
                const ruleText = serializeRule(rule, nameByValue);
                return (
                  <li
                    key={rule.id}
                    className="flex items-start gap-2 rounded-lg border border-ink/10 bg-ink/5 px-2.5 py-1.5"
                  >
                    <span className="min-w-0 flex-1 break-all font-mono text-2xs leading-relaxed text-fg-70">
                      {ruleText}
                    </span>
                    <IconButton
                      label={`删除规则 ${ruleText}`}
                      variant="ghost"
                      onClick={() => onDelete(rule.id)}
                      className="size-7 shrink-0"
                    >
                      <Icon icon={Trash2} />
                    </IconButton>
                  </li>
                );
              })}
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
