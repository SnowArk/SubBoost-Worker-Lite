import * as React from "react";
import { Filter, LoaderCircle } from "lucide-react";
import {
  DEFAULT_NODE_NAME_FILTER_CONFIG,
  resolveNodeNameFilter,
  validateNodeNameFilterConfig,
  type NodeNameFilterConfig,
} from "@subboost/core/subscription/node-name-filter";
import type { ParsedNode } from "@subboost/core/types/node";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { Icon } from "@subboost/ui/components/ui/icon";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { Textarea } from "@subboost/ui/components/ui/textarea";
import { cn } from "@subboost/ui/lib/utils";
import type { NodeSummary } from "../lib/types";

export const COMMON_INFO_EXCLUDE_REGEXES = [
  "^Traffic\\s*:",
  "^Expired?\\s*:",
  "^(?:剩余流量|剩余订阅流量|距离下次重置剩余|套餐到期|订阅到期|到期时间|过期时间)\\s*[:：]",
  "^(?:余额|会员)\\s*\\|",
  "(?:版本太旧|请更新|更新软件|去官网更新)",
] as const;

export type SourceNodeFilterEditorProps = {
  value: NodeNameFilterConfig;
  onChange: (next: NodeNameFilterConfig) => void;
  nodes?: NodeSummary[];
  loadingNodes?: boolean;
  nodesError?: string;
  title?: string;
  switchLabel?: string;
  switchDescription?: string;
};

function parseRegexLines(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function formatValidationError(value: NodeNameFilterConfig): string | null {
  const result = validateNodeNameFilterConfig(value);
  if (result.ok) return null;
  const first = result.errors[0];
  if (!first) return "节点筛选规则无效";
  const fieldLabel = first.field === "includeRegexes" ? "仅保留正则" : "排除正则";
  return `${fieldLabel}${first.line ? `第 ${first.line} 行` : ""}：${first.message}`;
}

export function normalizeSourceFilterDraft(value?: NodeNameFilterConfig): NodeNameFilterConfig {
  return {
    enabled: value?.enabled === true,
    ...(value?.includeRegexes && value.includeRegexes.length > 0
      ? { includeRegexes: [...value.includeRegexes] }
      : {}),
    excludeRegexes: [...(value?.excludeRegexes ?? DEFAULT_NODE_NAME_FILTER_CONFIG.excludeRegexes)],
  };
}

export function SourceNodeFilterEditor({
  value,
  onChange,
  nodes = [],
  loadingNodes = false,
  nodesError,
  title = "节点筛选",
  switchLabel = "启用源级节点筛选",
  switchDescription = "按节点原始名称的正则保留或排除无用节点（例如流量/到期提示），不影响快照保存。",
}: SourceNodeFilterEditorProps) {
  const [excludeText, setExcludeText] = React.useState(() => value.excludeRegexes.join("\n"));
  const [includeText, setIncludeText] = React.useState(() => (value.includeRegexes ?? []).join("\n"));

  React.useEffect(() => {
    const nextExclude = value.excludeRegexes.join("\n");
    if (parseRegexLines(excludeText).join("\n") !== nextExclude) {
      setExcludeText(nextExclude);
    }
  }, [value.excludeRegexes, excludeText]);

  React.useEffect(() => {
    const nextInclude = (value.includeRegexes ?? []).join("\n");
    if (parseRegexLines(includeText).join("\n") !== nextInclude) {
      setIncludeText(nextInclude);
    }
  }, [value.includeRegexes, includeText]);

  const error = React.useMemo(() => formatValidationError(value), [value]);

  const preview = React.useMemo(() => {
    if (!value.enabled || error || nodes.length === 0) return null;
    try {
      const dummyNodes = nodes.map(
        (item) => ({ name: item.originName || item.name }) as unknown as ParsedNode
      );
      const result = resolveNodeNameFilter(dummyNodes, value);
      const excludedSet = new Set(result.excludedNodes);
      const items = nodes.map((summary, index) => ({
        summary,
        excluded: excludedSet.has(dummyNodes[index]),
      }));
      return {
        rawCount: result.rawCount,
        effectiveCount: result.effectiveCount,
        excludedCount: result.excludedCount,
        items,
      };
    } catch {
      return null;
    }
  }, [value, error, nodes]);

  const emit = (patch: {
    enabled?: boolean;
    excludeLines?: string[];
    includeLines?: string[];
  }) => {
    const excludeRegexes = patch.excludeLines ?? parseRegexLines(excludeText);
    const includeRegexes = patch.includeLines ?? parseRegexLines(includeText);
    onChange({
      enabled: patch.enabled ?? value.enabled,
      ...(includeRegexes.length > 0 ? { includeRegexes } : {}),
      excludeRegexes,
    });
  };

  const handleApplyCommonPreset = () => {
    const merged = Array.from(new Set([...parseRegexLines(excludeText), ...COMMON_INFO_EXCLUDE_REGEXES]));
    setExcludeText(merged.join("\n"));
    emit({ enabled: true, excludeLines: merged });
  };

  const activeRuleCount = value.excludeRegexes.length + (value.includeRegexes?.length ?? 0);

  return (
    <div className="space-y-3 rounded-xl border border-ink/10 bg-ink/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Icon icon={Filter} size="sm" className="text-fg-60" />
          <span className="text-sm font-medium text-fg-80">{title}</span>
          {value.enabled && activeRuleCount > 0 ? (
            <Badge variant="secondary">{activeRuleCount} 条规则</Badge>
          ) : null}
        </div>
      </div>

      <SwitchField
        density="compact"
        label={switchLabel}
        description={switchDescription}
        checked={value.enabled}
        onCheckedChange={(checked) => emit({ enabled: checked })}
      />

      {value.enabled ? (
        <div className="space-y-3 pt-1">
          <FormField
            label="排除正则（每行一条）"
            description="节点原始名称匹配任意一条正则时会被过滤（不区分大小写）。"
            labelAction={
              <Button type="button" variant="ghost" size="sm" onClick={handleApplyCommonPreset}>
                填入常见状态提示规则
              </Button>
            }
          >
            <Textarea
              value={excludeText}
              onChange={(event) => {
                const raw = event.target.value;
                setExcludeText(raw);
                emit({ excludeLines: parseRegexLines(raw) });
              }}
              placeholder={"^(?:Traffic|Expire|Expired|剩余流量|套餐到期)\\s*[:：]\n官网|倍率"}
              className="min-h-[84px] font-mono text-xs"
              aria-label="排除正则"
              spellCheck={false}
            />
          </FormField>

          <FormField
            label="仅保留正则（可选，每行一条）"
            description="留空表示保留全部；填写后只保留原名匹配至少一条正则的节点。"
          >
            <Textarea
              value={includeText}
              onChange={(event) => {
                const raw = event.target.value;
                setIncludeText(raw);
                emit({ includeLines: parseRegexLines(raw) });
              }}
              placeholder="香港|日本|新加坡"
              className="min-h-[72px] font-mono text-xs"
              aria-label="仅保留正则"
              spellCheck={false}
            />
          </FormField>

          {error ? (
            <InlineNote tone="danger" alert>
              {error}
            </InlineNote>
          ) : null}

          {!error ? (
            <div className="space-y-2 rounded-lg border border-ink/10 bg-surface px-3 py-2 text-2xs">
              {loadingNodes ? (
                <span className="flex items-center gap-1.5 text-fg-45">
                  <Icon icon={LoaderCircle} size="xs" className="animate-spin" />
                  正在读取该源节点预览筛选结果…
                </span>
              ) : nodesError ? (
                <span className="text-fg-45">暂时无法加载节点预览：{nodesError}</span>
              ) : preview ? (
                <>
                  <p className="font-medium text-fg-70">
                    {`当前匹配：保留 ${preview.effectiveCount} / ${preview.rawCount} 个节点（过滤 ${preview.excludedCount} 个）`}
                  </p>
                  <ul
                    aria-label="节点筛选预览列表"
                    className="custom-scrollbar max-h-56 space-y-1 overflow-y-auto pr-1"
                  >
                    {preview.items.map(({ summary, excluded }, index) => {
                      const label = summary.originName || summary.name;
                      return (
                        <li
                          key={`${summary.key}-${index}`}
                          className={cn(
                            "flex items-center justify-between gap-2 rounded-md border border-ink/10 px-2.5 py-1.5 text-xs",
                            excluded ? "bg-ink/[0.02]" : "bg-ink/5"
                          )}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span className="w-6 shrink-0 text-right font-mono text-2xs tabular-nums text-fg-35">
                              {index + 1}
                            </span>
                            <span className="shrink-0 font-mono text-2xs uppercase text-fg-45">
                              {summary.type}
                            </span>
                            <span
                              className={cn(
                                "min-w-0 truncate",
                                excluded ? "text-fg-45 line-through" : "text-fg-80"
                              )}
                              title={label}
                            >
                              {label}
                            </span>
                          </div>
                          <Badge variant={excluded ? "warning" : "success"} className="shrink-0">
                            {excluded ? "已过滤" : "保留"}
                          </Badge>
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : (
                <span className="text-fg-45">保存并刷新一次后即可在这里实时预览被过滤的节点。</span>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
