"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@subboost/ui/lib/utils";

export type ActionMenuContextValue = {
  close: (restoreFocus?: boolean) => void;
};

const ActionMenuContext = React.createContext<ActionMenuContextValue | null>(null);

export function useActionMenu(): ActionMenuContextValue | null {
  return React.useContext(ActionMenuContext);
}

export type ActionMenuProps = {
  /** 触发按钮的渲染函数，接收展开状态与点击切换回调 */
  trigger: (props: {
    ref: React.RefObject<HTMLButtonElement | null>;
    open: boolean;
    menuId: string;
    onClick: () => void;
  }) => React.ReactNode;
  /** 菜单区域的无障碍标签 */
  label: string;
  /** 面板最小宽度类，默认 min-w-[12rem] */
  panelClassName?: string;
  /** 菜单内容（ActionMenuItem / ActionMenuSeparator 或自定义节点） */
  children: React.ReactNode;
};

/**
 * 通用浮层菜单：基于 Portal 渲染，自动根据视口空间决定向上或向下展开，
 * 支持方向键、Home/End、Escape 导航与焦点还原。
 */
export function ActionMenu({
  trigger,
  label,
  panelClassName,
  children,
}: ActionMenuProps) {
  const [open, setOpen] = React.useState(false);
  const [coords, setCoords] = React.useState<{ right: number; top?: number; bottom?: number } | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const menuId = React.useId();

  const close = React.useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const toggle = React.useCallback(() => {
    if (open) {
      close();
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect && typeof window !== "undefined") {
      const right = Math.max(8, window.innerWidth - rect.right);
      const flipUp = window.innerHeight - rect.bottom < 260 && rect.top > 260;
      setCoords(
        flipUp
          ? { right, bottom: window.innerHeight - rect.top + 6 }
          : { right, top: rect.bottom + 6 }
      );
    } else {
      setCoords({ right: 8, top: 8 });
    }
    setOpen(true);
  }, [open, close]);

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
    const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
  }, [open]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"]):not(:disabled)') ?? []
    );
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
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

  const ctxValue = React.useMemo<ActionMenuContextValue>(() => ({ close }), [close]);

  return (
    <>
      {trigger({ ref: triggerRef, open, menuId, onClick: toggle })}
      {open && coords && typeof document !== "undefined"
        ? createPortal(
            <ActionMenuContext.Provider value={ctxValue}>
              <div
                ref={menuRef}
                id={menuId}
                role="menu"
                aria-label={label}
                tabIndex={-1}
                onKeyDown={handleMenuKeyDown}
                style={{
                  right: `${coords.right}px`,
                  ...(coords.top !== undefined ? { top: `${coords.top}px` } : {}),
                  ...(coords.bottom !== undefined ? { bottom: `${coords.bottom}px` } : {}),
                }}
                className={cn(
                  "fixed z-50 min-w-[12rem] animate-menu-in rounded-xl border border-ink/10 bg-surface-raised p-1 text-fg shadow-(--popover-shadow)",
                  panelClassName
                )}
              >
                {children}
              </div>
            </ActionMenuContext.Provider>,
            document.body
          )
        : null}
    </>
  );
}

export type ActionMenuItemProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  tone?: "default" | "danger";
  /** 点击后是否自动关闭菜单，默认 true */
  closeOnSelect?: boolean;
  onSelect?: () => void;
};

export function ActionMenuItem({
  tone = "default",
  closeOnSelect = true,
  onSelect,
  className,
  children,
  disabled,
  ...props
}: ActionMenuItemProps) {
  const ctx = useActionMenu();
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        if (closeOnSelect) ctx?.close();
        onSelect?.();
      }}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors duration-150 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45 sm:py-1.5",
        tone === "danger"
          ? "text-danger-note-fg hover:bg-danger-note-bg focus-visible:bg-danger-note-bg"
          : "text-fg-80 hover:bg-ink/5 hover:text-fg focus-visible:bg-ink/10 focus-visible:text-fg",
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function ActionMenuSeparator({ className }: { className?: string }) {
  return <div role="separator" className={cn("my-1 h-px bg-ink/10", className)} />;
}
