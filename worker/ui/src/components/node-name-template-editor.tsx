import * as React from "react";
import { X } from "lucide-react";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { Icon } from "@subboost/ui/components/ui/icon";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { Input } from "@subboost/ui/components/ui/input";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import {
  NODE_NAME_TEMPLATE_MAX_LENGTH,
  NODE_NAME_TEMPLATE_MONITOR_VARIABLES,
  NODE_NAME_TEMPLATE_VARIABLES,
  applyNodeNameTemplate,
  validateNodeNameTemplate,
  type NodeNameTemplateVariable,
} from "@subboost/core/node-name-template";
import {
  MONITOR_LEFT_KEY,
  MONITOR_PERCENT_KEY,
  MONITOR_SERVER_ID_KEY,
  MONITOR_SERVER_NAME_KEY,
  MONITOR_TOTAL_KEY,
  MONITOR_TRAFFIC_TAIL_KEY,
  MONITOR_USED_KEY,
} from "@subboost/core/subscription/monitor-traffic-nodes";
import { cn } from "@subboost/ui/lib/utils";
import type { NodeSummary } from "../lib/types";

/** 变量按钮上显示的名字；插入的文本始终是 `{key}` */
const VARIABLE_LABEL: Record<NodeNameTemplateVariable, string> = {
  name: "节点名",
  protocol: "代理协议",
  ip: "IP",
  domain: "域名",
  server: "服务器",
  port: "端口",
  sourceName: "源名称",
  flag: "地区国旗",
  region: "地区名称",
  regionCode: "地区码",
  index: "序号",
  monitorName: "服务器名",
  monitorUsed: "已用流量",
  monitorTotal: "流量总量",
  monitorLeft: "剩余流量",
  monitorPercent: "使用率",
};

/** 监控源专属变量：普通源的编辑器里隐藏这些按钮 */
const MONITOR_ONLY_VARIABLES = new Set<NodeNameTemplateVariable>(
  NODE_NAME_TEMPLATE_MONITOR_VARIABLES
);

/** 预览里最多对比多少行，够看出效果又不至于把弹窗撑长 */
const PREVIEW_LIMIT = 5;

export type NodeNameTemplateEditorProps = {
  template: string;
  onChange: (next: string) => void;
  /** 该源的名称，供 `{sourceName}` 预览 */
  sourceName?: string;
  /** 当前源的节点，用于内联预览 */
  nodes?: NodeSummary[];
  /** 监控源：额外提供 `{monitorName}` 等流量变量，并且名字必须保留流量尾巴 */
  monitorVariables?: boolean;
  className?: string;
};

/**
 * 把节点摘要还原成模板求值需要的形状。
 *
 * 预览必须与生成链路算得一样，所以不另写一套：这里只是把 `originName` 摆回 `name`
 * （生成时快照里存的就是上游原名，逐节点改名表在这一步之后才套用），
 * 再把摘要里的流量明细还原成节点上的 `_monitor*` 内部键。
 *
 * 服务器 id 也要还原：升级前的快照没有 `_monitor*` 明细，`isMonitorNode` 只能靠 id 认出
 * 「这是监控节点」，否则预览会把它当普通节点，名字里的流量尾巴就不保了。
 */
function toPreviewNode(node: NodeSummary) {
  return {
    name: node.originName || node.name,
    type: node.type,
    server: node.server,
    port: node.port,
    ...(node.monitorServerId ? { [MONITOR_SERVER_ID_KEY]: node.monitorServerId } : {}),
    ...(node.monitor
      ? {
          [MONITOR_SERVER_NAME_KEY]: node.monitor.name,
          [MONITOR_USED_KEY]: node.monitor.used,
          [MONITOR_TRAFFIC_TAIL_KEY]: node.monitor.tail,
          ...(node.monitor.total ? { [MONITOR_TOTAL_KEY]: node.monitor.total } : {}),
          ...(node.monitor.left ? { [MONITOR_LEFT_KEY]: node.monitor.left } : {}),
          ...(node.monitor.percent ? { [MONITOR_PERCENT_KEY]: node.monitor.percent } : {}),
        }
      : {}),
  };
}
/**
 * 命名模板编辑器：一条模板 + 变量插入按钮 + 内联预览。
 *
 * 预览复用 core 的渲染函数（与 Worker 生成订阅同一份实现），所以「看到的」就是
 * 「保存后生成出来的」，不存在前端算一遍、后端再算一遍的漂移。
 */
export function NodeNameTemplateEditor({
  template,
  onChange,
  sourceName,
  nodes = [],
  monitorVariables = false,
  className,
}: NodeNameTemplateEditorProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const validation = React.useMemo(() => validateNodeNameTemplate(template), [template]);
  // 普通源隐藏监控专属按钮：这些变量在普通节点上恒为空，摆出来只会让人以为能用
  const variables = React.useMemo(
    () =>
      monitorVariables
        ? NODE_NAME_TEMPLATE_VARIABLES
        : NODE_NAME_TEMPLATE_VARIABLES.filter(
            (variable) => !MONITOR_ONLY_VARIABLES.has(variable)
          ),
    [monitorVariables]
  );

  /*
   * `{flag}` 在 Worker 侧是按内置 IP 库判断的；预览没有那份 1MB 数据，
   * 所以直接用接口随节点带回的 `country` 建一个按 IP 查表的函数，
   * 保证「预览算出来的名字」与「生成订阅时的名字」用同一套输入。
   */
  const countryByServer = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const node of nodes) {
      const server = node.server?.trim();
      if (server && node.country && !map.has(server)) map.set(server, node.country);
    }
    return map;
  }, [nodes]);

  const lookupIpCountry = React.useCallback(
    (ip: string) => countryByServer.get(ip) ?? "",
    [countryByServer]
  );

  const preview = React.useMemo(() => {
    if (nodes.length === 0) return null;
    const rendered = nodes.map(toPreviewNode);
    try {
      return applyNodeNameTemplate(
        rendered,
        template,
        (node) => node.name,
        [],
        sourceName,
        lookupIpCountry
      );
    } catch {
      return null;
    }
  }, [nodes, template, sourceName, lookupIpCountry]);

  const hasTemplate = template.trim().length > 0;
  const renamedCount = preview?.hitCount ?? 0;
  const hitList = preview ? [...preview.hits.values()] : [];
  const emptyVariableCount = hitList.filter((hit) => hit.missing.length > 0).length;

  /** 在光标处插入变量；没有光标位置就追加到末尾 */
  const insertVariable = (variable: NodeNameTemplateVariable) => {
    const token = `{${variable}}`;
    const element = inputRef.current;
    if (!element) {
      onChange(`${template}${token}`);
      return;
    }
    const start = element.selectionStart ?? template.length;
    const end = element.selectionEnd ?? template.length;
    onChange(`${template.slice(0, start)}${token}${template.slice(end)}`);
    // 光标落到插入内容之后，连续点几个变量顺序才不会倒
    requestAnimationFrame(() => {
      element.focus();
      const caret = start + token.length;
      element.setSelectionRange(caret, caret);
    });
  };

  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-fg-80">命名模板</p>
          <p className="mt-0.5 text-2xs text-fg-45">
            一条模板套给该源全部节点；留空表示不改名。{"{flag}"}、{"{region}"} 与{" "}
            {"{regionCode}"} 先按 IP 归属地判断，查不到（域名节点、IPv6）时用节点名里的地区码；
            {"{index}"} 是源内序号，写成 {"{index:2}"} 会补成 01。
          </p>
          {monitorVariables ? (
            <p className="mt-1 text-2xs text-fg-45">
              监控节点另有 {"{monitorName}"}、{"{monitorUsed}"}、{"{monitorTotal}"}、
              {"{monitorLeft}"}、{"{monitorPercent}"}；名字结尾的「｜ 已用/总量」会保留，
              模板没写也会自动补上。
            </p>
          ) : null}
        </div>
        <Badge variant="outline" className="shrink-0">
          {template.length}/{NODE_NAME_TEMPLATE_MAX_LENGTH}
        </Badge>
      </div>

      <div className="space-y-2">
        <div className="flex gap-1.5">
          <Input
            ref={inputRef}
            value={template}
            onChange={(event) => onChange(event.target.value)}
            placeholder="例如：{flag}{regionCode}{index:2} {name}"
            aria-label="节点命名模板"
            aria-invalid={!validation.ok}
            className="h-9 flex-1 font-mono text-base sm:h-8 sm:text-xs"
          />
          {hasTemplate ? (
            <IconButton
              label="清空命名模板"
              variant="ghost"
              onClick={() => onChange("")}
              className="min-h-9 min-w-9"
            >
              <Icon icon={X} size="xs" />
            </IconButton>
          ) : null}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {variables.map((variable) => (
            <Button
              key={variable}
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => insertVariable(variable)}
            >
              {VARIABLE_LABEL[variable]}
              <code className="text-2xs opacity-70">{`{${variable}}`}</code>
            </Button>
          ))}
        </div>
      </div>

      {!validation.ok ? (
        <InlineNote tone="danger" alert>
          {validation.message}
        </InlineNote>
      ) : null}

      {!hasTemplate ? (
        <EmptyState className="px-3 py-4 text-2xs">
          还没有命名模板，节点名保持上游原名。点上面的变量按钮开始拼一条。
        </EmptyState>
      ) : preview ? (
        <div className="space-y-2 rounded-xl border border-ink/10 bg-surface-raised px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-2xs text-fg-45">
              预览：改名 {renamedCount} 个节点
              {nodes.length > renamedCount ? `，${nodes.length - renamedCount} 个保持原名` : ""}
            </p>
            {emptyVariableCount > 0 ? (
              <span className="text-2xs text-warning-note-fg">
                {emptyVariableCount} 个节点有变量取不到值
              </span>
            ) : null}
          </div>
          {hitList.length > 0 ? (
            <ul className="space-y-1.5">
              {hitList.slice(0, PREVIEW_LIMIT).map((hit, index) => (
                /*
                 * 不能用 truncate + flex：`white-space: nowrap` 让每个名字按内容
                 * 宽度（长名字可到 600px+）参与布局，会把弹窗的网格轨道撑宽，
                 * 整块右侧被裁掉。块级 + break-all 才能在弹窗宽度内折行，
                 * 长名字也能看全。
                 */
                <li key={index} className="text-2xs leading-relaxed">
                  <p className="break-all">
                    <span className="text-fg-45">{hit.before || "（空）"}</span>
                    <span className="text-fg-35"> → </span>
                    <span className={cn(hit.applied ? "text-fg-80" : "text-fg-45")}>
                      {hit.after || "（空）"}
                    </span>
                    {hit.missing.length > 0 ? (
                      <span className="text-warning-note-fg">
                        （{hit.missing.map((name) => `{${name}}`).join(" ")} 为空）
                      </span>
                    ) : null}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-2xs text-fg-45">模板与原名相同，不会产生改名。</p>
          )}
          {hitList.length > PREVIEW_LIMIT ? (
            <p className="text-2xs text-fg-35">还有 {hitList.length - PREVIEW_LIMIT} 个未列出。</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
