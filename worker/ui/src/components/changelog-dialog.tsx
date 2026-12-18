import * as React from "react";
import { ExternalLink, History } from "lucide-react";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@subboost/ui/components/ui/dialog";
import { Icon } from "@subboost/ui/components/ui/icon";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { cn } from "@subboost/ui/lib/utils";
import { CHANGELOG, changelogReleaseUrl, type ChangelogEntry } from "../lib/changelog";
import { REPOSITORY_RELEASES_URL } from "../lib/docs-links";

/**
 * 更新日志弹窗，以及页头那个只带图标的入口。
 *
 * 它是「看一眼就走」的信息，不占导航位、也不该为它单独留一个页面，
 * 所以入口缩成刷新右侧的一个图标，点开是弹窗：看完按 Esc 或点遮罩就回到原来的页面，
 * 不会打断正在编辑的表单。
 *
 * 数据来自 `lib/changelog.ts` 的静态条目（原因写在那里）：因此弹窗没有加载态、
 * 没有失败态，也不需要请求 `/api/*`——离线与演示构建里看到的都是同一份内容。
 * 唯一需要动态知道的是「当前运行的版本」，由页头把 `/api/state` 的 `app.version` 传进来，
 * 用来在列表里标出用户此刻在跑的版本。
 */

export type ChangelogContentProps = {
  /** 当前运行的版本号；为空时不标「当前版本」 */
  currentVersion?: string;
};

/**
 * 行内标记：条目里只用到 `反引号` 这一种写法（变量名、组名、开关名）。
 * 拆出来渲染成等宽小标，比渲染 Markdown 轻得多，也不必为此引入依赖。
 */
function renderInline(text: string): React.ReactNode[] {
  return text
    .split(/(`[^`]+`)/u)
    .filter((part) => part !== "")
    .map((part, index) =>
      part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
        <code
          key={index}
          className="rounded bg-ink/10 px-1 py-0.5 font-mono text-2xs text-fg-70"
        >
          {part.slice(1, -1)}
        </code>
      ) : (
        <React.Fragment key={index}>{part}</React.Fragment>
      )
    );
}

function EntryCard({ entry, isCurrent }: { entry: ChangelogEntry; isCurrent: boolean }) {
  return (
    <li className="rounded-xl border border-card-border bg-ink/[0.03] p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-semibold tabular-nums text-fg">v{entry.version}</span>
        {isCurrent ? <Badge>当前版本</Badge> : null}
        <span className="text-2xs tabular-nums text-fg-45">{entry.date}</span>
        <a
          href={changelogReleaseUrl(entry.version)}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={`在 GitHub 上打开 v${entry.version} 的发布页`}
          className="ml-auto inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-2xs text-fg-45 transition-colors hover:bg-ink/5 hover:text-fg-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          发布页
          <Icon icon={ExternalLink} size="xs" />
        </a>
      </div>

      <p className="mt-1.5 text-sm leading-relaxed text-fg-80">{entry.title}</p>

      <div className="mt-3 space-y-3">
        {entry.sections.map((section) => (
          <div key={section.label}>
            <p
              className={cn(
                "text-2xs font-medium",
                section.label === "升级注意" ? "text-warning-note-fg" : "text-fg-45"
              )}
            >
              {section.label}
            </p>
            <ul className="mt-1.5 space-y-1">
              {section.items.map((item, index) => (
                <li key={index} className="flex gap-1.5 text-xs leading-relaxed text-fg-60">
                  <span
                    aria-hidden="true"
                    className="mt-1.5 size-1 shrink-0 rounded-full bg-ink/20"
                  />
                  <span className="min-w-0 break-words">{renderInline(item)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </li>
  );
}

/**
 * 与弹窗壳解耦的内容：只出列表与出口链接。
 *
 * 标题与描述留给弹窗壳——Radix 的 `DialogTitle` / `DialogDescription` 必须在 `Dialog`
 * 内部才能挂上无障碍关联，写在内容里就没法单独渲染，也没法被别的容器复用。
 */
export function ChangelogContent({ currentVersion }: ChangelogContentProps) {
  return (
    <>
      <ol className="space-y-3">
        {CHANGELOG.map((entry) => (
          <EntryCard
            key={entry.version}
            entry={entry}
            isCurrent={currentVersion !== undefined && entry.version === currentVersion}
          />
        ))}
      </ol>
      <DialogFooter>
        <Button variant="secondary" size="sm" asChild className="w-full sm:w-auto">
          <a href={REPOSITORY_RELEASES_URL} target="_blank" rel="noreferrer noopener">
            <Icon icon={ExternalLink} />
            GitHub 发布记录
          </a>
        </Button>
      </DialogFooter>
    </>
  );
}

export type ChangelogDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentVersion?: string;
};

/** 受控更新日志弹窗：供全局系统菜单等入口复用 */
export function ChangelogDialog({ open, onOpenChange, currentVersion }: ChangelogDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader className="pr-8">
          <DialogTitle>更新日志</DialogTitle>
          <DialogDescription>
            只记录用户可见的改动；更早的版本见 GitHub 发布记录。
          </DialogDescription>
        </DialogHeader>
        <ChangelogContent currentVersion={currentVersion} />
      </DialogContent>
    </Dialog>
  );
}

export type ChangelogDialogButtonProps = {
  currentVersion?: string;
};

/** 独立的更新日志图标入口 */
export function ChangelogDialogButton({ currentVersion }: ChangelogDialogButtonProps) {
  const [open, setOpen] = React.useState(false);

  return (
    <>
      <IconButton
        label="更新日志"
        variant="ghost"
        onClick={() => setOpen(true)}
        className="min-h-9 min-w-9"
      >
        <Icon icon={History} />
      </IconButton>
      <ChangelogDialog open={open} onOpenChange={setOpen} currentVersion={currentVersion} />
    </>
  );
}
