import * as React from "react";
import { QRCodeCanvas } from "qrcode.react";
import { Check, Copy, Download, ExternalLink, QrCode, ShieldAlert } from "lucide-react";
import { Button } from "@subboost/ui/components/ui/button";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import { Icon } from "@subboost/ui/components/ui/icon";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@subboost/ui/components/ui/dialog";
import { useToast } from "@subboost/ui/components/ui/toaster";
import { copyTextToClipboard } from "@subboost/ui/lib/clipboard";
import { buildQrFileName, downloadQrPng } from "@subboost/ui/lib/qr-download";
import { buildAgeLinks } from "../lib/share-links";
import type { AgeCapabilities, SubscriptionDto } from "../lib/types";
import {
  AgeMisconfiguredNotice,
  AgeOnlyNotice,
  AgeSection,
  ImportLinksSection,
} from "./subscription-share-sections";
import { ShortLinkSection, type ShortLinkAction } from "./subscription-short-link";

/** 二维码留白（模块数），低于 4 会影响部分扫码器识别 */
const QR_MARGIN_SIZE = 4;

export type SubscriptionShareContentProps = {
  subscription: SubscriptionDto;
  /** 交给 canvas 的 ref，用于导出 PNG */
  canvasRef?: React.Ref<HTMLCanvasElement>;
  copied?: boolean;
  downloading?: boolean;
  onCopy?: () => void;
  onDownload?: () => void;
  onOpenLink?: () => void;
  /** 短链生成/取消/轮换进行中 */
  shortBusy?: ShortLinkAction | null;
  /** 短链刚复制成功 */
  shortCopied?: boolean;
  onCreateShortLink?: () => void;
  onCopyShortLink?: () => void;
  onRevokeShortLink?: () => void;
  onRotateShortLink?: () => void;
  /** age 加密通道能力；undefined 视为未配置，不显示加密区块 */
  age?: AgeCapabilities;
  /** 加密链接刚复制成功 */
  ageCopied?: boolean;
  onCopyAgeLink?: () => void;
};

/** 与弹窗解耦的分享内容，便于直接渲染和测试 */
export function SubscriptionShareContent({
  subscription,
  canvasRef,
  copied = false,
  downloading = false,
  onCopy,
  onDownload,
  onOpenLink,
  shortBusy = null,
  shortCopied = false,
  onCreateShortLink,
  onCopyShortLink,
  onRevokeShortLink,
  onRotateShortLink,
  age,
  ageCopied = false,
  onCopyAgeLink,
}: SubscriptionShareContentProps) {
  // 仅密文模式下普通订阅与短链已禁用，主分享区直接切换为独立 age 加密链接
  const encryptedOnly = Boolean(age?.enabled && age?.only);
  const shortLink = encryptedOnly ? undefined : subscription.shortLink;
  const shareLink = encryptedOnly ? subscription.ageLink : shortLink ?? subscription.link;

  return (
    <div className="space-y-4">
      {/*
       * 弹窗加宽后分左右两区：左边「拿链接」（二维码 + 链接），右边「怎么用」（短链 / 一键导入 / age）。
       * 单列排下来在宽屏上又长又空，扫码和换导入方式还得来回滚动。
       */}
      <div className="grid items-start gap-4 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] md:gap-5">
        <div className="space-y-3">
          <div className="space-y-1">
            <p className="truncate text-sm font-medium text-fg" title={subscription.name}>
              {subscription.name}
            </p>
            <p className="text-xs text-fg-45">
              {encryptedOnly
                ? "当前只允许拉取 age 密文，可用手机下载后手动解密导入。"
                : "用手机客户端扫描二维码，或复制链接手动导入。"}
            </p>
          </div>

          <div className="flex justify-center rounded-2xl border border-ink/10 bg-ink/5 px-3 py-4">
            <div className="rounded-xl bg-white p-3 shadow-sm">
              <QRCodeCanvas
                ref={canvasRef}
                value={shareLink}
                size={200}
                level="M"
                marginSize={QR_MARGIN_SIZE}
                bgColor="#ffffff"
                fgColor="#000000"
                title={`${subscription.name} 订阅二维码`}
                // 画布内容对辅助技术不可读，链接由下方文本提供
                aria-hidden="true"
                data-testid="subscription-share-qr"
                // 200px 在 320px 宽的小屏上会顶到弹窗内边距，按容器等比收缩
                className="h-auto max-w-full"
              />
            </div>
          </div>

          <div className="space-y-1">
            <p className="text-xs font-medium text-fg-70">
              {encryptedOnly ? "age 加密订阅链接" : "订阅链接"}
            </p>
            <p className="select-all break-all rounded-xl border border-ink/10 bg-ink/5 px-3 py-2 font-mono text-xs leading-relaxed text-fg-60">
              {shareLink}
            </p>
            {shortLink ? (
              <p className="select-all break-all text-2xs leading-relaxed text-fg-45">
                原始链接：{subscription.link}
              </p>
            ) : null}
          </div>
        </div>

        {/* 右区和左区之间用发丝分隔线隔开；窄屏堆叠时不要这条线 */}
        <div className="space-y-4 md:border-l md:border-ink/10 md:pl-5">
          {encryptedOnly ? null : (
            <ShortLinkSection
              link={shortLink}
              busy={shortBusy}
              copied={shortCopied}
              onCreate={onCreateShortLink}
              onCopy={onCopyShortLink}
              onRevoke={onRevokeShortLink}
              onRotate={onRotateShortLink}
            />
          )}

          {age?.misconfigured ? <AgeMisconfiguredNotice /> : null}

          {age?.only ? <AgeOnlyNotice /> : <ImportLinksSection link={shareLink} name={subscription.name} />}

          {age?.enabled ? (
            <AgeSection link={subscription.ageLink} age={age} copied={ageCopied} onCopy={onCopyAgeLink} />
          ) : null}

          <InlineNote icon={<Icon icon={ShieldAlert} size="sm" />}>
            链接等同于访问凭据，拿到即可拉取订阅，请只分享给本人设备。
          </InlineNote>
        </div>
      </div>

      {/* 窄屏把三个按钮堆叠铺满：一行三个中文按钮在 320px 下会被压成两行且对齐错乱 */}
      <DialogFooter className="flex-col gap-2 sm:flex-row">
        <LoadingButton
          type="button"
          variant="secondary"
          onClick={onDownload}
          loading={downloading}
          loadingLabel="保存中…"
          className="w-full sm:w-auto"
        >
          <Icon icon={Download} />
          保存二维码
        </LoadingButton>
        <Button type="button" variant="secondary" onClick={onOpenLink} className="w-full sm:w-auto">
          <Icon icon={ExternalLink} />
          打开链接
        </Button>
        <Button type="button" onClick={onCopy} className="w-full sm:w-auto">
          {copied ? <Icon icon={Check} className="animate-icon-pop text-success-note-fg" /> : <Icon icon={Copy} />}
          {copied ? "已复制" : "复制链接"}
        </Button>
      </DialogFooter>
    </div>
  );
}

export type SubscriptionShareDialogProps = {
  /** 为 null 时弹窗关闭 */
  subscription: SubscriptionDto | null;
  onClose: () => void;
  /** 生成短链；成功后订阅数据由父级刷新，弹窗跟着重渲染 */
  onCreateShortLink?: () => Promise<void>;
  /** 取消短链 */
  onRevokeShortLink?: () => Promise<void>;
  /** 轮换短链：作废旧短码并签发新短码，token 链接不变 */
  onRotateShortLink?: () => Promise<void>;
  /** age 加密通道能力，由 /api/state 的 capabilities 传入 */
  age?: AgeCapabilities;
};

export function SubscriptionShareDialog({
  subscription,
  onClose,
  onCreateShortLink,
  onRevokeShortLink,
  onRotateShortLink,
  age,
}: SubscriptionShareDialogProps) {
  const { toast } = useToast();
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const [shortBusy, setShortBusy] = React.useState<ShortLinkAction | null>(null);
  const [shortCopied, setShortCopied] = React.useState(false);
  const [ageCopied, setAgeCopied] = React.useState(false);

  // 切换到另一条订阅时清掉上一条的状态
  React.useEffect(() => {
    setCopied(false);
    setDownloading(false);
    setShortBusy(null);
    setShortCopied(false);
    setAgeCopied(false);
  }, [subscription?.id]);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  React.useEffect(() => {
    if (!shortCopied) return;
    const timer = window.setTimeout(() => setShortCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [shortCopied]);

  React.useEffect(() => {
    if (!ageCopied) return;
    const timer = window.setTimeout(() => setAgeCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [ageCopied]);

  // 复制与打开都跟随「当前分享链接」：AGE_ONLY 下用 ageLink，否则有短链时用短链
  const encryptedOnly = Boolean(age?.enabled && age?.only);
  const shareLink = encryptedOnly
    ? (subscription?.ageLink ?? "")
    : (subscription?.shortLink ?? subscription?.link ?? "");

  const handleCopy = async () => {
    if (!subscription) return;
    const ok = await copyTextToClipboard(shareLink);
    if (!ok) {
      toast({ variant: "warning", title: "复制失败", description: "请手动选择链接复制。" });
      return;
    }
    setCopied(true);
  };

  const handleCopyShort = async () => {
    if (!subscription?.shortLink) return;
    const ok = await copyTextToClipboard(subscription.shortLink);
    if (!ok) {
      toast({ variant: "warning", title: "复制失败", description: "请手动选择短链复制。" });
      return;
    }
    setShortCopied(true);
  };

  const handleCopyAge = async () => {
    if (!subscription) return;
    const ok = await copyTextToClipboard(buildAgeLinks(subscription.ageLink).binary);
    if (!ok) {
      toast({ variant: "warning", title: "复制失败", description: "请手动选择加密链接复制。" });
      return;
    }
    setAgeCopied(true);
  };

  const handleDownload = async () => {
    if (!subscription) return;
    setDownloading(true);
    try {
      const ok = await downloadQrPng(canvasRef.current, buildQrFileName(subscription.name));
      if (!ok) {
        toast({ variant: "warning", title: "下载失败", description: "请改用复制链接导入客户端。" });
        return;
      }
      toast({ variant: "success", title: "已保存二维码" });
    } catch {
      toast({ variant: "destructive", title: "下载失败", description: "生成二维码图片时出错，请重试。" });
    } finally {
      setDownloading(false);
    }
  };

  const handleOpenLink = () => {
    if (!subscription) return;
    window.open(shareLink, "_blank", "noopener,noreferrer");
  };

  const handleCreateShort = async () => {
    if (!onCreateShortLink) return;
    setShortBusy("create");
    try {
      await onCreateShortLink();
      toast({ variant: "success", title: "已生成短链" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "生成短链失败",
        description: err instanceof Error ? err.message : "生成短链失败",
      });
    } finally {
      setShortBusy(null);
    }
  };

  const handleRevokeShort = async () => {
    if (!onRevokeShortLink) return;
    const confirmed = await confirmDialog({
      title: "取消短链？",
      description: "取消后短链立即失效，已导入短链的客户端需要改用原链接；原链接不受影响。",
      confirmText: "取消短链",
      variant: "warning",
    });
    if (!confirmed) return;
    setShortBusy("revoke");
    try {
      await onRevokeShortLink();
      setShortCopied(false);
      toast({ variant: "success", title: "已取消短链" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "取消失败",
        description: err instanceof Error ? err.message : "取消失败",
      });
    } finally {
      setShortBusy(null);
    }
  };

  const handleRotateShort = async () => {
    if (!onRotateShortLink) return;
    const confirmed = await confirmDialog({
      title: "轮换短链？",
      description: "轮换后旧短链立即失效，需要把新短链重新导入客户端；原 token 链接不受影响。",
      confirmText: "轮换短链",
      variant: "warning",
    });
    if (!confirmed) return;
    setShortBusy("rotate");
    try {
      await onRotateShortLink();
      setShortCopied(false);
      toast({ variant: "success", title: "已轮换短链" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "轮换失败",
        description: err instanceof Error ? err.message : "轮换失败",
      });
    } finally {
      setShortBusy(null);
    }
  };

  return (
    <Dialog open={subscription !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-2xl md:max-w-3xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon icon={QrCode} size="md" className="text-fg-60" />
            分享订阅
          </DialogTitle>
        </DialogHeader>

        {subscription ? (
          <SubscriptionShareContent
            subscription={subscription}
            canvasRef={canvasRef}
            copied={copied}
            downloading={downloading}
            onCopy={handleCopy}
            onDownload={handleDownload}
            onOpenLink={handleOpenLink}
            shortBusy={shortBusy}
            shortCopied={shortCopied}
            onCreateShortLink={onCreateShortLink ? handleCreateShort : undefined}
            onCopyShortLink={handleCopyShort}
            age={age}
            ageCopied={ageCopied}
            onCopyAgeLink={handleCopyAge}
            onRevokeShortLink={onRevokeShortLink ? handleRevokeShort : undefined}
            onRotateShortLink={onRotateShortLink ? handleRotateShort : undefined}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
