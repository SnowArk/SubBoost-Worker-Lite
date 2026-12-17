"use client";

import * as React from "react";
import { motion } from "motion/react";
import { cn } from "@subboost/ui/lib/utils";
import { PILL_TRANSITION } from "@subboost/ui/motion/tokens";

export type SegmentedOption = {
  id: string;
  label: string;
  icon?: React.ReactNode;
  /** 右侧小徽标，例如数量提示 */
  badge?: string | number;
  /** 悬停提示：标签被 max-w 截断时用来补全整段文字 */
  title?: string;
};

export type SegmentedControlProps = {
  options: SegmentedOption[];
  activeId: string;
  onSelect: (id: string) => void;
  /** 无障碍名称，必填：控件本身是 tablist，需要能被朗读 */
  label: string;
  /**
   * 滑块共享布局的命名空间。同一页面上出现多个分段控件时必须各不相同，
   * 否则滑块会跨控件飞来飞去。
   */
  layoutGroupId: string;
  className?: string;
  optionClassName?: string;
};

/**
 * macOS / iOS 风格的分段选择器。
 *
 * 高亮块用 Motion 的 `layoutId` 做共享布局：切换时由 Motion 自己测量起止位置并插值，
 * 不需要手写 offsetLeft / getBoundingClientRect，也就不会出现测量与布局不同步的错位。
 */
export function SegmentedControl({
  options,
  activeId,
  onSelect,
  label,
  layoutGroupId,
  className,
  optionClassName,
}: SegmentedControlProps) {
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = options.findIndex((option) => option.id === activeId);
  // 当前项是唯一 Tab 落点；activeId 不在选项里时退回第一项，避免整组不可达
  const tabbableIndex = activeIndex >= 0 ? activeIndex : 0;

  /** roving tabIndex：左右方向键在选项间移动选中项并同步焦点（Home/End 到两端） */
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (options.length === 0) return;
    const from = activeIndex >= 0 ? activeIndex : 0;
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (from + 1) % options.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (from - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    onSelect(options[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className={cn(
        "inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-2xl border border-seg-track-border bg-seg-track p-1.5 shadow-(--seg-track-shadow) [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className
      )}
    >
      {options.map((option, index) => {
        const active = option.id === activeId;
        return (
          <button
            key={option.id}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            aria-current={active ? "page" : undefined}
            tabIndex={index === tabbableIndex ? 0 : -1}
            title={option.title}
            onClick={() => onSelect(option.id)}
            className={cn(
              "relative flex shrink-0 items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors duration-200",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
              // 选中项用配套前景令牌：深色白字、浅色是同色系深蓝，
              // 比统一写 text-fg 更贴合蓝紫胶囊的色相
              active ? "text-seg-active-fg" : "text-fg-60 hover:text-fg-80",
              optionClassName
            )}
          >
            {active ? (
              <motion.span
                aria-hidden="true"
                layoutId={`${layoutGroupId}-active-pill`}
                className="absolute inset-0 rounded-xl border border-seg-active-border bg-seg-active shadow-(--seg-active-shadow)"
                transition={PILL_TRANSITION}
              />
            ) : null}
            <span className="relative z-10 flex min-w-0 items-center gap-2 whitespace-nowrap">
              {option.icon ? (
                <span aria-hidden="true" className="flex h-4 w-4 items-center justify-center">
                  {option.icon}
                </span>
              ) : null}
              <span className="truncate">{option.label}</span>
              {option.badge === undefined || option.badge === "" ? null : (
                <span className="rounded-full bg-ink/10 px-1.5 text-2xs leading-4 tabular-nums text-fg-60">
                  {option.badge}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
