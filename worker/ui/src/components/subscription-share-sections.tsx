import * as React from "react";
import { BookOpen, Check, Copy, Lock, ShieldAlert } from "lucide-react";
import { Button } from "@subboost/ui/components/ui/button";
import { Icon } from "@subboost/ui/components/ui/icon";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { useToast } from "@subboost/ui/components/ui/toaster";
import { copyTextToClipboard } from "@subboost/ui/lib/clipboard";
import { AGE_ENCRYPTION_DOC_URL } from "../lib/docs-links";
import { buildAgeLinks, buildImportLinks, buildShareLinkUrl, buildV2rayNInnerUrl } from "../lib/share-links";
import type { AgeCapabilities } from "../lib/types";

/**
 * 订阅分享相关的两个内容区块。
 * 分享弹窗、一键导入弹窗、age 加密弹窗都复用这里，避免同一段 JSX 抄三份。
 */

/** 一键导入：每个客户端一个按钮，直接指向客户端 scheme（点击即用户手势，无中间页） */
export function ImportLinksSection({
  link,
  name,
  heading = true,
}: {
  link: string;
  /** 订阅名，作为客户端里的备注 */
  name: string;
  /** 弹窗自己已经有同名标题时传 false，避免「一键导入」出现两次 */
  heading?: boolean;
}) {
  const hint = "手机上点按直接唤起对应客户端；桌面端请复制链接。";
  return (
    <div className="space-y-2">
      {heading ? (
        <div className="space-y-0.5">
          <p className="text-xs font-medium text-fg-70">一键导入</p>
          <p className="text-xs text-fg-45">{hint}</p>
        </div>
      ) : (
        <p className="text-xs text-fg-45">{hint}</p>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {buildImportLinks(link, name).map((item) => (
          <Button key={item.id} asChild variant="secondary" size="sm">
            <a href={item.href}>{item.label}</a>
          </Button>
        ))}
      </div>
      <p className="text-2xs leading-relaxed text-fg-45">
        微信 / QQ 等应用内浏览器会拦截自定义 scheme，拉不起来时改用「复制链接」。
      </p>
      <ShareLinkCopyRow
        link={link}
        format="v2rayn"
        label="v2rayN 内部格式订阅链接"
        description="字段更全：端口跳跃间隔、上下行带宽、证书指纹都会一起导入（仅 v2rayN 认这个格式）。粘到 v2rayN 的「从剪贴板导入分享链接」只是登记订阅，还要点「订阅分组 → 更新全部订阅」才会拉出节点。"
      />
      <ShareLinkCopyRow
        link={link}
        label="Base64 订阅链接"
        description="一行一个标准分享链接，v2rayNG / Shadowrocket 等只认分享链接的客户端用它；端口跳跃间隔与上下行带宽不在标准链接里。"
      />
      {/*
        「节点排序」只决定输出顺序，决定不了客户端列表：v2rayN 是两趟导入（先标准链接、
        再 v2rayn:// 内部格式），且更新订阅时不会重排已有条目。与其让用户以为排序失效，
        不如把这条限制写在拿链接的地方（方案 c，不为此改造输出格式）。
      */}
      <p className="text-2xs leading-relaxed text-fg-45">
        客户端里的节点顺序由客户端自己决定：v2rayN 先导入标准分享链接、再导入内部格式节点，
        更新订阅也不会重排已有条目，因此可能与「节点管理」里的顺序不一致；YAML 订阅仍按节点列表顺序输出。
      </p>
    </div>
  );
}

/** AGE_ONLY 模式下的说明：此时普通链接、短链与一键导入均已禁用 */
export function AgeOnlyNotice() {
  return (
    <p className="flex items-start gap-1.5 rounded-xl border border-ink/10 bg-ink/5 px-3 py-2 text-xs text-fg-60">
      <Icon icon={Lock} size="sm" className="mt-px shrink-0" />
      <span>当前实例只输出 age 密文：普通订阅链接与短链已禁用，请使用独立 age 加密链接下载后用私钥解密导入。</span>
    </p>
  );
}

/** AGE_RECIPIENT 配错时的提示 */
export function AgeMisconfiguredNotice() {
  return (
    <InlineNote icon={<Icon icon={ShieldAlert} size="sm" />}>
      AGE_RECIPIENT 配置无效，age 加密通道已关闭；请检查 Worker 上的 age 公钥。
    </InlineNote>
  );
}

export type AgeSectionProps = {
  link: string;
  age: AgeCapabilities;
  /** 加密链接刚复制成功 */
  copied?: boolean;
  onCopy?: () => void;
};

/** age 加密链接区块：链接 + 复制 + 公钥指纹 + 解密说明 */
export function AgeSection({ link, age, copied = false, onCopy }: AgeSectionProps) {
  return (
    <div className="space-y-2 rounded-xl border border-ink/10 bg-ink/5 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-fg-70">age 加密订阅</p>
        <Button type="button" variant="secondary" size="sm" onClick={onCopy}>
          {copied ? (
            <Icon icon={Check} className="animate-icon-pop text-success-note-fg" />
          ) : (
            <Icon icon={Copy} />
          )}
          {copied ? "已复制" : "复制加密链接"}
        </Button>
      </div>
      <p className="select-all break-all rounded-lg border border-ink/10 bg-surface px-2 py-1 font-mono text-2xs leading-relaxed text-fg-60">
        {buildAgeLinks(link).binary}
      </p>
      <p className="text-2xs leading-relaxed text-fg-45">
        公钥{" "}
        {age.recipients
          .map((recipient) => `${recipient.slice(0, 12)}…${recipient.slice(-4)}`)
          .join("、")}
        ，下载后执行 <code>age -d -i key.txt</code> 解密即可导入。
      </p>
    </div>
  );
}

/**
 * 还没配公钥时的引导：说明还差什么，并直接给部署文档地址。
 * 「点开 age 加密按钮 → 弹窗里看到文档入口」就是靠这个组件。
 */
export function AgeSetupHint() {
  return (
    <div className="space-y-2 rounded-xl border border-ink/10 bg-ink/5 px-3 py-2.5">
      <p className="text-xs leading-relaxed text-fg-60">
        这台 Worker 还没配置 age 公钥，所以暂时只能输出明文 YAML。
      </p>
      <p className="text-xs leading-relaxed text-fg-45">
        在环境变量里设置 <code className="font-mono">AGE_RECIPIENT=age1…</code> 即可开启加密输出，
        私钥由你自己在本机生成与保管。
      </p>
      <Button asChild variant="secondary" size="sm">
        <a href={AGE_ENCRYPTION_DOC_URL} target="_blank" rel="noreferrer noopener">
          <Icon icon={BookOpen} />
          查看部署与使用文档
        </a>
      </Button>
    </div>
  );
}

/**
 * 只认分享链接的客户端（v2rayN / v2rayNG 等）必须拿 B64 输出：
 * 它们按 `ss://` / `vmess://` 前缀分派解析器，Clash YAML 会被当成无效订阅。
 *
 * `format="v2rayn"` 是同一个正文的加强版：能无损表达的节点写成 v2rayN 内部链接
 * （`v2rayn://`），端口跳跃间隔、上下行带宽这些标准分享链接装不下的字段也能带过去。
 */
function ShareLinkCopyRow({
  link,
  label,
  description,
  format = "b64",
}: {
  link: string;
  label: string;
  description: string;
  format?: "b64" | "v2rayn";
}) {
  const { toast } = useToast();
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    const target = format === "v2rayn" ? buildV2rayNInnerUrl(link) : buildShareLinkUrl(link);
    const ok = await copyTextToClipboard(target);
    if (!ok) {
      toast({
        variant: "warning",
        title: "复制失败",
        description: `请手动在订阅链接后加上 ?format=${format}。`,
      });
      return;
    }
    setCopied(true);
  };

  return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-ink/10 bg-ink/5 px-3 py-2">
      <div className="min-w-0 space-y-0.5">
        <p className="text-xs font-medium text-fg-70">{label}</p>
        <p className="text-2xs leading-relaxed text-fg-45">{description}</p>
      </div>
      <Button type="button" variant="secondary" size="sm" onClick={handleCopy} className="shrink-0">
        {copied ? (
          <Icon icon={Check} className="animate-icon-pop text-success-note-fg" />
        ) : (
          <Icon icon={Copy} />
        )}
        {copied ? "已复制" : "复制"}
      </Button>
    </div>
  );
}
