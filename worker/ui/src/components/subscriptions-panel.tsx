import * as React from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Copy,
  Ellipsis,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-react";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@subboost/ui/components/ui/dialog";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { Input } from "@subboost/ui/components/ui/input";
import { useToast } from "@subboost/ui/components/ui/toaster";
import { MotionItem, MotionList } from "@subboost/ui/motion/motion-list";
import { SortableHandle, SortableItem, SortableList } from "@subboost/ui/components/ui/sortable-list";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { copyTextToClipboard } from "@subboost/ui/lib/clipboard";
import { cn } from "@subboost/ui/lib/utils";
import type {
  AppState,
  SubscriptionDto,
  SubscriptionMonitorNodesResponse,
  SubscriptionSourceMode,
} from "../lib/types";
import { EMPTY_SUBSCRIPTION_NODE_NAME } from "@subboost/core/subscription/empty-subscription-node";

const SubscriptionAgeDialog = React.lazy(() =>
  import("./subscription-age-dialog").then((m) => ({ default: m.SubscriptionAgeDialog }))
);
const SubscriptionShareDialog = React.lazy(() =>
  import("./subscription-share-dialog").then((m) => ({ default: m.SubscriptionShareDialog }))
);

export type SubscriptionUpdatePatch = {
  name?: string;
  sourceIds?: string[];
  sourceMode?: SubscriptionSourceMode;
  monitorNodeIds?: string[];
};

export type SubscriptionsPanelProps = {
  state: AppState;
  onCreate: (input: {
    name: string;
    sourceIds: string[];
    sourceMode: SubscriptionSourceMode;
    monitorNodeIds?: string[];
  }) => Promise<void>;
  onReorder?: (ids: string[]) => Promise<void>;
  onRotate: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  /** 修改已创建订阅的名称、所含源与监控节点白名单（链接不变） */
  onUpdate?: (id: string, patch: SubscriptionUpdatePatch) => Promise<void>;
  /** 打开某条订阅自己的输出配置：卡片上的配置按钮 */
  onEditConfig?: (subscriptionId: string) => void;
  /** 为订阅生成短链（已有短链时幂等返回同一条） */
  onCreateShortLink?: (id: string) => Promise<void>;
  /** 取消订阅短链，原 token 链接不受影响 */
  onRevokeShortLink?: (id: string) => Promise<void>;
  /** 轮换订阅短链：作废旧短码并签发新短码，原 token 链接不变 */
  onRotateShortLink?: (id: string) => Promise<void>;
  /**
   * 拉取这条订阅可勾选的监控信息节点（一台服务器一条）。
   *
   * 只读源快照、不重新抓上游：勾选是编辑动作，不该每次都打监控实例。
   */
  onLoadMonitorNodes?: (subscriptionId: string) => Promise<SubscriptionMonitorNodesResponse>;
};

/**
 * 订阅可能仍引用已被删除的源：卡片上这些 id 会渲染成「已删除的源」。
 * 它们既不在勾选列表里，也绝不能提交回后端 —— PATCH 会以「源不存在：<id>」直接 400，
 * 用户看到一个看不见的 id 无从下手。这里是唯一剔除它们的地方。
 */
function splitBoundSourceIds(
  sourceIds: string[],
  knownIds: Set<string>
): { selected: string[]; danglingCount: number } {
  const selected: string[] = [];
  let danglingCount = 0;
  for (const id of sourceIds) {
    if (knownIds.has(id)) selected.push(id);
    else danglingCount += 1;
  }
  return { selected, danglingCount };
}

/**
 * 订阅显式绑定却一个源都不剩：绑定的源被删光了，或者用户自己一个都没勾。
 *
 * 这种情况后端只输出一个「当前订阅暂无绑定源」提示节点，链接仍然可用——所以卡片上
 * 必须明说原因，而不能显示成「全部启用源」，更不能悄悄聚合别的源。
 */
function isSourceBindingEmpty(subscription: SubscriptionDto, knownIds: Set<string>): boolean {
  if (subscription.sourceMode !== "explicit") return false;
  return subscription.sourceIds.every((id) => !knownIds.has(id));
}

/**
 * 绑定源的一行勾选卡片。
 *
 * 普通源与监控源共用同一套视觉，只是分两组渲染：勾选态、悬停态、方形勾选框
 * 都保持一致，读者不需要为两类源学两套交互。
 */
function SourceToggleCard({
  name,
  kindLabel,
  enabled,
  checked,
  onToggle,
}: {
  name: string;
  kindLabel: string;
  enabled: boolean;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={checked}
      className={cn(
        "flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left text-sm transition-[border-color,background-color,color] duration-200",
        checked
          ? "border-primary-500/50 bg-primary-500/20 text-fg"
          : "border-ink/10 bg-ink/5 text-fg-70 hover:border-ink/20 hover:bg-ink/10"
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className={cn(
            "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
            checked ? "border-primary-500 bg-primary-500/70" : "border-ink/25"
          )}
        >
          {checked ? <Icon icon={Check} size="xs" className="text-fg" /> : null}
        </span>
        <span className="min-w-0 truncate">{name}</span>
      </span>
      <span className="shrink-0 text-xs text-fg-45">
        {kindLabel}
        {enabled ? "" : " · 不进订阅"}
      </span>
    </button>
  );
}
type SubscriptionMoreMenuProps = {
  subscription: SubscriptionDto;
  onEdit?: () => void;
  onAge: () => void;
  onRotate: () => void;
  onDelete: () => void;
};

/**
 * 订阅卡片右侧的「更多操作」菜单：收纳改名/源、age 加密以及轮换/删除等低频或高危操作，
 * 避免卡片尾部堆积一排难以辨认的纯图标按钮。
 */
function SubscriptionMoreMenu({
  subscription,
  onEdit,
  onAge,
  onRotate,
  onDelete,
}: SubscriptionMoreMenuProps) {
  const [open, setOpen] = React.useState(false);
  const [coords, setCoords] = React.useState<{ right: number; top?: number; bottom?: number } | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const menuId = React.useId();

  const close = React.useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect && typeof window !== "undefined") {
      const right = Math.max(8, window.innerWidth - rect.right);
      const flipUp = window.innerHeight - rect.bottom < 220 && rect.top > 220;
      setCoords(
        flipUp
          ? { right, bottom: window.innerHeight - rect.top + 6 }
          : { right, top: rect.bottom + 6 }
      );
    } else {
      setCoords({ right: 8, top: 8 });
    }
    setOpen(true);
  };

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      } else if (event.key === "Tab") {
        close();
      }
    };
    const onViewportChange = () => close();

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [open, close]);

  React.useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    first?.focus();
  }, [open]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
    );
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(index + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const runAction = (action: () => void) => {
    close();
    action();
  };

  const itemClass =
    "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-fg-80 transition-colors duration-150 hover:bg-ink/5 hover:text-fg focus-visible:bg-ink/10 focus-visible:text-fg focus-visible:outline-none sm:py-1.5";
  const dangerItemClass =
    "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-danger-note-fg transition-colors duration-150 hover:bg-danger-note-bg focus-visible:bg-danger-note-bg focus-visible:outline-none sm:py-1.5";

  return (
    <>
      <IconButton
        ref={triggerRef}
        label={`更多操作（${subscription.name}）`}
        variant="ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={toggle}
        className="h-8 w-8 rounded-lg"
      >
        <Icon icon={Ellipsis} />
      </IconButton>
      {open && coords && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={`${subscription.name} 更多操作`}
              tabIndex={-1}
              onKeyDown={handleMenuKeyDown}
              style={{
                right: `${coords.right}px`,
                ...(coords.top !== undefined ? { top: `${coords.top}px` } : {}),
                ...(coords.bottom !== undefined ? { bottom: `${coords.bottom}px` } : {}),
              }}
              className="fixed z-50 min-w-[11rem] animate-fade-in rounded-xl border border-ink/10 bg-surface-raised p-1 text-fg shadow-(--popover-shadow)"
            >
              {onEdit ? (
                <button
                  type="button"
                  role="menuitem"
                  className={itemClass}
                  onClick={() => runAction(onEdit)}
                >
                  <Icon icon={Pencil} size="sm" className="text-fg-60" />
                  修改名称与源
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                className={itemClass}
                onClick={() => runAction(onAge)}
              >
                <Icon icon={KeyRound} size="sm" className="text-fg-60" />
                age 加密订阅
              </button>
              <div role="separator" className="my-1 h-px bg-ink/10" />
              <button
                type="button"
                role="menuitem"
                className={itemClass}
                onClick={() => runAction(onRotate)}
              >
                <Icon icon={RefreshCw} size="sm" className="text-fg-60" />
                轮换 Token
              </button>
              <button
                type="button"
                role="menuitem"
                className={dangerItemClass}
                onClick={() => runAction(onDelete)}
              >
                <Icon icon={Trash2} size="sm" />
                删除订阅
              </button>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

export function SubscriptionsPanel({
  state,
  onCreate,
  onReorder,
  onRotate,
  onDelete,
  onUpdate,
  onCreateShortLink,
  onRevokeShortLink,
  onRotateShortLink,
  onLoadMonitorNodes,
  onEditConfig,
}: SubscriptionsPanelProps) {
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [name, setName] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]);
  /** 订阅级监控节点白名单：空 = 该源全部监控节点 */
  const [selectedMonitorNodes, setSelectedMonitorNodes] = React.useState<string[]>([]);
  /** 可勾选的监控节点候选：打开弹窗时按订阅现绑定的监控源拉一次 */
  const [monitorNodeOptions, setMonitorNodeOptions] = React.useState<
    SubscriptionMonitorNodesResponse["nodes"]
  >([]);
  const [monitorNodesBusy, setMonitorNodesBusy] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  /** 是否聚合全部启用源；关掉才进入逐源勾选（勾空 = 暂无绑定源，不会退化成全部） */
  const [bindAllSources, setBindAllSources] = React.useState(true);
  const [error, setError] = React.useState("");
  /** 该订阅引用但已被删除的源数量：只用于弹窗提示，不参与提交 */
  const [danglingCount, setDanglingCount] = React.useState(0);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [sharingId, setSharingId] = React.useState<string | null>(null);
  const [ageId, setAgeId] = React.useState<string | null>(null);
  // 弹窗首次打开后再挂载并保持常驻，避免关闭时卸载打断 Radix 退场动画与焦点归位
  const [shareMounted, setShareMounted] = React.useState(false);
  const [ageMounted, setAgeMounted] = React.useState(false);
  const openShare = (id: string) => {
    setShareMounted(true);
    setSharingId(id);
  };
  const openAge = (id: string) => {
    setAgeMounted(true);
    setAgeId(id);
  };
  const [shortBusyId, setShortBusyId] = React.useState<string | null>(null);
  const [shortCopiedId, setShortCopiedId] = React.useState<string | null>(null);
  const [reordering, setReordering] = React.useState(false);
  const [orderedIds, setOrderedIds] = React.useState<string[] | null>(null);
  const subscriptionIds = state.subscriptions.map((sub) => sub.id);
  const subscriptionById = React.useMemo(
    () => new Map(state.subscriptions.map((sub) => [sub.id, sub])),
    [state.subscriptions]
  );
  const visibleIds = orderedIds && orderedIds.length === subscriptionIds.length &&
    orderedIds.every((id) => subscriptionIds.includes(id)) ? orderedIds : subscriptionIds;
  const visibleSubscriptions = visibleIds.map((id) => subscriptionById.get(id)!);
  const reorder = async (ids: string[]) => {
    if (!onReorder || reordering) return;
    setOrderedIds(ids);
    setReordering(true);
    try {
      await onReorder(ids);
    } catch (err) {
      setOrderedIds(null);
      toast({ variant: "destructive", title: "排序保存失败", description: err instanceof Error ? err.message : "请重试" });
    } finally {
      setReordering(false);
    }
  };
  // 由 id 派生而非保存快照，轮换/改名后弹窗自动跟着更新
  const sharing = React.useMemo(
    () => state.subscriptions.find((item) => item.id === sharingId) ?? null,
    [state.subscriptions, sharingId]
  );
  const ageTarget = React.useMemo(
    () => state.subscriptions.find((item) => item.id === ageId) ?? null,
    [state.subscriptions, ageId]
  );

  const sourceNameById = React.useMemo(
    () => new Map(state.sources.map((source) => [source.id, source.name])),
    [state.sources]
  );
  const knownSourceIds = React.useMemo(
    () => new Set(state.sources.map((source) => source.id)),
    [state.sources]
  );

  /**
   * 绑定源列表按类型拆成两组：普通源（远程/手动）在上，监控源在下。
   *
   * 监控源产出的是一条条流量信息节点，与真实代理节点不是一回事；混在同一张
   * 列表里勾选时看不出差别，容易误以为它也是能连的节点。
   */
  const boundNormalSources = React.useMemo(
    () => state.sources.filter((source) => source.kind !== "monitor"),
    [state.sources]
  );
  const boundMonitorSources = React.useMemo(
    () => state.sources.filter((source) => source.kind === "monitor"),
    [state.sources]
  );

  /**
   * 拉取这条订阅可勾选的监控节点。
   *
   * 新建时还没有订阅 id（后端按 id 找现绑定的监控源），所以只有编辑态才拉；
   * 新建保存后节点自然会出现在订阅里，届时再编辑就能勾选。
   */
  const loadMonitorNodes = async (subscriptionId: string) => {
    if (!onLoadMonitorNodes) return;
    setMonitorNodesBusy(true);
    try {
      const result = await onLoadMonitorNodes(subscriptionId);
      setMonitorNodeOptions(result.nodes);
      // 回显用端点归一化后的值（服务器 id）：订阅里可能还存着旧展示名，
      // 直接拿它当勾选值会导致「看着已勾选、保存后全丢」。
      setSelectedMonitorNodes(result.selected);
    } catch {
      // 拉不到不影响保存，只是这次没法勾选
      setMonitorNodeOptions([]);
    } finally {
      setMonitorNodesBusy(false);
    }
  };

  const openCreate = () => {
    setEditingId(null);
    setName("");
    setSelected([]);
    setSelectedMonitorNodes([]);
    setMonitorNodeOptions([]);
    setBindAllSources(true);
    setDanglingCount(0);
    setError("");
    setOpen(true);
  };

  const openEdit = (subscription: SubscriptionDto) => {
    const { selected: bound, danglingCount: dangling } = splitBoundSourceIds(
      subscription.sourceIds,
      knownSourceIds
    );
    setEditingId(subscription.id);
    setName(subscription.name);
    // 已删除的源不能进勾选态，否则保存时会把看不见的 id 一起提交
    setSelected(bound);
    setBindAllSources(subscription.sourceMode === "all");
    setSelectedMonitorNodes(subscription.monitorNodeIds ?? []);
    setMonitorNodeOptions([]);
    setDanglingCount(dangling);
    setError("");
    setOpen(true);
    void loadMonitorNodes(subscription.id);
  };

  const toggleMonitorNode = (nodeName: string) => {
    setSelectedMonitorNodes((current) =>
      current.includes(nodeName)
        ? current.filter((item) => item !== nodeName)
        : [...current, nodeName]
    );
  };

  const toggleSource = (id: string) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!name.trim()) {
      setError("请填写订阅名称");
      return;
    }
    setSaving(true);
    // 仅提交现存源；「全部启用源」下 sourceIds 恒为空数组
    const sourceMode: SubscriptionSourceMode = bindAllSources ? "all" : "explicit";
    const sourceIds = bindAllSources ? [] : selected.filter((id) => knownSourceIds.has(id));
    // 监控白名单只保留这次真的在候选列表里出现过的值，避免留下已下线的服务器
    const knownMonitorValues = new Set(
      monitorNodeOptions.map((node) => node.serverId ?? node.name)
    );
    const monitorNodeIds = selectedMonitorNodes.filter((value) =>
      knownMonitorValues.size === 0 ? true : knownMonitorValues.has(value)
    );
    try {
      if (editingId) {
        if (!onUpdate) {
          setError("当前版本不支持修改订阅。");
          return;
        }
        await onUpdate(editingId, {
          name: name.trim(),
          sourceIds,
          sourceMode,
          monitorNodeIds,
        });
        toast({
          variant: "success",
          title: "已更新订阅",
          description: "链接保持不变，下次访问即按新的源设置重新生成。",
        });
      } else {
        await onCreate({ name: name.trim(), sourceIds, sourceMode });
        toast({ variant: "success", title: "已创建订阅" });
      }
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const ageCapabilities = state.capabilities?.age;
  const encryptedOnly = Boolean(ageCapabilities?.enabled && ageCapabilities?.only);

  const handleCopy = async (subscription: SubscriptionDto) => {
    const ok = await copyTextToClipboard(encryptedOnly ? subscription.ageLink : subscription.link);
    if (!ok) {
      toast({ variant: "warning", title: "复制失败", description: "请手动选择链接复制。" });
      return;
    }
    setCopiedId(subscription.id);
    window.setTimeout(() => setCopiedId((current) => (current === subscription.id ? null : current)), 1500);
  };

  /** 卡片上的「生成短链」独立入口：生成成功后 shortLink 出现在同一张卡片上 */
  const handleCreateShortLink = async (subscription: SubscriptionDto) => {
    if (!onCreateShortLink) return;
    setShortBusyId(subscription.id);
    try {
      await onCreateShortLink(subscription.id);
      toast({ variant: "success", title: "已生成短链" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "生成短链失败",
        description: err instanceof Error ? err.message : "生成短链失败",
      });
    } finally {
      setShortBusyId((current) => (current === subscription.id ? null : current));
    }
  };

  const handleCopyShortLink = async (subscription: SubscriptionDto) => {
    if (!subscription.shortLink) return;
    const ok = await copyTextToClipboard(subscription.shortLink);
    if (!ok) {
      toast({ variant: "warning", title: "复制失败", description: "请手动选择短链复制。" });
      return;
    }
    setShortCopiedId(subscription.id);
    window.setTimeout(
      () => setShortCopiedId((current) => (current === subscription.id ? null : current)),
      1500
    );
  };


  const handleRotate = async (subscription: SubscriptionDto) => {
    const confirmed = await confirmDialog({
      title: "轮换订阅 token？",
      description: `「${subscription.name}」的普通链接、短链与 age 加密链接会立即失效，需要把新链接重新导入客户端。`,
      confirmText: "轮换",
      variant: "warning",
    });
    if (!confirmed) return;
    try {
      await onRotate(subscription.id);
      toast({ variant: "success", title: "已轮换 token" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "轮换失败",
        description: err instanceof Error ? err.message : "轮换失败",
      });
    }
  };

  const handleDelete = async (subscription: SubscriptionDto) => {
    const confirmed = await confirmDialog({
      title: "删除订阅？",
      description: `删除「${subscription.name}」后其订阅链接立即失效，且不可恢复。`,
      confirmText: "删除",
      variant: "destructive",
    });
    if (!confirmed) return;
    try {
      await onDelete(subscription.id);
      toast({ variant: "success", title: "已删除订阅" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "删除失败",
        description: err instanceof Error ? err.message : "删除失败",
      });
    }
  };

  const renderBoundSources = (subscription: SubscriptionDto) => {
    if (isSourceBindingEmpty(subscription, knownSourceIds)) {
      return <Badge variant="destructive">未绑定源</Badge>;
    }
    if (subscription.sourceMode === "all") {
      return <Badge variant="secondary">全部启用源</Badge>;
    }
    const names = subscription.sourceIds.map((id) => sourceNameById.get(id) ?? "已删除的源");
    const visible = names.slice(0, 2);
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {/*
         * 截断必须落在 Badge 内部的文本容器上：
         * Badge 自身是 inline-flex，把 truncate 直接挂在它身上时 text-overflow
         * 在 flex 容器里各浏览器表现不一致（Chrome 出省略号，Firefox 直接切断），
         * 且 flex item 的 min-width:auto 会让长源名拒绝收缩、把同一行的订阅名挤走。
         */}
        {visible.map((item, index) => (
          <Badge
            key={`${item}-${index}`}
            variant="outline"
            title={item}
            className="min-w-0 max-w-[min(100%,11rem)]"
          >
            <span className="min-w-0 truncate">{item}</span>
          </Badge>
        ))}
        {names.length > visible.length ? (
          <Badge variant="secondary" className="shrink-0">
            +{names.length - visible.length}
          </Badge>
        ) : null}
      </div>
    );
  };

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <CardTitle>订阅配置</CardTitle>
          <p className="text-xs text-fg-45">每条订阅独立维护绑定源与输出配置（规则、节点排序、链式代理与 DNS）；随时修改配置，订阅链接本身不会变化。</p>
        </div>
        <Button
          onClick={openCreate}
          disabled={state.sources.length === 0}
          className="w-full shrink-0 sm:w-auto"
        >
          <Icon icon={Plus} />
          创建订阅
        </Button>
      </CardHeader>
      <CardContent>
        {/* 已有订阅必须优先于「先添加源」空态显示，确保源被全删后仍能管理既有订阅 */}
        {state.subscriptions.length === 0 ? (
          state.sources.length === 0 ? (
            <EmptyState className="animate-fade-in-up" icon={<Icon icon={Link2} size="xl" />}>
              请先添加源，再创建订阅。
            </EmptyState>
          ) : (
            <EmptyState>还没有订阅，点击「创建订阅」新增一条订阅。</EmptyState>
          )
        ) : (
          /*
           * 与「源管理」保持一致：每条订阅是一张独立卡片，而不是表格行。
           * 表格的列宽由算法强制对齐，链接这种长度不定的内容会把「操作」列
           * 推得很远；卡片里链接单独占一行，能完整读到前缀，操作也贴在固定位置。
           */
          <SortableList ids={visibleIds} onReorder={(ids) => void reorder(ids).catch(() => {})} labelOf={(id) => subscriptionById.get(id)?.name ?? id} disabled={reordering || !onReorder} className="space-y-2.5">
            {visibleSubscriptions.map((subscription) => (
              <SortableItem key={subscription.id} id={subscription.id} label={subscription.name} disabled={reordering || !onReorder}>
                {/* 窄屏把五个操作收到第二行并贴右：一行放不下名称 + 链接 + 五个图标 */}
                <div className="group flex flex-col gap-2 rounded-xl border border-card-border bg-surface py-3 pl-9 pr-3 transition-[border-color,background-color] duration-200 hover:border-card-border-hover hover:bg-ink/[0.03] sm:flex-row sm:items-center sm:gap-3 sm:pr-4">
                  <SortableHandle />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {/* 名称自己可收缩：长名称先让位，而不是把源名胶囊挤出可视区 */}
                      <span className="min-w-0 max-w-full truncate text-sm font-medium text-fg">
                        {subscription.name}
                      </span>
                      {renderBoundSources(subscription)}
                    </div>
                    {/* 链接单占一行：表格里被压成一列，前缀都读不全；AGE_ONLY 下普通链接已禁用，改示 ageLink */}
                    <p
                      className="truncate font-mono text-2xs text-fg-45"
                      title={encryptedOnly ? subscription.ageLink : subscription.link}
                    >
                      {encryptedOnly ? subscription.ageLink : subscription.link}
                    </p>
                    {/*
                     * 绑定的源被删光时后端只输出一个提示节点：链接照样能拉，但拉下来没节点。
                     * 这里必须红字说清楚，别让用户以为订阅还在正常出节点。
                     */}
                    {isSourceBindingEmpty(subscription, knownSourceIds) ? (
                      <InlineNote tone="danger">
                        绑定的源已被删除，订阅里只会有一个「{EMPTY_SUBSCRIPTION_NODE_NAME}」提示节点；可在「更多操作 → 修改名称与源」里重新选择源。
                      </InlineNote>
                    ) : null}
                    {/* 短链属于非 AGE 入口，AGE_ONLY 生效时隐藏 */}
                    {onCreateShortLink && !encryptedOnly ? (
                      subscription.shortLink ? (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="flex min-w-0 items-center gap-1 text-2xs text-fg-60">
                            <Icon icon={Link2} size="xs" className="shrink-0 text-fg-45" />
                            <span
                              className="select-all break-all font-mono"
                              title={subscription.shortLink}
                            >
                              短链 {subscription.shortLink}
                            </span>
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleCopyShortLink(subscription)}
                          >
                            <Icon icon={shortCopiedId === subscription.id ? Check : Copy} />
                            {shortCopiedId === subscription.id ? "已复制" : "复制短链"}
                          </Button>
                        </div>
                      ) : (
                        <div>
                          <LoadingButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => handleCreateShortLink(subscription)}
                            loading={shortBusyId === subscription.id}
                            loadingLabel="生成中…"
                          >
                            <Icon icon={Link2} />
                            生成短链
                          </LoadingButton>
                        </div>
                      )
                    ) : null}
                  </div>
                  {/* 高频操作保留清晰文字按钮，低频与高危操作收纳进更多菜单 */}
                  <div className="flex shrink-0 flex-wrap items-center gap-1 self-end sm:self-auto">
                    {onEditConfig ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        aria-label={`编辑 ${subscription.name} 的输出配置`}
                        onClick={() => onEditConfig(subscription.id)}
                      >
                        <Icon icon={Settings} />
                        输出配置
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`复制 ${subscription.name} 链接`}
                      onClick={() => handleCopy(subscription)}
                    >
                      <Icon
                        icon={Check}
                        className={cn(
                          copiedId === subscription.id ? "animate-icon-pop text-success-note-fg" : "hidden"
                        )}
                      />
                      <Icon
                        icon={Copy}
                        className={cn(copiedId === subscription.id ? "hidden" : undefined)}
                      />
                      {copiedId === subscription.id ? "已复制" : "复制"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`分享 ${subscription.name} 二维码`}
                      onClick={() => openShare(subscription.id)}
                    >
                      <Icon icon={QrCode} />
                      分享
                    </Button>
                    <SubscriptionMoreMenu
                      subscription={subscription}
                      onEdit={onUpdate ? () => openEdit(subscription) : undefined}
                      onAge={() => openAge(subscription.id)}
                      onRotate={() => void handleRotate(subscription)}
                      onDelete={() => void handleDelete(subscription)}
                    />
                  </div>
                </div>
              </SortableItem>
            ))}
          </SortableList>
        )}
      </CardContent>

      {shareMounted ? (
        <React.Suspense fallback={null}>
          <SubscriptionShareDialog
            subscription={sharing}
            onClose={() => setSharingId(null)}
            onCreateShortLink={
              onCreateShortLink && sharing ? () => onCreateShortLink(sharing.id) : undefined
            }
            onRevokeShortLink={
              onRevokeShortLink && sharing ? () => onRevokeShortLink(sharing.id) : undefined
            }
            onRotateShortLink={
              onRotateShortLink && sharing ? () => onRotateShortLink(sharing.id) : undefined
            }
            age={state.capabilities?.age}
          />
        </React.Suspense>
      ) : null}

      {ageMounted ? (
        <React.Suspense fallback={null}>
          <SubscriptionAgeDialog
            subscription={ageTarget}
            onClose={() => setAgeId(null)}
            age={state.capabilities?.age}
          />
        </React.Suspense>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{editingId ? "修改订阅" : "创建订阅"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <FormField label="名称" required>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：默认订阅"
              />
            </FormField>

            <div className="space-y-2">
              <p className="text-sm font-medium text-fg-80">绑定源</p>
              <SwitchField
                checked={bindAllSources}
                onCheckedChange={setBindAllSources}
                label="聚合全部启用源"
                description="打开时聚合所有启用的源；关掉可以逐个勾选，一个都不勾时订阅只输出一个提示节点，不会退化成全部启用源。"
              />
              {bindAllSources ? (
                <p className="text-xs text-fg-45">
                  当前 {state.sources.length} 个源，其中 {state.sources.filter((source) => source.enabled).length} 个参与订阅。
                </p>
              ) : (
                <>
                  {danglingCount > 0 ? (
                    <InlineNote tone="warning">
                      该订阅原本还挂着 {danglingCount} 个已被删除的源（下方列表不再显示它们），删除源时已自动移除。
                    </InlineNote>
                  ) : null}
                  {selected.length === 0 ? (
                    <InlineNote tone="danger">
                      没有勾选任何源：订阅里只会有一个「{EMPTY_SUBSCRIPTION_NODE_NAME}」提示节点。
                    </InlineNote>
                  ) : null}
                  {/*
                   * 普通源与监控源分组渲染：监控源产出的是一条条流量信息节点，
                   * 与真实代理节点不是一回事，混在一张列表里容易被当成同一类东西勾选。
                   * 分隔条沿用页面既有排版（text-2xs 说明字 + border-ink/10）。
                   */}
                  {boundNormalSources.length > 0 ? (
                    /* 勾选/取消只改变高亮，不需要离场动画；FLIP 负责重排 */
                    <MotionList as="div" className="grid gap-2" mode="sync">
                      {boundNormalSources.map((source) => {
                        const checked = selected.includes(source.id);
                        return (
                          <MotionItem as="div" key={source.id} itemKey={source.id}>
                            <SourceToggleCard
                              name={source.name}
                              kindLabel={source.kind === "remote" ? "远程" : "手动"}
                              enabled={source.enabled}
                              checked={checked}
                              onToggle={() => toggleSource(source.id)}
                            />
                          </MotionItem>
                        );
                      })}
                    </MotionList>
                  ) : null}

                  {boundMonitorSources.length > 0 ? (
                    <div className="space-y-2">
                      <div
                        role="separator"
                        aria-orientation="horizontal"
                        className="flex items-center gap-3 pt-1"
                      >
                        <span aria-hidden="true" className="h-px flex-1 bg-ink/10" />
                        <span className="shrink-0 text-2xs font-medium text-fg-45">监控源</span>
                        <span aria-hidden="true" className="h-px flex-1 bg-ink/10" />
                      </div>
                      <p className="text-2xs text-fg-45">
                        监控源产出的是流量信息节点，不是可连接的代理节点。
                      </p>
                      <MotionList as="div" className="grid gap-2" mode="sync">
                        {boundMonitorSources.map((source) => {
                          const checked = selected.includes(source.id);
                          return (
                            <MotionItem as="div" key={source.id} itemKey={source.id}>
                              <SourceToggleCard
                                name={source.name}
                                kindLabel="监控"
                                enabled={source.enabled}
                                checked={checked}
                                onToggle={() => toggleSource(source.id)}
                              />
                            </MotionItem>
                          );
                        })}
                      </MotionList>
                    </div>
                  ) : null}
                </>
              )}
            </div>

            {/* 服务器监控节点：监控源里一台服务器就是一个节点，这里决定这条订阅用哪几台 */}
            {editingId ? (
              <div className="space-y-2">
                <p className="text-sm font-medium text-fg-80">服务器监控节点</p>
                <p className="text-xs text-fg-45">
                  监控源里一台服务器就是一个节点。勾选后只有这几台会出现在这条订阅里；一个都不勾表示全部。
                </p>
                {monitorNodesBusy ? (
                  <p className="text-xs text-fg-45">正在读取监控节点…</p>
                ) : monitorNodeOptions.length === 0 ? (
                  <p className="text-xs text-fg-45">
                    这条订阅没有绑定已启用的监控源，或监控源还没有刷新过。
                  </p>
                ) : (
                  <>
                    <div className="grid gap-2">
                      {monitorNodeOptions.map((node) => {
                        // 勾选值与存储都用服务器 id：展示名会随流量数字与改名变化
                        const value = node.serverId ?? node.name;
                        const checked = selectedMonitorNodes.includes(value);
                        return (
                          <button
                            key={`${node.sourceId}-${value}`}
                            type="button"
                            onClick={() => toggleMonitorNode(value)}
                            aria-pressed={checked}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-xl border px-4 py-2.5 text-left text-sm transition-[border-color,background-color,color] duration-200",
                              checked
                                ? "border-primary-500/50 bg-primary-500/20 text-fg"
                                : "border-ink/10 bg-ink/5 text-fg-70 hover:border-ink/20 hover:bg-ink/10"
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                                checked ? "border-primary-500 bg-primary-500/70" : "border-ink/25"
                              )}
                            >
                              {checked ? <Icon icon={Check} size="xs" className="text-fg" /> : null}
                            </span>
                            <span className="min-w-0 flex-1 break-all">{node.name}</span>
                            <span className="shrink-0 text-2xs text-fg-45">{node.sourceName}</span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-2xs text-fg-45">
                      已选 {selectedMonitorNodes.length} / {monitorNodeOptions.length}
                    </p>
                  </>
                )}
              </div>
            ) : null}

            {error ? (
              <p className="text-sm text-danger-note-fg" role="alert">
                {error}
              </p>
            ) : null}

            <DialogFooter className="gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "保存中…" : editingId ? "保存修改" : "创建"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
