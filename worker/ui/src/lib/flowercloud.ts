import type { FlowerCloudActivationDto } from "./types";

export type FlowerCloudProductUrlPreview =
  | { ok: true; baseUrl: string; serviceId: string }
  | { ok: false; reason: string };

/** 源编辑抽屉里「Cloudflare 人机认证处理」的可选项，direct 表示不使用处理服务、由 Worker 直连。 */
export type ChallengeSolverChoice = "direct" | "flaresolverr" | "byparr" | "flowercloud-fetcher";

export const CHALLENGE_SOLVER_LABELS = {
  flaresolverr: "FlareSolverr",
  byparr: "Byparr",
  "flowercloud-fetcher": "flowercloud-fetcher",
} as const satisfies Record<Exclude<ChallengeSolverChoice, "direct">, string>;

/** 已保存的激活配置使用了哪种认证处理服务，地址都没有时表示直连。 */
export function resolveChallengeSolverChoice(
  activation: Pick<FlowerCloudActivationDto, "flaresolverrUrl" | "byparrUrl" | "fetcherUrl"> | undefined
): ChallengeSolverChoice {
  if (activation?.fetcherUrl) return "flowercloud-fetcher";
  if (activation?.byparrUrl) return "byparr";
  if (activation?.flaresolverrUrl) return "flaresolverr";
  return "direct";
}

export type ChallengeSolverEndpointCheck = { ok: true } | { ok: false; reason: string };

/** 在管理端表单内做基础格式校验，公网可达性等安全校验由后端保存时执行。 */
export function validateChallengeSolverEndpoint(raw: string, label: string): ChallengeSolverEndpointCheck {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: `${label} 地址格式无效，请输入完整的 http/https 地址` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: `${label} 地址仅支持 http 或 https 协议` };
  }
  return { ok: true };
}

const SERVICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** 在管理端表单内即时预览解析花云套餐详情页 URL，实际安全校验仍由后端执行。 */
export function previewFlowerCloudProductUrl(raw: string): FlowerCloudProductUrlPreview {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: "请填写花云套餐详情页 URL" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "请输入完整的 http/https URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "仅支持 http 或 https 协议" };
  }
  if (!parsed.pathname.toLowerCase().includes("clientarea")) {
    return { ok: false, reason: "请填写花云客户中心套餐详情页地址（包含 clientarea.php）" };
  }
  const serviceId = parsed.searchParams.get("id")?.trim() ?? "";
  if (!serviceId || !SERVICE_ID_PATTERN.test(serviceId)) {
    return { ok: false, reason: "URL 中缺少有效的 id 参数（例如 id=442661）" };
  }
  return { ok: true, baseUrl: parsed.origin, serviceId };
}
