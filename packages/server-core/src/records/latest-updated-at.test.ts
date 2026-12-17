import { describe, expect, it } from "vitest";
import { latestUpdatedAt } from "./latest-updated-at";

describe("latestUpdatedAt", () => {
  it("空集合返回空串", () => {
    expect(latestUpdatedAt([])).toBe("");
  });

  it("多值取最大（ISO 8601 字典序即时间序）", () => {
    expect(
      latestUpdatedAt([
        { updatedAt: "2026-01-01T00:00:00.000Z" },
        { updatedAt: "2026-05-01T00:00:00.000Z" },
        { updatedAt: "2026-02-01T00:00:00.000Z" },
      ])
    ).toBe("2026-05-01T00:00:00.000Z");
  });

  it("缺 updatedAt 的条目不参与比较", () => {
    expect(latestUpdatedAt([{}, { updatedAt: "2026-01-01T00:00:00.000Z" }, {}])).toBe(
      "2026-01-01T00:00:00.000Z"
    );
  });

  it("全部缺 updatedAt 时返回空串", () => {
    expect(latestUpdatedAt([{}, {}])).toBe("");
  });
});
