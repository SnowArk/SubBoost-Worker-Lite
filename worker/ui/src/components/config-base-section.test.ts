// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { ConfirmDialogHost } from "@subboost/ui/components/ui/confirm-dialog";
import { ConfigBaseSection, type ConfigBaseSectionProps } from "./config-base-section";

function renderBaseSection(overrides: Partial<ConfigBaseSectionProps> = {}) {
  const props: ConfigBaseSectionProps = {
    config: { ...(buildDefaultUserConfig("standard") as unknown as Record<string, unknown>), ruleMode: "clash-meta" },
    onChange: vi.fn(),
    ...overrides,
  };
  const result = render(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(ConfigBaseSection, props),
      React.createElement(ConfirmDialogHost)
    )
  );
  return { ...result, onChange: props.onChange as ReturnType<typeof vi.fn> };
}

afterEach(() => {
  cleanup();
});

describe("ConfigBaseSection", () => {
  it("edits mixedPort and allowLan when custom YAML is empty", () => {
    const { onChange } = renderBaseSection();

    expect(screen.getByText("自动生成中")).toBeTruthy();
    const portInput = screen.getByLabelText("混合端口") as HTMLInputElement;
    expect(portInput.value).toBe("7897");
    expect(portInput.disabled).toBe(false);

    fireEvent.change(portInput, { target: { value: "99999" } });
    expect(screen.getByText("混合端口需为 1–65535 的整数")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.blur(portInput);
    expect(portInput.value).toBe("7897");

    fireEvent.change(portInput, { target: { value: "8888" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ mixedPort: 8888 }));

    fireEvent.click(screen.getByRole("switch", { name: "允许局域网连接（allow-lan）" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ allowLan: false }));
  });

  it("fills default YAML template and disables basic controls when custom YAML is active", async () => {
    const { onChange } = renderBaseSection({
      config: {
        ...(buildDefaultUserConfig("standard") as unknown as Record<string, unknown>),
        mixedPort: 7899,
        allowLan: false,
        ruleMode: "clash-meta",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "填入默认模板" }));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    const filled = onChange.mock.calls[0][0] as Record<string, unknown>;
    expect(typeof filled.dnsYaml).toBe("string");
    expect(filled.dnsYaml as string).toContain("mixed-port: 7899");
    expect(filled.dnsYaml as string).toContain("allow-lan: false");
    expect(filled.dnsYaml as string).toContain("dns:");

    cleanup();
    const customRender = renderBaseSection({ config: filled });
    expect(customRender.container.textContent).toContain("自定义 YAML 接管中");
    expect((screen.getByLabelText("混合端口") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("switch", { name: "允许局域网连接（allow-lan）" }) as HTMLButtonElement).disabled).toBe(
      true
    );

    fireEvent.click(screen.getByRole("button", { name: "清空并恢复自动生成" }));
    expect(customRender.onChange).toHaveBeenCalledWith(expect.objectContaining({ dnsYaml: "" }));
  });

  it("asks confirmation before overwriting non-empty custom YAML with template", async () => {
    const { onChange } = renderBaseSection({
      config: {
        ...(buildDefaultUserConfig("standard") as unknown as Record<string, unknown>),
        dnsYaml: "mixed-port: 7890\ntun:\n  enable: true\n",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "填入默认模板" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("覆盖当前自定义 YAML？")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "填入模板" }));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
  });

  it("shows immediate validation errors for invalid base YAML", () => {
    renderBaseSection({
      config: {
        ...(buildDefaultUserConfig("standard") as unknown as Record<string, unknown>),
        dnsYaml: "proxies: []",
      },
    });

    expect(screen.getByRole("alert").textContent).toContain("proxies");
    expect(screen.getByLabelText("基础和 DNS 配置 YAML").getAttribute("aria-invalid")).toBe("true");
  });
});
