import * as React from "react";
import {
  ArrowLeft,
  Braces,
  CircleCheck,
  LoaderCircle,
  RotateCcw,
  Save,
  Settings,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import { Textarea } from "@subboost/ui/components/ui/textarea";
import { useToast } from "@subboost/ui/components/ui/toaster";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import { readChains } from "../lib/chain-editor";
import { isConfigChanged, reconcileWithBaseline, type ConfigRecord } from "../lib/rule-editor";
import type { ConfigSection } from "../lib/routes";
import type {
  AppState,
  ConfigPreview,
  SourceDto,
  SourceNodesResponse,
  SubscriptionDto,
  SubscriptionNodesResponse,
} from "../lib/types";
import { ConfigBaseSection } from "./config-base-section";
import { ConfigChainsSection } from "./config-chains-section";
import { ConfigNodesSection } from "./config-nodes-section";
import { ConfigRulesSection } from "./config-rules-section";

const CONFIG_TARGET_STORAGE_KEY = "subboost-config-subscription-id";
const BUILTIN_DEFAULT_CONFIG: ConfigRecord = buildDefaultUserConfig("standard") as unknown as ConfigRecord;

function readRememberedSubscriptionId(): string {
  try {
    return typeof window !== "undefined" ? window.localStorage.getItem(CONFIG_TARGET_STORAGE_KEY) ?? "" : "";
  } catch {
    return "";
  }
}

function saveRememberedSubscriptionId(id: string): void {
  try {
    if (typeof window === "undefined") return;
    if (id) window.localStorage.setItem(CONFIG_TARGET_STORAGE_KEY, id);
    else window.localStorage.removeItem(CONFIG_TARGET_STORAGE_KEY);
  } catch {
    // 隐私模式或存储受限时忽略记忆写入
  }
}

export type ConfigPanelProps = {
  state: AppState;
  section: ConfigSection;
  /** 正在编辑哪条订阅的输出配置；缺省时自动定位到上次编辑或第一条订阅 */
  subscriptionId?: string;
  onSectionChange: (section: ConfigSection) => void;
  /** 切换正在编辑的订阅 */
  onTargetChange?: (subscriptionId: string) => void;
  /** 返回订阅列表页 */
  onNavigateSubscriptions?: () => void;
  /** 保存某条订阅独立的输出配置 */
  onSaveSubscription: (subscriptionId: string, config: Record<string, unknown>) => Promise<void>;
  /** 将某条订阅的输出配置恢复为内置默认值 */
  onResetSubscription: (subscriptionId: string) => Promise<void>;
  /** 用草稿按该订阅的节点范围试生成（只读、不抓上游） */
  onPreview?: (config: Record<string, unknown>, subscriptionId: string) => Promise<ConfigPreview>;
  /** 有未保存的修改（含 JSON 语法错误）时通知上层，用于离开页面前确认 */
  onDirtyChange?: (dirty: boolean) => void;
  /** 读取某个源的节点：链式代理与规则预览用 */
  onLoadNodes?: (sourceId: string) => Promise<SourceNodesResponse>;
  /** 读取某条订阅合并后的节点：节点排序画布用；`order: "source"` 用于重置为源顺序 */
  onLoadSubscriptionNodes?: (
    subscriptionId: string,
    options?: { order?: "saved" | "source" }
  ) => Promise<SubscriptionNodesResponse>;
};

const SECTION_OPTIONS: Array<{ id: ConfigSection; label: string }> = [
  { id: "rules", label: "规则" },
  { id: "nodes", label: "节点排序" },
  { id: "chains", label: "链式代理" },
  { id: "base", label: "基础和 DNS" },
  { id: "json", label: "高级 JSON" },
];
/** tabpanel 的可访问名与分段控件用同一套文案 */
const SECTION_LABELS: Record<ConfigSection, string> = {
  rules: "规则",
  nodes: "节点排序",
  chains: "链式代理",
  base: "基础和 DNS",
  json: "高级 JSON",
};
const PREVIEW_DEBOUNCE_MS = 600;

type PreviewState =
  | { status: "idle" }
  | { status: "loading"; data?: ConfigPreview }
  | { status: "ready"; data: ConfigPreview }
  | { status: "error"; message: string };

function prettyJson(config: ConfigRecord): string {
  return JSON.stringify(config, null, 2);
}

function parseJsonDraft(text: string): { ok: true; config: ConfigRecord } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `JSON 语法错误：${err instanceof Error ? err.message : "无法解析"}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "配置必须是一个 JSON 对象" };
  }
  return { ok: true, config: parsed as ConfigRecord };
}

/**
 * 订阅输出配置编辑器：每条订阅各自维护一份独立的规则、节点排序、链式代理与基础配置。
 * 切换订阅时通过 key 重新挂载编辑器实例，草稿、JSON 文本与校验状态一并重置。
 */
export function ConfigPanel(props: ConfigPanelProps) {
  const { state, subscriptionId = "", onTargetChange, onNavigateSubscriptions } = props;
  const subscription = React.useMemo(() => {
    if (state.subscriptions.length === 0) return null;
    if (subscriptionId) {
      const exact = state.subscriptions.find((item) => item.id === subscriptionId);
      if (exact) return exact;
    }
    const remembered = readRememberedSubscriptionId();
    if (remembered) {
      const found = state.subscriptions.find((item) => item.id === remembered);
      if (found) return found;
    }
    return state.subscriptions[0];
  }, [state.subscriptions, subscriptionId]);

  React.useEffect(() => {
    if (subscription) saveRememberedSubscriptionId(subscription.id);
    // 路由指向已删除的订阅时自动纠正到现存订阅
    if (subscriptionId && subscription && subscription.id !== subscriptionId) {
      onTargetChange?.(subscription.id);
    } else if (subscriptionId && !subscription) {
      onTargetChange?.("");
    }
  }, [subscriptionId, subscription, onTargetChange]);

  if (!subscription) {
    return (
      <Card>
        <CardHeader className="space-y-1">
          <CardTitle>输出配置</CardTitle>
          <p className="text-xs text-fg-45">每条订阅维护各自独立的规则、节点排序、链式代理与基础配置。</p>
        </CardHeader>
        <CardContent>
          <EmptyState icon={<Icon icon={Settings} size="xl" />}>
            <div className="space-y-3">
              <p>还没有订阅。请先创建一条订阅，再编辑它的输出配置。</p>
              {onNavigateSubscriptions ? (
                <Button variant="secondary" size="sm" onClick={onNavigateSubscriptions}>
                  前往订阅配置
                </Button>
              ) : null}
            </div>
          </EmptyState>
        </CardContent>
      </Card>
    );
  }

  return <ConfigEditor key={subscription.id} {...props} subscription={subscription} />;
}

function ConfigEditor({
  state,
  section,
  subscription,
  onSectionChange,
  onNavigateSubscriptions,
  onSaveSubscription,
  onResetSubscription,
  onPreview,
  onDirtyChange,
  onLoadNodes,
  onLoadSubscriptionNodes,
}: ConfigPanelProps & { subscription: SubscriptionDto }) {
  const { toast } = useToast();
  const baseline: ConfigRecord = subscription.config;
  const [draft, setDraft] = React.useState<ConfigRecord>(baseline);
  const [jsonText, setJsonText] = React.useState(() => prettyJson(baseline));
  const [jsonError, setJsonError] = React.useState<string | null>(null);
  const [sectionNotice, setSectionNotice] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);
  const [preview, setPreview] = React.useState<PreviewState>({ status: "idle" });

  const baselineRef = React.useRef(baseline);
  const draftRef = React.useRef(draft);
  const jsonErrorRef = React.useRef(jsonError);
  const discardOnNextBaselineRef = React.useRef(false);

  React.useEffect(() => {
    draftRef.current = draft;
    jsonErrorRef.current = jsonError;
  }, [draft, jsonError]);

  // 上层重新拉取状态时配置是一个新对象：没有未保存的修改就跟随它，
  // 有修改就保留草稿，免得「保存源」之类的刷新把正在编辑的内容冲掉
  React.useEffect(() => {
    const previous = baselineRef.current;
    if (previous === baseline) return;
    baselineRef.current = baseline;
    const discard = discardOnNextBaselineRef.current;
    discardOnNextBaselineRef.current = false;
    if (!discard && (jsonErrorRef.current || isConfigChanged(draftRef.current, previous))) {
      return;
    }
    setDraft(baseline);
    setJsonText(prettyJson(baseline));
    setJsonError(null);
  }, [baseline]);

  // 进入 JSON 子页时按当前草稿重排一遍文本（可视化里的修改要能在这里看到）
  React.useEffect(() => {
    if (section === "json" && !jsonErrorRef.current) setJsonText(prettyJson(draftRef.current));
  }, [section]);

  const activeSection: ConfigSection = jsonError ? "json" : section;
  React.useEffect(() => {
    if (jsonError && section !== "json") onSectionChange("json");
  }, [jsonError, section, onSectionChange]);

  const configChanged = isConfigChanged(draft, baseline);
  const dirty = jsonError !== null || configChanged;
  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const subscriptionId = subscription.id;
  React.useEffect(() => {
    if (!onPreview || jsonError) {
      setPreview({ status: "idle" });
      return;
    }
    let cancelled = false;
    // 校验期间保留上一次的数字，避免每次改动摘要都闪一下
    setPreview((current) =>
      current.status === "ready" || (current.status === "loading" && current.data)
        ? { status: "loading", data: current.data }
        : { status: "loading" }
    );
    const timer = setTimeout(() => {
      onPreview(draft, subscriptionId).then(
        (data) => {
          if (!cancelled) setPreview({ status: "ready", data });
        },
        (err: unknown) => {
          if (!cancelled) {
            setPreview({ status: "error", message: err instanceof Error ? err.message : "校验失败" });
          }
        }
      );
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft, jsonError, onPreview, subscriptionId]);

  const applyVisual = React.useCallback((next: ConfigRecord) => {
    setDraft(reconcileWithBaseline(next, baselineRef.current));
  }, []);

  const replaceDraft = (next: ConfigRecord) => {
    setDraft(next);
    setJsonText(prettyJson(next));
    setJsonError(null);
    setSectionNotice("");
  };

  const handleJsonChange = (text: string) => {
    setJsonText(text);
    const result = parseJsonDraft(text);
    if (result.ok) {
      setDraft(result.config);
      setJsonError(null);
      setSectionNotice("");
    } else {
      setJsonError(result.error);
    }
  };

  const selectSection = (id: string) => {
    const next = id as ConfigSection;
    if (next === activeSection) return;
    if (next !== "json" && jsonError) {
      setSectionNotice("JSON 有语法错误，修正后才能切回可视化编辑。");
      return;
    }
    setSectionNotice("");
    onSectionChange(next);
  };

  const handleSave = async () => {
    if (jsonError || saving) return;
    if (preview.status === "error") {
      const confirmed = await confirmDialog({
        title: "输出校验未通过，仍要保存？",
        description: `${preview.message}\n\n保存后订阅会继续使用上一次成功生成的结果，直到配置修正。`,
        confirmText: "仍然保存",
        variant: "warning",
      });
      if (!confirmed) return;
    }
    setSaving(true);
    try {
      await onSaveSubscription(subscription.id, draft);
      toast({
        variant: "success",
        title: "已保存配置",
        description: `「${subscription.name}」下次被拉取时按新配置重新生成。`,
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "保存失败",
        description: err instanceof Error ? err.message : "保存失败",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = async () => {
    const confirmed = await confirmDialog({
      title: "放弃未保存的修改？",
      description: "草稿会恢复成上一次保存的配置。",
      confirmText: "放弃修改",
      variant: "warning",
    });
    if (!confirmed) return;
    replaceDraft(baseline);
  };

  const handleReset = async () => {
    const confirmed = await confirmDialog({
      title: "恢复内置默认配置？",
      description: `${dirty ? "当前未保存的修改会被丢弃，" : ""}「${subscription.name}」的自定义规则、规则集、节点排序、链式代理与基础配置都会重置为源无关的内置默认值。此操作不可撤销。`,
      confirmText: "恢复默认",
      variant: "destructive",
    });
    if (!confirmed) return;
    setResetting(true);
    discardOnNextBaselineRef.current = true;
    try {
      await onResetSubscription(subscription.id);
      toast({ variant: "success", title: "已恢复内置默认配置" });
    } catch (err) {
      discardOnNextBaselineRef.current = false;
      toast({
        variant: "destructive",
        title: "恢复默认失败",
        description: err instanceof Error ? err.message : "恢复默认失败",
      });
    } finally {
      setResetting(false);
    }
  };

  const isBuiltinDefault = React.useMemo(
    () => !isConfigChanged(baseline, BUILTIN_DEFAULT_CONFIG),
    [baseline]
  );

  /** 当前订阅实际绑定的启用源：用于规则页分流组成员预览 */
  const subscriptionSources = React.useMemo<SourceDto[]>(() => {
    const enabled = state.sources.filter((source) => source.enabled);
    if (subscription.sourceMode === "all") return enabled;
    const byId = new Map(enabled.map((source) => [source.id, source]));
    return subscription.sourceIds
      .map((id) => byId.get(id))
      .filter((source): source is SourceDto => Boolean(source));
  }, [state.sources, subscription.sourceMode, subscription.sourceIds]);

  const statusText = [
    isBuiltinDefault ? "当前等于内置默认配置" : "已保存独立配置",
    configChanged ? "有未保存的修改" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const saveBarText =
    jsonError !== null ? "JSON 有语法错误，修正后才能保存" : "有未保存的修改";

  // 预览里的逐条链状态：还没跑完第一次校验、或校验直接失败时没有这层数据
  const previewChains =
    preview.status === "idle" || preview.status === "error" ? undefined : preview.data?.chains;

  const chainCount = React.useMemo(() => readChains(draft).length, [draft]);
  const sectionOptions = SECTION_OPTIONS.map((option) =>
    option.id === "chains" && chainCount > 0 ? { ...option, badge: chainCount } : option
  );

  return (
    <div className="space-y-4 sm:space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="space-y-1">
            {onNavigateSubscriptions ? (
              <div className="pb-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onNavigateSubscriptions}
                  className="-ml-2.5 text-fg-60 hover:text-fg"
                >
                  <Icon icon={ArrowLeft} />
                  返回订阅列表
                </Button>
              </div>
            ) : null}
            <CardTitle>{`「${subscription.name}」的输出配置`}</CardTitle>
            <p className="text-xs text-fg-45">{statusText}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="ghost"
              onClick={() => void handleReset()}
              disabled={saving || resetting || (isBuiltinDefault && !dirty)}
              className="flex-1 sm:flex-none"
            >
              <Icon icon={RotateCcw} />
              恢复内置默认
            </Button>
            <LoadingButton
              onClick={() => void handleSave()}
              loading={saving}
              loadingLabel="保存中…"
              disabled={!dirty || jsonError !== null || resetting}
              className="flex-1 sm:flex-none"
            >
              <Icon icon={Save} />
              保存
            </LoadingButton>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* 分区切换与输出校验放同一行：切换的同时就能看到这份草稿能不能生成 */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between lg:gap-6">
            <SegmentedControl
              label="输出配置分区"
              layoutGroupId="config-sections"
              options={sectionOptions}
              activeId={activeSection}
              onSelect={selectSection}
              className="self-start"
            />
            {sectionNotice ? (
              <p className="text-xs text-danger-note-fg" role="alert">
                {sectionNotice}
              </p>
            ) : null}
            {onPreview && !sectionNotice ? <PreviewStatusLine preview={preview} /> : null}
          </div>

          {/* 子页切换与顶层切页同一套入场：只淡入，按分区重新挂载 */}
          <div
            key={activeSection}
            role="tabpanel"
            aria-label={SECTION_LABELS[activeSection]}
            className="animate-page-in space-y-4 sm:space-y-6"
          >
            {activeSection === "rules" ? (
              <ConfigRulesSection
                config={draft}
                sources={subscriptionSources}
                onLoadNodes={onLoadNodes}
                onChange={applyVisual}
              />
            ) : null}
            {activeSection === "nodes" ? (
              <ConfigNodesSection
                config={draft}
                subscription={subscription}
                onLoadSubscriptionNodes={onLoadSubscriptionNodes}
                onChange={applyVisual}
              />
            ) : null}
            {activeSection === "chains" ? (
              <ConfigChainsSection
                config={draft}
                sources={state.sources}
                previewChains={previewChains}
                onLoadNodes={onLoadNodes}
                onChange={applyVisual}
              />
            ) : null}
            {activeSection === "base" ? (
              <ConfigBaseSection
                config={draft}
                previewError={preview.status === "error" ? preview.message : null}
                onChange={applyVisual}
              />
            ) : null}
            {activeSection === "json" ? (
              <Card>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                  <div className="space-y-1">
                    <CardTitle>高级 JSON</CardTitle>
                    <p className="text-xs leading-relaxed text-fg-45">
                      与「规则」「节点排序」「链式代理」「基础和 DNS」共用同一份草稿：日常配置无需修改这里，仅用于查看原始 JSON 或调整暂未提供界面的字段。JSON 写坏时不能切回可视化，也不能保存。
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setJsonText(prettyJson(draft))}
                    disabled={jsonError !== null}
                    className="shrink-0 self-end sm:self-auto"
                  >
                    <Icon icon={Braces} />
                    格式化
                  </Button>
                </CardHeader>
                <CardContent className="space-y-3">
                  {/* 窄屏降低最小高度：320px 以上的编辑器在手机上会占满两屏 */}
                  <Textarea
                    value={jsonText}
                    onChange={(event) => handleJsonChange(event.target.value)}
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
            ) : null}
          </div>
        </CardContent>
      </Card>

      {/* 保存条是 fixed 的：留出等高空白，最后一张卡不会被它挡住 */}
      {dirty ? <div aria-hidden="true" className="h-16" /> : null}

      {dirty ? (
        <div
          data-config-save-bar="true"
          className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 animate-fade-in px-3 pb-2 sm:bottom-0 sm:px-6 sm:pb-4"
        >
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 rounded-2xl border border-card-border bg-header px-4 py-2.5 shadow-(--popover-shadow)">
            <p className="text-sm text-fg-70" aria-live="polite">
              {saveBarText}
            </p>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => void handleDiscard()} disabled={saving}>
                <Icon icon={Undo2} />
                放弃
              </Button>
              <LoadingButton
                size="sm"
                onClick={() => void handleSave()}
                loading={saving}
                loadingLabel="保存中…"
                disabled={jsonError !== null || resetting}
              >
                <Icon icon={Save} />
                保存
              </LoadingButton>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PreviewStatusLine({ preview }: { preview: PreviewState }) {
  if (preview.status === "idle") return null;
  if (preview.status === "error") {
    return (
      <p className="flex items-start gap-1.5 text-xs text-danger-note-fg" role="alert">
        <Icon icon={TriangleAlert} size="sm" className="mt-px shrink-0" />
        <span>输出校验未通过：{preview.message}</span>
      </p>
    );
  }

  const loading = preview.status === "loading";
  const data = preview.data;
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-fg-45 lg:justify-end" role="status">
      <Icon
        icon={loading ? LoaderCircle : CircleCheck}
        size="sm"
        className={loading ? "animate-spin" : "animate-icon-pop text-success-note-fg"}
      />
      <span className="font-medium text-fg-70">
        {loading ? (data ? "正在重新校验…" : "正在按草稿校验…") : "输出校验通过"}
      </span>
      {data ? (
        <>
          <span className="tabular-nums">
            {`· ${data.rules.length} 条规则 · ${data.proxyGroupCount} 个代理组 · ${data.ruleProviderCount} 个规则集`}
          </span>
          <span
            className="tabular-nums"
            title="试生成只读现有快照，不抓取上游，也不写缓存"
          >
            {`· 基于 ${data.snapshotCount}/${data.sourceCount} 个源的快照（${data.nodeCount} 个节点）`}
          </span>
        </>
      ) : null}
    </p>
  );
}
