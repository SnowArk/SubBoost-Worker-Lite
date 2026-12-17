import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requireCjs = createRequire(import.meta.url);
const scriptPath = requireCjs.resolve("../../../scripts/check-ui-consistency.cjs");
const originalArgv = process.argv;
const originalCwd = process.cwd();
const originalExit = process.exit;
let tempRoot = "";

function writeSource(filePath: string, content: string): string {
  const absolute = join(tempRoot, filePath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, "utf8");
  return absolute;
}

function runCheck(args: string[] = []): void {
  process.argv = [process.execPath, scriptPath, ...args];
  delete (requireCjs as any).cache[scriptPath];
  requireCjs(scriptPath);
}

describe("public UI consistency checker", () => {
  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "subboost-public-ui-check-"));
    process.chdir(tempRoot);
  });

  afterEach(() => {
    process.argv = originalArgv;
    process.exit = originalExit;
    process.chdir(originalCwd);
    vi.restoreAllMocks();
    delete (requireCjs as any).cache[scriptPath];
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("scans default roots while honoring wrapper and ignored-file exceptions", () => {
    writeSource(
      "packages/components/good.tsx",
      `export function Good() { return <><IconButton label="Add" /><Switch aria-label="Toggle" /></>; }`,
    );
    writeSource(
      "packages/components/ui/icon-button.tsx",
      `export function IconButton() { return <Button size="icon" />; }`,
    );
    writeSource(
      "packages/components/ui/switch-field.tsx",
      `export function SwitchField() { return <Switch />; }`,
    );
    writeSource(
      "packages/components/ui/radix-wrapper.tsx",
      `import * as Dialog from "@radix-ui/react-dialog"; export const Root = Dialog.Root;`,
    );
    writeSource("packages/components/ignored.test.tsx", `export const Ignored = () => <IconButton />;`);
    writeSource("packages/__tests__/ignored.tsx", `export const Ignored = () => <Switch />;`);
    writeSource("packages/node_modules/pkg/ignored.tsx", `export const Ignored = () => <Switch />;`);
    writeSource("worker/components/good.tsx", `export const WorkerGood = () => <a href="/">text</a>;`);

    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runCheck();

    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^UI consistency check passed \(4 source files scanned\)\.$/));
  });

  it("reports every guarded UI anti-pattern from a directly requested file", () => {
    const badFile = writeSource(
      "bad.tsx",
      [
        `import * as Popover from "@radix-ui/react-popover";`,
        `export function Bad() {`,
        `  return <>`,
        `    <Link><Button>nested</Button></Link>`,
        `    <a><button>nested</button></a>`,
        `    <Button size="icon" />`,
        `    <IconButton />`,
        `    <Switch />`,
        `    <Popover.Root />`,
        `  </>;`,
        `}`,
      ].join("\n"),
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message) => errors.push(String(message)));
    process.exit = vi.fn((code?: string | number | null) => {
      throw new Error("exit:" + code);
    }) as never;

    expect(() => runCheck([badFile])).toThrow("exit:1");
    expect(errors.join("\n")).toContain("业务代码不得直接导入 @radix-ui/react-popover");
    expect(errors.join("\n")).toContain("Link 内不得嵌套 Button/button");
    expect(errors.join("\n")).toContain("a 内不得嵌套 Button/button");
    expect(errors.join("\n")).toContain('业务代码不得直接使用 Button size="icon"');
    expect(errors.join("\n")).toContain("IconButton 必须提供 label");
    expect(errors.join("\n")).toContain("裸 Switch 必须提供 aria-label 或 aria-labelledby");
    expect(errors.at(-1)).toContain("UI consistency check failed with 6 finding(s).");
  });

  it("rejects dark-only colors with theme token suggestions", () => {
    const badFile = writeSource(
      "packages/components/dark-only.tsx",
      [
        `export const A = () => <p className="text-white/60 hover:bg-white/5 data-[state=open]:border-white/10" />;`,
        `export const B = () => <p className="placeholder:text-white/40 bg-black/50 bg-[#141414] ring-offset-black" />;`,
        `export const C = () => <p className="from-white to-white/60 bg-zinc-950/95 [color-scheme:dark]" />;`,
      ].join("\n"),
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message) => errors.push(String(message)));
    process.exit = vi.fn((code?: string | number | null) => {
      throw new Error("exit:" + code);
    }) as never;

    expect(() => runCheck([badFile])).toThrow("exit:1");
    const output = errors.join("\n");
    expect(output).toContain(`dark-only.tsx:1:38 深色专用颜色 text-white/60`);
    expect(output).toContain("text-fg-N");
    expect(output).toContain("hover:bg-white/5");
    expect(output).toContain("data-[state=open]:border-white/10");
    expect(output).toContain("bg-ink/N");
    expect(output).toContain("placeholder:text-white/40");
    expect(output).toContain("bg-black/50");
    expect(output).toContain("bg-[#141414]");
    expect(output).toContain("ring-offset-black");
    expect(output).toContain("from-white");
    expect(output).toContain("to-white/60");
    expect(output).toContain("bg-zinc-950");
    expect(output).toContain("color-scheme:dark");
    expect(output).toContain("packages/ui/src/styles/theme.css");
    expect(errors.at(-1)).toContain("UI consistency check failed with 11 finding(s).");
  });

  it("状态色在填充、描边与渐变两端都拦得住", () => {
    const badFile = writeSource(
      "packages/components/palette-fill.tsx",
      [
        `export const A = () => <span className="bg-emerald-400 bg-red-400" />;`,
        `export const B = () => <span className="from-amber-500 to-amber-400 border-amber-500/30" />;`,
        `export const C = () => <span className="fill-red-400 stroke-emerald-400" />;`,
      ].join("\n"),
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message) => errors.push(String(message)));
    process.exit = vi.fn((code?: string | number | null) => {
      throw new Error("exit:" + code);
    }) as never;

    expect(() => runCheck([badFile])).toThrow("exit:1");
    const output = errors.join("\n");
    expect(output).toContain("bg-emerald-400");
    expect(output).toContain("bg-red-400");
    expect(output).toContain("from-amber-500");
    expect(output).toContain("to-amber-400");
    expect(output).toContain("border-amber-500");
    expect(output).toContain("fill-red-400");
    expect(output).toContain("stroke-emerald-400");
    expect(output).toContain("状态色直接写调色板");
  });

  it("主题令牌与协议徽标白名单不被误拦", () => {
    writeSource(
      "packages/components/good-tokens.tsx",
      `export const A = () => <span className="bg-success-note-fg border-warning-note-border bg-bar-error bg-gradient-to-r from-bar-ok to-bar-ok-accent" />;`,
    );
    writeSource(
      "packages/components/ui/protocol-badge.tsx",
      `export const A = () => <span className="bg-emerald-500/20 text-emerald-200" />;`,
    );

    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runCheck();

    expect(log).toHaveBeenCalledWith("UI consistency check passed (2 source files scanned).");
  });

  it("accepts theme tokens, solid white on colored fills, and excluded roots", () => {
    writeSource(
      "packages/components/themed.tsx",
      `export const A = () => <p className="text-fg-60 bg-ink/5 border-ink/10 bg-shade/90 text-white bg-white bg-surface" />;`,
    );
    writeSource("always-dark/admin.tsx", `export const Admin = () => <p className="text-white/60 bg-white/5" />;`);

    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runCheck(["packages", "always-dark", "--theme-exclude", "always-dark"]);

    expect(log).toHaveBeenCalledWith("UI consistency check passed (2 source files scanned).");
  });

  it("keeps icons behind the Icon wrapper and rejects legacy lucide aliases and raw svg", () => {
    const badFile = writeSource(
      "packages/components/icons-bad.tsx",
      [
        `import "lucide-react";`,
        `import { AlertTriangle, Loader2 } from "lucide-react";`,
        `export function Bad() {`,
        `  return <>`,
        `    <AlertTriangle className="size-4" />`,
        `    <Loader2 />`,
        `    <svg viewBox="0 0 24 24" />`,
        `  </>;`,
        `}`,
      ].join("\n"),
    );
    // 两个白名单：图标包装本身可以渲染传入的 lucide 组件，品牌标志允许手写 svg
    const iconWrapper = writeSource(
      "packages/components/ui/icon.tsx",
      [
        `import { CircleCheck } from "lucide-react";`,
        `const Glyph = CircleCheck;`,
        `export function Icon() { return <Glyph aria-hidden="true" />; }`,
      ].join("\n"),
    );
    const brandMark = writeSource(
      "packages/components/ui/brand-mark.tsx",
      `export function BrandMark() { return <svg viewBox="0 0 64 64" />; }`,
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message) => errors.push(String(message)));
    process.exit = vi.fn((code?: string | number | null) => {
      throw new Error("exit:" + code);
    }) as never;

    expect(() => runCheck([badFile, iconWrapper, brandMark])).toThrow("exit:1");
    const output = errors.join("\n");
    expect(output).toContain("lucide 已把 AlertTriangle 更名为 TriangleAlert");
    expect(output).toContain("lucide 已把 Loader2 更名为 LoaderCircle");
    expect(output).toContain("图标 AlertTriangle 必须写成 <Icon icon={AlertTriangle} />");
    expect(output).toContain("图标 Loader2 必须写成 <Icon icon={Loader2} />");
    expect(output).toContain("业务代码不得手写 <svg> 图标");
    expect(output).not.toContain("icon.tsx:");
    expect(output).not.toContain("brand-mark.tsx:");
    expect(errors.at(-1)).toContain("UI consistency check failed with 5 finding(s).");
    expect(output).toMatch(/icons-bad\.tsx:7:\d+ 业务代码不得手写 <svg> 图标/);
  });

  it("accepts an explicit missing root as an empty scoped check", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runCheck([join(tempRoot, "missing")]);
    expect(log).toHaveBeenCalledWith("UI consistency check passed (0 source files scanned).");
  });

  it("rejects off-scale font sizes, flattened fg scale, and raw status palettes", () => {
    const badFile = writeSource(
      "packages/components/off-scale.tsx",
      [
        `export const A = () => <p className="text-[11px] text-fg-50" />;`,
        `export const B = () => <p className="hover:text-fg-85 placeholder:text-amber-400" />;`,
        `export const C = () => <p className="text-red-400 text-emerald-300" />;`,
      ].join("\n"),
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message) => errors.push(String(message)));
    process.exit = vi.fn((code?: string | number | null) => {
      throw new Error("exit:" + code);
    }) as never;

    expect(() => runCheck([badFile])).toThrow("exit:1");
    const output = errors.join("\n");
    expect(output).toContain("text-[11px]");
    expect(output).toContain("text-2xs");
    expect(output).toContain("text-fg-50");
    expect(output).toContain("hover:text-fg-85");
    expect(output).toContain("placeholder:text-amber-400");
    expect(output).toContain("text-red-400");
    expect(output).toContain("text-emerald-300");
    expect(output).toContain("text-warning-note-fg");
    // 六处：字号 1 + 前景 2 + 状态色 3
    expect(errors.at(-1)).toContain("UI consistency check failed with 6 finding(s).");
  });

  it("accepts the in-scale sizes and semantic note tokens", () => {
    writeSource(
      "packages/components/in-scale.tsx",
      `export const A = () => <p className="text-2xs text-fg-45 bg-warning-note-bg text-danger-note-fg border-success-note-border" />;`,
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runCheck(["packages"]);
    expect(log).toHaveBeenCalledWith("UI consistency check passed (1 source files scanned).");
  });
});
