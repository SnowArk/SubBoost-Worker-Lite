import type { ParsedNode } from "../types/node";
import { createInfoNodePlaceholder } from "./info-node-placeholder";

/**
 * 订阅没有任何可用绑定源时，写进配置里的占位节点名。
 *
 * 使用所有客户端都支持的占位 ss 节点展示空订阅提示，
 * 兼容不支持 type: direct 的 sing-box 内核客户端。
 */
export const EMPTY_SUBSCRIPTION_NODE_NAME = "当前订阅暂无绑定源";

export function createEmptySubscriptionNode(): ParsedNode {
  return createInfoNodePlaceholder(EMPTY_SUBSCRIPTION_NODE_NAME);
}
