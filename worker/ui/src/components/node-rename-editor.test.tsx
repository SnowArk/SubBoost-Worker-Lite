// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeRenames, NodeSummary } from "../lib/types";
import { NodeRenameEditor } from "./node-rename-editor";

/**
 * 改名输入框的交互：用户常把原名粘进来再改，这时「等于原名」必须是合法的中间态，
 * 不能立刻把输入框清空（那会让人没法在原名基础上编辑）。
 */

const KEY = "0123456789abcdef";

const NODE: NodeSummary = {
  key: KEY,
  renameKey: KEY,
  name: "香港 01",
  originName: "香港 01",
  type: "ss",
  renamed: false,
};

function renderEditor(initial: NodeRenames = {}) {
  const onChange = vi.fn();
  function Host() {
    const [renames, setRenames] = React.useState<NodeRenames>(initial);
    return (
      <NodeRenameEditor
        nodes={[NODE]}
        renames={renames}
        onChange={(next) => {
          setRenames(next);
          onChange(next);
        }}
      />
    );
  }
  render(<Host />);
  return { onChange };
}

function inputOf(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "重命名节点 香港 01" }) as HTMLInputElement;
}

afterEach(cleanup);

describe("NodeRenameEditor 粘贴原名", () => {
  it("keeps the origin name in the input without storing a no-op rename", () => {
    const { onChange } = renderEditor();
    fireEvent.change(inputOf(), { target: { value: "香港 01" } });

    expect(inputOf().value).toBe("香港 01");
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("can edit from the pasted origin name and persists the real rename", () => {
    const { onChange } = renderEditor();
    fireEvent.change(inputOf(), { target: { value: "香港 01" } });
    fireEvent.change(inputOf(), { target: { value: "香港 01 专线" } });

    expect(inputOf().value).toBe("香港 01 专线");
    expect(onChange).toHaveBeenLastCalledWith({ [KEY]: "香港 01 专线" });
  });

  it("clears a draft that is still the origin name on blur", () => {
    renderEditor();
    fireEvent.change(inputOf(), { target: { value: "香港 01" } });
    fireEvent.blur(inputOf());

    expect(inputOf().value).toBe("");
  });

  it("keeps a real rename visible after blur", () => {
    renderEditor();
    fireEvent.change(inputOf(), { target: { value: "香港 01 专线" } });
    fireEvent.blur(inputOf());

    expect(inputOf().value).toBe("香港 01 专线");
  });
});
