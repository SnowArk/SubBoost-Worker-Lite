import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 管理端 SPA 的 CSP / X-Frame-Options 只存在于 `worker/ui/public/_headers`，
 * 而 Cloudflare 明确说明：`_headers` 的规则**不作用于 Worker 代码生成的响应**。
 *
 * 也就是说，文档路径一旦被 `assets.run_worker_first` 收进 Worker，管理端就会
 * 静默失去 CSP 与防嵌入头——而 localStorage 里存着管理 token。
 * 这里把「文档路径必须留在静态资源侧」钉住（P2-6 的回归锁）。
 *
 * 已在真实部署上验证过：静态资源响应带全了这些头（见 docs/review-todo.md 的 P2-6）。
 */

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const wranglerConfig = readFileSync(join(repoRoot, "wrangler.jsonc"), "utf8");

/** 只认文档路径：`/`、`/index.html`、`/*` 三种写法都会让 `_headers` 失效 */
const DOCUMENT_PATTERNS = ["/", "/*", "/index.html"];

function readRunWorkerFirst(): string[] {
  const match = wranglerConfig.match(/"run_worker_first"\s*:\s*\[([^\]]*)\]/);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((item) => item.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

describe("Worker 静态资源的安全头", () => {
  it("run_worker_first 不包含文档路径", () => {
    const patterns = readRunWorkerFirst();
    for (const documentPattern of DOCUMENT_PATTERNS) {
      expect(patterns).not.toContain(documentPattern);
    }
  });

  it("订阅与 API 路径仍然先走 Worker", () => {
    const patterns = readRunWorkerFirst();
    // /s/* 与 /age/* 被静态资源层接走的话，SPA 回退会把 index.html 当成订阅内容返回
    for (const required of ["/api/*", "/sub/*", "/s/*", "/age/*"]) {
      expect(patterns).toContain(required);
    }
  });
});
