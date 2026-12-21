import type { ParsedNode, SSNode } from "../types/node";
import { isSubscriptionInfoNodeName } from "./info-node-name";

/**
 * 信息节点的兼容占位节点。
 *
 * 信息节点只承载展示文本，不用于实际代理连接。使用所有 Clash 与 sing-box 客户端都支持的
 * 固定 ss 占位端点（127.0.0.1:1），避免部分 sing-box 内核客户端因不支持 type: direct 而报错或丢弃。
 * 内部标记以下划线开头，不会写入 YAML，也不参与内容指纹计算。
 */
export const INFO_NODE_PLACEHOLDER_KEY = "_infoNodePlaceholder";
export const INFO_NODE_PLACEHOLDER_SERVER = "127.0.0.1";
export const INFO_NODE_PLACEHOLDER_PORT = 1;
export const INFO_NODE_PLACEHOLDER_CIPHER = "aes-128-gcm";
export const INFO_NODE_PLACEHOLDER_PASSWORD = "subboost-info-node";

export function createInfoNodePlaceholder(name: string): SSNode {
  return {
    name,
    type: "ss",
    server: INFO_NODE_PLACEHOLDER_SERVER,
    port: INFO_NODE_PLACEHOLDER_PORT,
    cipher: INFO_NODE_PLACEHOLDER_CIPHER,
    password: INFO_NODE_PLACEHOLDER_PASSWORD,
    [INFO_NODE_PLACEHOLDER_KEY]: true,
  };
}

export function isInfoNodePlaceholder(node: ParsedNode | Record<string, unknown>): boolean {
  return (node as Record<string, unknown>)[INFO_NODE_PLACEHOLDER_KEY] === true;
}

/**
 * 输出前把旧快照或第三方订阅里的 type: direct 信息节点转换为占位 ss 节点。
 *
 * 仅在生成阶段改写输出，合并、改名、排序与分享链接仍按原始节点计算身份，
 * 避免既有改名键、顺序条目与旧快照失配。名称与下划线内部字段原样保留。
 */
export function toClientCompatibleInfoNode<T extends ParsedNode>(node: T): T {
  if (!node || typeof node !== "object") return node;
  if (node.type !== "direct") return node;
  const name = typeof node.name === "string" ? node.name : "";
  if (!isSubscriptionInfoNodeName(name)) return node;

  const internals: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as unknown as Record<string, unknown>)) {
    if (key.startsWith("_")) internals[key] = value;
  }
  return { ...createInfoNodePlaceholder(name), ...internals } as T;
}
