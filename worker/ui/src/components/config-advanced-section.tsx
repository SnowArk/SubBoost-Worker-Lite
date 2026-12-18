import * as React from "react";
import { Braces } from "lucide-react";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Textarea } from "@subboost/ui/components/ui/textarea";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import type { AdvancedSubTab } from "../lib/routes";
import type { ConfigRecord } from "../lib/rule-editor";
import { ConfigBaseSection } from "./config-base-section";

export type ConfigAdvancedSectionProps = {
  subTab: AdvancedSubTab;
  onSubTabChange: (tab: AdvancedSubTab) => void;
  config: ConfigRecord;
  jsonText: string;
  jsonError: string | null;
  previewError?: string | null;
  onChange: (next: ConfigRecord) => void;
  onJsonChange: (text: string) => void;
  onFormatJson: () => void;
};

/** 订阅工作台 → 高级配置（整合基础运行参数/DNS YAML 与原始 JSON） */
export function ConfigAdvancedSection({
  subTab,
  onSubTabChange,
  config,
  jsonText,
  jsonError,
  previewError = null,
  onChange,
  onJsonChange,
  onFormatJson,
}: ConfigAdvancedSectionProps) {
  const effectiveTab: AdvancedSubTab = jsonError ? "json" : subTab;

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <SegmentedControl
          label="高级配置视图"
          layoutGroupId="config-advanced-subtab"
          options={[
            { id: "base", label: "基础和 DNS（YAML）" },
            { id: "json", label: "原始 JSON" },
          ]}
          activeId={effectiveTab}
          onSelect={(id) => {
            if (jsonError && id !== "json") return;
            onSubTabChange(id === "json" ? "json" : "base");
          }}
          className="self-start"
          optionClassName="px-3 py-1.5 text-xs"
        />
        {jsonError ? (
          <p className="text-xs text-danger-note-fg" role="alert">
            JSON 有语法错误，修正后才能切回基础和 DNS 视图。
          </p>
        ) : null}
      </div>

      {effectiveTab === "base" ? (
        <ConfigBaseSection config={config} previewError={previewError} onChange={onChange} />
      ) : (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="space-y-1">
              <CardTitle>高级 JSON</CardTitle>
              <p className="text-xs leading-relaxed text-fg-45">
                与可视化各分区共用同一份草稿：日常配置无需修改这里，仅用于查看原始 JSON 或调整暂未提供界面的字段。JSON 写坏时不能切回可视化，也不能保存。
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={onFormatJson}
              disabled={jsonError !== null}
              className="shrink-0 self-end sm:self-auto"
            >
              <Icon icon={Braces} />
              格式化
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            <Textarea
              value={jsonText}
              onChange={(event) => onJsonChange(event.target.value)}
              className="min-h-[240px] resize-y font-mono text-xs sm:min-h-[420px]"
              spellCheck={false}
              aria-label="输出配置 JSON"
              aria-invalid={jsonError !== null}
              aria-describedby={jsonError ? "config-json-error" : undefined}
            />
            {jsonError ? (
              <p id="config-json-error" className="text-sm text-danger-note-fg" role="alert">
                {jsonError}
              </p>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
