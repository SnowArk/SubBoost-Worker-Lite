// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { NodeNameFilterConfig } from "@subboost/core/subscription/node-name-filter";
import type { NodeSummary } from "../lib/types";
import { SourceNodeFilterEditor } from "./source-node-filter-editor";

const SAMPLE_NODES: NodeSummary[] = [
  { key: "k1", name: "[花云] Traffic: 46 GB", originName: "Traffic: 46 GB", type: "ss", renamed: true },
  { key: "k2", name: "[花云] Expire: 2026-12-31", originName: "Expire: 2026-12-31", type: "ss", renamed: true },
  { key: "k3", name: "[花云] 🇭🇰 香港实验性", originName: "🇭🇰 香港实验性", type: "ss", renamed: true },
];

function Harness({ initial }: { initial?: NodeNameFilterConfig }) {
  const [value, setValue] = React.useState<NodeNameFilterConfig>(
    initial ?? { enabled: false, excludeRegexes: [] }
  );
  return React.createElement(SourceNodeFilterEditor, {
    value,
    onChange: setValue,
    nodes: SAMPLE_NODES,
  });
}

afterEach(() => {
  cleanup();
});

describe("SourceNodeFilterEditor", () => {
  it("applies common preset rules and previews excluded nodes", () => {
    render(React.createElement(Harness));
    expect(screen.queryByLabelText("排除正则")).toBeNull();

    fireEvent.click(screen.getByRole("switch", { name: "启用源级节点筛选" }));
    expect(screen.getByLabelText("排除正则")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "填入常见状态提示规则" }));
    expect(screen.getByText("当前匹配：保留 1 / 3 个节点（过滤 2 个）")).toBeTruthy();
    const list = screen.getByRole("list", { name: "节点筛选预览列表" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("Traffic: 46 GB");
    expect(items[0].textContent).toContain("已过滤");
    expect(items[1].textContent).toContain("Expire: 2026-12-31");
    expect(items[1].textContent).toContain("已过滤");
    expect(items[2].textContent).toContain("🇭🇰 香港实验性");
    expect(items[2].textContent).toContain("保留");
  });

  it("shows validation error when regex is invalid", () => {
    render(React.createElement(Harness, { initial: { enabled: true, excludeRegexes: [] } }));

    fireEvent.change(screen.getByLabelText("排除正则"), { target: { value: "[broken" } });
    expect(screen.getByRole("alert").textContent).toContain("正则语法无效");
  });
});
