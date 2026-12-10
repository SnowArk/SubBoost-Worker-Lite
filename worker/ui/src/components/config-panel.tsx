import * as React from "react";
import { Braces, CircleCheck, LoaderCircle, RotateCcw, Save, Settings, TriangleAlert, Undo2 } from "lucide-react";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@subboost/ui/components/ui/select";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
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
  SourceNodesResponse,
  SubscriptionDto,
  SubscriptionNodesResponse,
} from "../lib/types";
import { ConfigBaseSection } from "./config-base-section";
import { ConfigChainsSection } from "./config-chains-section";
import { ConfigNodesSection } from "./config-nodes-section";
import { ConfigRulesSection } from "./config-rules-section";

/** 「配置对象」下拉里默认配置那一项的取值；订阅 id 是 22 位随机串，不会与它相同 */
const DEFAULT_CONFIG_TARGET = "default";

/** 保存某条订阅的生成配置：开关必填，配置内容只在开启时提交 */
export type SubscriptionConfigPatch = {
  customConfigEnabled: boolean;
  customConfig?: Record<string, unknown>;
};

export type ConfigPanelProps = {
  state: AppState;
  section: ConfigSection;
  /** 正在编辑哪条订阅的生成配置；空值表示默认配置 */
  subscriptionId?: string;
  onSectionChange: (section: ConfigSection) => void;
  /** 切换编辑对象；空串表示默认配置 */
  onTargetChange?: (subscriptionId: string) => void;
  onSave: (config: Record<string, unknown>) => Promise<void>;
  onReset: () => Promise<void>;
  /** 保存某条订阅的生成配置；不传时订阅维度下无法保存 */
  onSaveSubscription?: (subscriptionId: string, patch: SubscriptionConfigPatch) => Promise<void>;
  /** 用草稿试生成（只读、不抓上游）；带 subscriptionId 时按这条订阅的节点范围试生成 */
  onPreview?: (
    config: Record<string, unknown>,
    options?: { subscriptionId?: string }
  ) => Promise<ConfigPreview>;
  /** 有未保存的修改（含 JSON 语法错误）时通知上层，用于离开页面前确认 */
  onDirtyChange?: (dirty: boolean) => void;
  /** 读取某个源的节点：链式代理里「先选源、再挑节点」要用 */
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
 * 生成配置页。
 *
 * 编辑对象是默认配置，或某条订阅自己的配置（见下方「自定义配置」开关）。两种对象共用同一套编辑器：
 * 「规则」与「高级 JSON」共用同一份草稿，只有一个保存：可视化只改自己负责的字段，其余字段原样保留；
 * JSON 写坏时不能切回可视化，也不能保存。
 *
 * 外层只负责找出编辑对象：对象变化时整个编辑器换一个实例重新挂载，草稿、JSON 文本与校验状态一并重置。
 */
export function ConfigPanel(props: ConfigPanelProps) {
  const { state, subscriptionId = "", onTargetChange } = props;
  const subscription = subscriptionId
    ? state.subscriptions.find((item) => item.id === subscriptionId) ?? null
    : null;
  // 订阅已被删除：回到默认配置，页面不能停在一个不存在的编辑对象上
  React.useEffect(() => {
    if (subscriptionId && !subscription) onTargetChange?.("");
  }, [subscriptionId, subscription, onTargetChange]);
  return <ConfigEditor key={subscription?.id ?? ""} {...props} subscription={subscription} />;
}

function ConfigEditor({
  state,
  section,
  subscription,
  onSectionChange,
  onTargetChange,
  onSave,
  onSaveSubscription,
  onReset,
  onPreview,
  onDirtyChange,
  onLoadNodes,
  onLoadSubscriptionNodes,
}: ConfigPanelProps & { subscription: SubscriptionDto | null }) {
  const { toast } = useToast();
  const defaultConfig = state.config;
  const savedCustomEnabled = subscription?.customConfigEnabled === true;
  // 已保存的生效配置：订阅开了自定义配置就是它自己的，否则是默认配置
  const baseline: ConfigRecord =
    subscription && savedCustomEnabled && subscription.customConfig ? subscription.customConfig : defaultConfig;
  /** 草稿里的「自定义配置」开关；默认配置这一侧没有开关可谈，恒为 true */
  const settledEnabled = subscription ? savedCustomEnabled : true;
  const [draft, setDraft] = React.useState<ConfigRecord>(baseline);
  const [customEnabled, setCustomEnabled] = React.useState(settledEnabled);
  const [jsonText, setJsonText] = React.useState(() => prettyJson(baseline));
  const [jsonError, setJsonError] = React.useState<string | null>(null);
  const [sectionNotice, setSectionNotice] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);
  const [preview, setPreview] = React.useState<PreviewState>({ status: "idle" });

  const baselineRef = React.useRef(baseline);
  const settledEnabledRef = React.useRef(settledEnabled);
  const draftRef = React.useRef(draft);
  const customEnabledRef = React.useRef(customEnabled);
  const jsonErrorRef = React.useRef(jsonError);
  const discardOnNextBaselineRef = React.useRef(false);

  React.useEffect(() => {
    draftRef.current = draft;
    customEnabledRef.current = customEnabled;
    jsonErrorRef.current = jsonError;
  }, [draft, customEnabled, jsonError]);

  // 上层重新拉取状态时配置是一个新对象：没有未保存的修改就跟随它，
  // 有修改就保留草稿，免得「保存源」之类的刷新把正在编辑的内容冲掉
  React.useEffect(() => {
    const previous = baselineRef.current;
    const previousEnabled = settledEnabledRef.current;
    if (previous === baseline && previousEnabled === settledEnabled) return;
    baselineRef.current = baseline;
    settledEnabledRef.current = settledEnabled;
    const discard = discardOnNextBaselineRef.current;
    discardOnNextBaselineRef.current = false;
    if (
      !discard &&
      (jsonErrorRef.current ||
        customEnabledRef.current !== previousEnabled ||
        isConfigChanged(draftRef.current, previous))
    ) {
      return;
    }
    setDraft(baseline);
    setCustomEnabled(settledEnabled);
    setJsonText(prettyJson(baseline));
    setJsonError(null);
  }, [baseline, settledEnabled]);

  // 进入 JSON 子页时按当前草稿重排一遍文本（可视化里的修改要能在这里看到）
  React.useEffect(() => {
    if (section === "json" && !jsonErrorRef.current) setJsonText(prettyJson(draftRef.current));
  }, [section]);

  const activeSection: ConfigSection = jsonError ? "json" : section;
  React.useEffect(() => {
    if (jsonError && section !== "json") onSectionChange("json");
  }, [jsonError, section, onSectionChange]);

  // 草稿里的开关与已保存的不同，只在订阅维度下才算未保存的修改
  const enabledChanged = subscription !== null && customEnabled !== savedCustomEnabled;
  const configChanged = enabledChanged || isConfigChanged(draft, baseline);
  const dirty = jsonError !== null || configChanged;
  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const subscriptionId = subscription?.id;
  React.useEffect(() => {
    // 跟随默认配置时没有可试生成的草稿，上一份校验结果一并清掉
    if (!onPreview || jsonError || !customEnabled) {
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
      onPreview(draft, subscriptionId ? { subscriptionId } : undefined).then(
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
  }, [draft, jsonError, onPreview, customEnabled, subscriptionId]);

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

  /** 切换编辑对象：当前草稿有修改时先确认放弃，确认后由外层换一个编辑器实例 */
  const handleTargetSelect = async (value: string) => {
    const nextId = value === DEFAULT_CONFIG_TARGET ? "" : value;
    if (nextId === (subscription?.id ?? "")) return;
    if (dirty) {
      const confirmed = await confirmDialog({
        title: "放弃未保存的配置修改？",
        description: "切换编辑对象会丢弃当前还没保存的修改。",
        confirmText: "放弃并切换",
        cancelText: "留在本页",
        variant: "warning",
      });
      if (!confirmed) return;
    }
    onTargetChange?.(nextId);
  };

  const handleCustomToggle = async (checked: boolean) => {
    if (checked) {
      // 重新打开时恢复已保存的那份，关掉再打开不该丢掉内容；从没开过的订阅复制一份当前的默认配置
      replaceDraft(savedCustomEnabled && subscription?.customConfig ? subscription.customConfig : { ...defaultConfig });
      setCustomEnabled(true);
      return;
    }
    if (savedCustomEnabled) {
      const confirmed = await confirmDialog({
        title: "关闭自定义配置？",
        description:
          "保存后这条订阅会改用默认配置，已保存的自定义配置会被删除；之后再打开会重新复制一份默认配置。",
        confirmText: "关闭自定义配置",
        variant: "warning",
      });
      if (!confirmed) return;
    }
    setCustomEnabled(false);
    setJsonError(null);
  };

  const handleSave = async () => {
    if (jsonError || saving || (subscription && !onSaveSubscription)) return;
    if (preview.status === "error") {
      const confirmed = await confirmDialog({
        title: "生成校验未通过，仍要保存？",
        description: `${preview.message}\n\n保存后订阅会继续使用上一次成功生成的结果，直到配置修正。`,
        confirmText: "仍然保存",
        variant: "warning",
      });
      if (!confirmed) return;
    }
    setSaving(true);
    try {
      if (subscription) {
        await onSaveSubscription?.(subscription.id, {
          customConfigEnabled: customEnabled,
          ...(customEnabled ? { customConfig: draft } : {}),
        });
        if (customEnabled) {
          toast({ variant: "success", title: "已保存自定义配置", description: "只有这条订阅按新配置生成，下次被拉取时生效。" });
        } else {
          toast({ variant: "success", title: "已改用默认配置", description: "这条订阅下次被拉取时按默认配置生成。" });
        }
      } else {
        await onSave(draft);
        toast({ variant: "success", title: "已保存配置", description: "订阅下次被拉取时按新配置重新生成。" });
      }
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
    setCustomEnabled(settledEnabled);
  };

  const handleReset = async () => {
    const confirmed = await confirmDialog({
      title: "恢复默认配置？",
      description: `${dirty ? "当前未保存的修改会被丢弃，" : ""}已保存的配置会被删除并恢复为默认值：自定义规则、规则集、分流组开关与顺序调整都会清空。此操作不可撤销。`,
      confirmText: "恢复默认",
      variant: "destructive",
    });
    if (!confirmed) return;
    setResetting(true);
    discardOnNextBaselineRef.current = true;
    try {
      await onReset();
      toast({ variant: "success", title: "已恢复默认配置" });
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

  /** 订阅维度下「重新加载默认配置」：把草稿换成默认配置的副本，仍然要点保存才生效 */
  const handleReloadDefault = async () => {
    const confirmed = await confirmDialog({
      title: "用默认配置覆盖当前配置？",
      description: "草稿会变成默认配置的副本，需要点保存才生效。保存后这条订阅仍然使用自定义配置，不会跟随默认配置的后续修改。",
      confirmText: "覆盖为默认配置",
      variant: "warning",
    });
    if (!confirmed) return;
    replaceDraft({ ...defaultConfig });
  };

  const currentTargetValue = subscription?.id ?? DEFAULT_CONFIG_TARGET;
  const canSave = subscription ? Boolean(onSaveSubscription) : true;
  const statusText = [
    subscription
      ? customEnabled !== savedCustomEnabled
        ? customEnabled
          ? "保存后启用自定义配置"
          : "保存后改用默认配置"
        : customEnabled
          ? "当前使用自定义配置"
          : "当前使用默认配置"
      : state.configIsDefault
        ? "尚未修改，等于内置默认值"
        : "已保存过修改",
    configChanged ? "有未保存的修改" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const saveBarText =
    jsonError !== null
      ? "JSON 有语法错误，修正后才能保存"
      : subscription && !customEnabled && savedCustomEnabled
        ? "保存后这条订阅改用默认配置"
        : subscription && customEnabled && !savedCustomEnabled
          ? "保存后这条订阅启用自定义配置"
          : "有未保存的修改";

  // 预览里的逐条链状态：还没跑完第一次校验、或校验直接失败时没有这层数据
  const previewChains =
    preview.status === "idle" || preview.status === "error" ? undefined : preview.data?.chains;

  const chainCount = React.useMemo(() => readChains(draft).length, [draft]);
  const sectionOptions = SECTION_OPTIONS.map((option) =>
    option.id === "chains" && chainCount > 0 ? { ...option, badge: chainCount } : option
  );
  /** 节点排序画布：订阅维度下只铺这一条订阅的节点，数组保持稳定引用，避免每次渲染都重跑选择同步 */
  const nodeSubscriptions = React.useMemo(
    () => (subscription ? [subscription] : state.subscriptions),
    [subscription, state.subscriptions]
  );

  return (
    <div className="space-y-4 sm:space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="space-y-1">
            <CardTitle>{subscription ? `「${subscription.name}」的生成配置` : "默认配置"}</CardTitle>
            <p className="text-xs text-fg-45">{statusText}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {subscription ? (
              customEnabled ? (
                <Button
                  variant="ghost"
                  onClick={() => void handleReloadDefault()}
                  disabled={saving || resetting || (!jsonError && !isConfigChanged(draft, defaultConfig))}
                  className="flex-1 sm:flex-none"
                >
                  <Icon icon={RotateCcw} />
                  重新加载默认配置
                </Button>
              ) : null
            ) : (
              <Button
                variant="ghost"
                onClick={() => void handleReset()}
                disabled={saving || resetting || (state.configIsDefault && !dirty)}
                className="flex-1 sm:flex-none"
              >
                <Icon icon={RotateCcw} />
                恢复默认
              </Button>
            )}
            <LoadingButton
              onClick={() => void handleSave()}
              loading={saving}
              loadingLabel="保存中…"
              disabled={!dirty || jsonError !== null || resetting || !canSave}
              className="flex-1 sm:flex-none"
            >
              <Icon icon={Save} />
              保存
            </LoadingButton>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-6">
            <div className="w-full max-w-sm space-y-1.5">
              <p className="text-sm font-medium text-fg-80">配置对象</p>
              <Select
                value={currentTargetValue}
                onValueChange={(value) => void handleTargetSelect(value)}
                disabled={!onTargetChange || saving || resetting || state.subscriptions.length === 0}
              >
                <SelectTrigger className="w-full" aria-label="配置对象">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT_CONFIG_TARGET}>默认配置</SelectItem>
                  {state.subscriptions.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 flex-1">
              {subscription ? (
                <SwitchField
                  checked={customEnabled}
                  onCheckedChange={(checked) => void handleCustomToggle(checked)}
                  disabled={saving || resetting}
                  label="自定义配置"
                  description={
                    customEnabled
                      ? "这条订阅按它自己的配置生成，修改只影响它，也不再跟随默认配置的变化。"
                      : "打开后可以为这条订阅单独设置规则、节点排序、链式代理与基础配置；打开时会复制一份当前的默认配置。"
                  }
                />
              ) : (
                <p className="text-xs leading-relaxed text-fg-45">
                  {state.subscriptions.length === 0
                    ? "还没有订阅。创建后默认都按这份配置生成，也可以在订阅卡片上单独打开自定义配置。"
                    : "没有打开自定义配置的订阅都按这份配置生成。"}
                </p>
              )}
            </div>
          </div>

          {!customEnabled ? (
            <EmptyState icon={<Icon icon={Settings} size="xl" />}>
              这条订阅正在使用默认配置，修改默认配置会一并影响它。打开「自定义配置」后可以为它单独设置。
            </EmptyState>
          ) : (
            <>
              {/* 分区切换与生成校验放同一行：切换的同时就能看到这份草稿能不能生成 */}
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between lg:gap-6">
                <SegmentedControl
                  label="生成配置分区"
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
                    sources={state.sources}
                    onLoadNodes={onLoadNodes}
                    onChange={applyVisual}
                  />
                ) : null}
                {activeSection === "nodes" ? (
                  <ConfigNodesSection
                    config={draft}
                    subscriptions={nodeSubscriptions}
                    fixedSubscriptionId={subscription?.id}
                    onLoadSubscriptionNodes={onLoadSubscriptionNodes}
                    onChange={applyVisual}
                  />
                ) : null}
                {activeSection === "chains" ? (
                  <ConfigChainsSection
                    config={draft}
                    sources={state.sources}
                    previewChains={previewChains}
                    subscriptionChainIds={subscription?.chainIds}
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
                        aria-label="生成配置 JSON"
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
            </>
          )}
        </CardContent>
      </Card>

      {/* 保存条是 fixed 的：留出等高空白，最后一张卡不会被它挡住 */}
      {dirty ? <div aria-hidden="true" className="h-16" /> : null}

      {/*
        未保存时才挂载的保存条：规则列表很长，滚到中间改完不必再回到顶部保存。
        常驻覆盖层的约定同吸顶工具条——不用 translate / transition，只跑只驱动 opacity 的入场关键帧，
        表面用不透明 bg-header；移动端坐在底部 tab 栏之上。
      */}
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
                disabled={jsonError !== null || resetting || !canSave}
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
        <span>生成校验未通过：{preview.message}</span>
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
        {loading ? (data ? "正在重新校验…" : "正在按草稿试生成…") : "生成校验通过"}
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
