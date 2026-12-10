import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

type CapturedToastRootProps = React.HTMLAttributes<HTMLElement> & {
  onOpenChange?: (open: boolean) => void;
};

const primitiveCaptures = vi.hoisted(() => ({
  roots: [] as CapturedToastRootProps[],
}));

vi.mock("@radix-ui/react-toast", async () => {
  const React = await import("react");

  const createPrimitive = (
    tag: keyof React.JSX.IntrinsicElements,
    displayName: string,
    capture?: (props: React.HTMLAttributes<HTMLElement> & { altText?: string }) => void,
  ) => {
    const Component = React.forwardRef<
      HTMLElement,
      React.HTMLAttributes<HTMLElement> & { altText?: string }
    >(
      ({ children, altText: _altText, ...props }, ref) => {
        capture?.(props);
        return React.createElement(tag, { ...props, ref }, children);
      }
    );
    Component.displayName = displayName;
    return Component;
  };

  return {
    Provider: createPrimitive("div", "ToastProvider"),
    Viewport: createPrimitive("div", "ToastViewport"),
    Root: createPrimitive("div", "ToastRoot", (props) => primitiveCaptures.roots.push(props as CapturedToastRootProps)),
    Action: createPrimitive("button", "ToastAction"),
    Close: createPrimitive("button", "ToastClose"),
    Title: createPrimitive("div", "ToastTitle"),
    Description: createPrimitive("div", "ToastDescription"),
  };
});

async function loadToasterModule() {
  vi.resetModules();
  return import("./toaster");
}

describe("toaster primitives", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllTimers();
    primitiveCaptures.roots = [];
  });

  it("renders primitive wrappers with merged classes and close attributes", async () => {
    const {
      ToastProvider,
      ToastViewport,
      Toast,
      ToastTitle,
      ToastDescription,
      ToastClose,
      ToastAction,
    } = await loadToasterModule();

    const html = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          Toast,
          { variant: "warning", className: "toast-extra" },
          React.createElement(ToastTitle, { className: "title-extra" }, "Title"),
          React.createElement(ToastDescription, { className: "description-extra" }, "Description"),
          React.createElement(ToastAction, { className: "action-extra", altText: "Retry" }, "Retry"),
          React.createElement(ToastClose, { className: "close-extra" })
        ),
        React.createElement(ToastViewport, { className: "viewport-extra" })
      )
    );

    expect(html).toContain("toast-extra");
    expect(html).toContain("border-warning-note-border");
    expect(html).toContain("title-extra");
    expect(html).toContain("description-extra");
    expect(html).toContain("action-extra");
    expect(html).toContain("close-extra");
    expect(html).toContain('toast-close=""');
    expect(html).toContain("viewport-extra");
  });

  it("视口不吃点击，卡片自己接管命中", async () => {
    const { ToastProvider, ToastViewport, Toast, ToastTitle } = await loadToasterModule();

    const html = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(Toast, null, React.createElement(ToastTitle, null, "Title")),
        React.createElement(ToastViewport)
      )
    );

    // 视口是一整块 fixed 区域（含 padding 与卡片间距）：漏掉 pointer-events-none 时，
    // 只要屏上有 Toast，它覆盖到的地方就点不动 —— 生成配置页的保存条正好落在右下角。
    const viewportClass = html.match(/class="([^"]*)"[^>]*data-toast-viewport=""/u)?.[1] ?? "";
    expect(viewportClass).toContain("pointer-events-none");
    // 卡片必须自己恢复命中，否则关不掉也拖不动
    expect(html).toMatch(/class="toast-swipe[^"]*pointer-events-auto/u);
  });

  it("adds, limits, updates, dismisses, and renders queued toasts", async () => {
    vi.useFakeTimers();
    const { toast, Toaster } = await loadToasterModule();

    toast({ title: "Oldest", variant: "default" });
    toast({ title: "Success", variant: "success" });
    toast({ title: "Warning", variant: "warning" });
    toast({ title: "Info", description: "Details", variant: "info" });
    const destructive = toast({ title: "Before update", variant: "destructive" });
    const latest = toast({ title: "Latest", variant: "success" });
    const onOpenChange = vi.fn();

    destructive.update({
      id: "ignored-by-update",
      title: "Updated",
      description: "Changed details",
      variant: "destructive",
      open: true,
    });
    latest.dismiss();
    latest.dismiss();
    toast({ title: "Default visible" });
    toast({ title: "Closable", variant: "warning", onOpenChange });

    primitiveCaptures.roots = [];
    let html = renderToStaticMarkup(React.createElement(Toaster));
    expect(html).not.toContain("Oldest");
    expect(html).toContain("Default visible");
    expect(html).toContain("Closable");
    expect(html).toContain("Updated");
    expect(html).toContain("Changed details");
    expect(html).toContain("Latest");
    expect(html).toContain("text-danger-note-fg");
    expect(html).toContain("text-success-note-fg");
    expect(html).toContain("text-warning-note-fg");
    expect(html).toContain("text-sky-400");

    primitiveCaptures.roots[0]?.onOpenChange?.(true);
    primitiveCaptures.roots[0]?.onOpenChange?.(false);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    vi.advanceTimersByTime(5000);
    html = renderToStaticMarkup(React.createElement(Toaster));
    expect(html).not.toContain("Closable");
    expect(html).toContain("Updated");
  });
});

describe("toast 视口与底部保存条", () => {
  const globalsCss = readFileSync(join(__dirname, "../../styles/globals.css"), "utf8");

  it("有保存条时把视口抬到它上面，不盖住「保存」按钮", () => {
    const rule = globalsCss.match(
      /body:has\(\[data-config-save-bar="true"\]\)\s*\[data-toast-viewport\]\s*\{([^}]*)\}/u
    );
    expect(rule).not.toBeNull();
    // 保存条自身约 3.5rem 高，还要让开它自己的 pb-4：抬 5rem 才留得下间距
    expect(rule![1]).toMatch(/bottom:\s*5rem/u);
  });
});
