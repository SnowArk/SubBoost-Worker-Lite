"use client";

import * as React from "react";
import * as ToastPrimitives from "@radix-ui/react-toast";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { Icon } from "@subboost/ui/components/ui/icon";
import { zeroRightClassName } from "react-remove-scroll-bar";
import { cn } from "@subboost/ui/lib/utils";

const ToastProvider = ToastPrimitives.Provider;

const ToastViewport = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Viewport>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Viewport>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Viewport
    ref={ref}
    className={cn(
      // 移动端贴顶单列铺满宽度（顶部已有页头，top-16 会被安全区顶飞），桌面回到底部右侧
      // pointer-events-none 必须留在视口上：视口是一整块 fixed 区域（含 padding 与卡片间距），
      // 有 Toast 时整块都会参与命中测试，把下方的点击吃掉 —— 生成配置页的保存条正好落在这一带。
      // 卡片自己带 pointer-events-auto，拖动关闭与卡片内按钮不受影响。
      "pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-[100] flex max-h-screen w-full flex-col gap-2 px-3 sm:inset-x-auto sm:bottom-0 sm:right-0 sm:top-auto sm:gap-0 sm:p-4 sm:flex-col md:max-w-[420px]",
      zeroRightClassName,
      className
    )}
    data-toast-viewport=""
    {...props}
  />
));
ToastViewport.displayName = ToastPrimitives.Viewport.displayName;

type ToastVariant = "default" | "info" | "success" | "warning" | "destructive";

const Toast = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Root> & {
    variant?: ToastVariant;
  }
>(({ className, variant = "default", ...props }, ref) => (
  <ToastPrimitives.Root
    ref={ref}
    className={cn(
      // 面板底色是不透明的（--surface 在明暗主题下都没有 alpha），
      // 不要叠 backdrop-blur：看不出效果，却要在进出场每帧对整块背景做一次模糊。
      // 也不要用 transition-all：它会把 shadow / 模糊 / 布局属性一起纳入过渡。
      "toast-swipe group pointer-events-auto relative flex w-full items-start gap-3 overflow-hidden rounded-xl border border-card-border bg-surface p-3.5 shadow-(--popover-shadow) transition-colors sm:p-4",
      "data-[state=open]:animate-toast-in data-[state=closed]:animate-toast-out",
      "data-[swipe=end]:animate-toast-out",
      "after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:origin-left after:content-['']",
      "after:animate-toast-progress after:bg-current after:opacity-30 group-hover:after:[animation-play-state:paused]",
      variant === "info" && "border-sky-500/30",
      variant === "success" && "border-success-note-border",
      variant === "warning" && "border-warning-note-border",
      variant === "destructive" && "border-danger-note-border",
      className
    )}
    {...props}
  />
));
Toast.displayName = ToastPrimitives.Root.displayName;

const ToastAction = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Action>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Action>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Action
    ref={ref}
    className={cn(
      "inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-ink/10 bg-ink/5 px-3 text-sm font-medium text-fg-80 transition-colors hover:bg-ink/10 hover:text-fg focus:outline-none focus:ring-2 focus:ring-focus-ring disabled:pointer-events-none disabled:opacity-50",
      className
    )}
    {...props}
  />
));
ToastAction.displayName = ToastPrimitives.Action.displayName;

const ToastClose = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Close>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Close>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Close
    ref={ref}
    className={cn(
      "absolute right-2 top-2 rounded-lg p-1 text-fg-45 opacity-0 transition-opacity hover:bg-ink/5 hover:text-fg focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-focus-ring group-hover:opacity-100",
      className
    )}
    toast-close=""
    {...props}
  >
    <Icon icon={X} size="md" />
  </ToastPrimitives.Close>
));
ToastClose.displayName = ToastPrimitives.Close.displayName;

const ToastTitle = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Title>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Title>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Title
    ref={ref}
    className={cn("text-sm font-semibold text-fg", className)}
    {...props}
  />
));
ToastTitle.displayName = ToastPrimitives.Title.displayName;

const ToastDescription = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Description>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Description>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Description
    ref={ref}
    className={cn("text-sm text-fg-60 whitespace-pre-wrap", className)}
    {...props}
  />
));
ToastDescription.displayName = ToastPrimitives.Description.displayName;

type ToastProps = React.ComponentPropsWithoutRef<typeof Toast>;
type ToastActionElement = React.ReactElement<typeof ToastAction>;

export {
  type ToastProps,
  type ToastActionElement,
  ToastProvider,
  ToastViewport,
  Toast,
  ToastTitle,
  ToastDescription,
  ToastClose,
  ToastAction,
};

// Toast hook and Toaster component
const TOAST_LIMIT = 5;
const TOAST_REMOVE_DELAY = 5000;
const TOAST_DURATION = 15000;

type ToasterToast = ToastProps & {
  id: string;
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastActionElement;
};

let count = 0;

function genId() {
  count = (count + 1) % Number.MAX_SAFE_INTEGER;
  return count.toString();
}

function getToastIcon(variant: ToastVariant) {
  switch (variant) {
    case "success":
      return <Icon icon={CircleCheck} size="md" className="text-success-note-fg" />;
    case "warning":
      return <Icon icon={TriangleAlert} size="md" className="text-warning-note-fg" />;
    case "info":
      return <Icon icon={Info} size="md" className="text-sky-400" />;
    case "destructive":
      return <Icon icon={CircleAlert} size="md" className="text-danger-note-fg" />;
    default:
      return null;
  }
}

type State = {
  toasts: ToasterToast[];
};

const toastTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

const addToRemoveQueue = (toastId: string) => {
  if (toastTimeouts.has(toastId)) return;

  const timeout = setTimeout(() => {
    toastTimeouts.delete(toastId);
    dispatch({ type: "REMOVE_TOAST", toastId });
  }, TOAST_REMOVE_DELAY);

  toastTimeouts.set(toastId, timeout);
};

type Action =
  | { type: "ADD_TOAST"; toast: ToasterToast }
  | { type: "UPDATE_TOAST"; toast: Partial<ToasterToast> }
  | { type: "DISMISS_TOAST"; toastId?: string }
  | { type: "REMOVE_TOAST"; toastId?: string };

const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case "ADD_TOAST":
      return {
        ...state,
        toasts: [action.toast, ...state.toasts].slice(0, TOAST_LIMIT),
      };
    case "UPDATE_TOAST":
      return {
        ...state,
        toasts: state.toasts.map((t) =>
          t.id === action.toast.id ? { ...t, ...action.toast } : t
        ),
      };
    case "DISMISS_TOAST": {
      const { toastId } = action;
      if (toastId) {
        addToRemoveQueue(toastId);
      } else {
        state.toasts.forEach((toast) => addToRemoveQueue(toast.id));
      }
      return {
        ...state,
        toasts: state.toasts.map((t) =>
          t.id === toastId || toastId === undefined ? { ...t, open: false } : t
        ),
      };
    }
    case "REMOVE_TOAST":
      if (action.toastId === undefined) return { ...state, toasts: [] };
      return {
        ...state,
        toasts: state.toasts.filter((t) => t.id !== action.toastId),
      };
  }
};

const listeners: Array<(state: State) => void> = [];
let memoryState: State = { toasts: [] };

function dispatch(action: Action) {
  memoryState = reducer(memoryState, action);
  listeners.forEach((listener) => listener(memoryState));
}

function toast({
  ...props
}: Omit<ToasterToast, "id">) {
  const id = genId();
  dispatch({
    type: "ADD_TOAST",
    toast: { ...props, id, open: true },
  });
  return {
    id,
    dismiss: () => dispatch({ type: "DISMISS_TOAST", toastId: id }),
    update: (props: ToasterToast) =>
      dispatch({ type: "UPDATE_TOAST", toast: { ...props, id } }),
  };
}

function useToast() {
  const [state, setState] = React.useState<State>(memoryState);

  React.useEffect(() => {
    listeners.push(setState);
    return () => {
      const index = listeners.indexOf(setState);
      if (index > -1) listeners.splice(index, 1);
    };
  }, []);

  return {
    ...state,
    toast,
    dismiss: (toastId?: string) => dispatch({ type: "DISMISS_TOAST", toastId }),
  };
}

function Toaster() {
  const { toasts } = useToast();

  return (
    <ToastProvider duration={TOAST_DURATION}>
      {toasts.map(function ({
        id,
        title,
        description,
        action,
        variant = "default",
        onOpenChange,
        ...props
      }) {
        const icon = getToastIcon(variant);
        return (
          <Toast
            key={id}
            variant={variant}
            {...props}
            onOpenChange={(open) => {
              onOpenChange?.(open);
              if (!open) dispatch({ type: "DISMISS_TOAST", toastId: id });
            }}
          >
            <div className="flex flex-1 items-start gap-3 pr-8">
              {icon && <div className="mt-0.5 shrink-0">{icon}</div>}
              <div className="grid gap-1">
                {title && <ToastTitle>{title}</ToastTitle>}
                {description && (
                  <ToastDescription>{description}</ToastDescription>
                )}
              </div>
            </div>
            {action}
            <ToastClose />
          </Toast>
        );
      })}
      <ToastViewport />
    </ToastProvider>
  );
}

export { useToast, toast, Toaster };

