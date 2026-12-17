/**
 * 记录版本比较（纯函数，无运行时依赖）。
 *
 * 服务端与前端共用同一套基于 ISO 8601 字符串的比较口径，用于乐观并发的版本比对。
 */

/** 返回一组记录中最新的 updatedAt；空集合返回空串 */
export function latestUpdatedAt(items: ReadonlyArray<{ updatedAt?: string }>): string {
  let latest = "";
  for (const item of items) {
    const value = typeof item.updatedAt === "string" ? item.updatedAt : "";
    if (value > latest) latest = value;
  }
  return latest;
}
