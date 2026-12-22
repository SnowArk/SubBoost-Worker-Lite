import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { latestUpdatedAt } from "@subboost/server-core/records/latest-updated-at";
import {
  decryptString,
  encryptString,
  generateShortCode,
  generateToken,
  parseSecretList,
  sha256Hex,
} from "./crypto";
import { ApiError } from "./errors";
import {
  KEY_CONFIG,
  KEY_LOCK,
  KEY_SOURCES,
  KEY_STATUS,
  KEY_SUBS,
  KEY_UPDATE_CHECK,
  SHORT_CODE_PATTERN,
  TTL_ACTIVATION_SESSION,
  TTL_CACHE,
  TTL_LOCK,
  TTL_SNAPSHOT,
  TTL_UPDATE_CHECK,
  type CacheRecord,
  type FlowerCloudSessionRecord,
  type SnapshotRecord,
  type SourceDto,
  type SourceInput,
  type SourceSummary,
  type StatusRecord,
  type StoredFlowerCloudActivation,
  type StoredSource,
  type StoredSubscription,
  type SubscriptionConfig,
  type SubscriptionDto,
  type SubscriptionSourceMode,
  filterConfigChainsByLegacyIds,
  resolveSourceMode,
  type UpdateCheckRecord,
} from "./types";

// Workers 批量读上限是 100 个 key，超过就分片并发读（每片仍只算 1 次操作）
const KV_BULK_READ_LIMIT = 100;

export { latestUpdatedAt };

/**
 * token 索引内联整条 StoredSubscription JSON，命中时只读 1 次 KV；
 * 升级前只存裸 id 的旧记录仍通过回表兼容。
 */
export function tokenIndexKey(tokenHash: string): string {
  return `tokidx:${tokenHash}`;
}

/** 写入与回读刷新锁之间的短延迟，用于缩小 KV 并发覆盖窗口 */
export const LOCK_SETTLE_MS = 150;

/** 订阅自己的生成配置：`subcfg:<subscriptionId>`，与订阅记录分开存 */
export function subscriptionConfigKey(subscriptionId: string): string {
  return `subcfg:${subscriptionId}`;
}

export function ageTokenIndexKey(tokenHash: string): string {
  return `agetokidx:${tokenHash}`;
}

/**
 * 短链索引：`short:{code}` -> subscriptionId。
 * 命中后再回订阅记录按 shortCode 双条件校验，避免残留索引指向已撤销的短链。
 */
export function shortCodeKey(code: string): string {
  return `short:${code}`;
}

export function snapshotKey(sourceId: string): string {
  return `nodes:${sourceId}`;
}

export function activationSessionKey(sourceId: string): string {
  return `fc_session:${sourceId}`;
}

export function cacheKey(subscriptionId: string): string {
  return `cache:${subscriptionId}`;
}

function randomId(): string {
  return generateToken().slice(0, 22);
}

/**
 * ENCRYPTION_KEY 支持多值（逗号/空白分隔），第一把用于加密、全部用于解密。
 *
 * 轮换做法：把新密钥写在最前、旧密钥留在后面，新写入自动用新密钥，
 * 存量密文靠密文里的 key id 选回旧密钥，无需重新录入源或重建订阅。
 */
function requireEncryptionKeys(env: Env): string[] {
  const keys = parseSecretList(env.ENCRYPTION_KEY);
  if (keys.length === 0) throw new ApiError(503, "CONFIGURATION_ERROR", "ENCRYPTION_KEY 未配置");
  return keys;
}

/**
 * 解密失败的 KV key 只记一次日志。
 *
 * 失败的成因只有两类：升级前写入的明文记录，或 ENCRYPTION_KEY 变更。
 * 两种情况都按「未命中」处理（宁可重新抓一次 / 重新生成一次，也不让订阅输出 500），
 * 但热路径上每个请求都刷一行日志没有意义，所以同一条记录只记一次。
 */
const DECRYPT_FAILURE_LOGGED = new Set<string>();

function noteDecryptFailure(kvKey: string, reason: string): void {
  if (DECRYPT_FAILURE_LOGGED.has(kvKey)) return;
  DECRYPT_FAILURE_LOGGED.add(kvKey);
  // 带上原因：密钥标识未知（缺旧密钥）与格式不对（升级前的明文记录）处置方式完全不同
  console.warn(`[subboost] KV 记录解密失败，按未命中处理：${kvKey}（${reason}）`);
}

/** KV 里的结构化记录整体加密：写入前 JSON + encryptString，读出后 decryptString + JSON.parse */
async function encryptJson(value: unknown, keys: string[]): Promise<string> {
  return encryptString(JSON.stringify(value), keys[0]);
}

async function decryptJson<T>(
  kvKey: string,
  raw: string | null | undefined,
  keys: string[]
): Promise<T | null> {
  if (!raw) return null;
  try {
    return JSON.parse(await decryptString(raw, keys)) as T;
  } catch (err) {
    noteDecryptFailure(kvKey, err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function readJsonArray<T>(kv: KVNamespace, key: string): Promise<T[]> {
  const value = await kv.get(key, "json");
  return Array.isArray(value) ? (value as T[]) : [];
}

async function readJson<T>(kv: KVNamespace, key: string): Promise<T | null> {
  const value = await kv.get(key, "json");
  return value === null || value === undefined ? null : (value as T);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 只允许当前集合的精确排列；不让过期页面覆盖新增或删除的条目。 */
export function reorderByIds<T extends { id: string }>(items: T[], ids: string[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  if (ids.length !== items.length || new Set(ids).size !== ids.length || ids.some((id) => !byId.has(id))) {
    throw new ApiError(409, "VALIDATION_ERROR", "列表已变化，请刷新后重试排序");
  }
  return ids.map((id) => byId.get(id)!);
}

export function createStore(env: Env, deps: { sleep?: (ms: number) => Promise<void> } = {}) {
  const kv = env.SUBBOOST_KV;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function writeTokenIndex(sub: StoredSubscription): Promise<void> {
    await kv.put(tokenIndexKey(sub.tokenHash), JSON.stringify(sub));
  }

  async function deleteTokenIndex(tokenHash: string): Promise<void> {
    await kv.delete(tokenIndexKey(tokenHash));
  }

  async function writeAgeTokenIndex(sub: StoredSubscription): Promise<void> {
    if (!sub.ageTokenHash) return;
    await kv.put(ageTokenIndexKey(sub.ageTokenHash), JSON.stringify(sub));
  }

  async function deleteAgeTokenIndex(ageTokenHash?: string): Promise<void> {
    if (!ageTokenHash) return;
    await kv.delete(ageTokenIndexKey(ageTokenHash));
  }

  async function writeSubscriptionIndexes(sub: StoredSubscription): Promise<void> {
    await Promise.all([writeTokenIndex(sub), writeAgeTokenIndex(sub)]);
  }

  async function deleteSubscriptionIndexes(sub: Pick<StoredSubscription, "tokenHash" | "ageTokenHash">): Promise<void> {
    await Promise.all([deleteTokenIndex(sub.tokenHash), deleteAgeTokenIndex(sub.ageTokenHash)]);
  }

  async function listStoredSources(): Promise<StoredSource[]> {
    return readJsonArray<StoredSource>(kv, KEY_SOURCES);
  }

  /**
   * 轻量源列表：不做 payload 解密，只保留生成订阅所需的路由信息。
   * 订阅缓存命中路径只需要 kind / enabled / nodeRenames，
   * 走 listSources() 会把每个手动源的整段节点文本都解一遍，纯属浪费。
   */
  async function listSourceSummaries(): Promise<SourceSummary[]> {
    // 与 listSources 一致：未配置密钥时 fail closed
    requireEncryptionKeys(env);
    const stored = await listStoredSources();
    return stored.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      enabled: item.enabled,
      ...(typeof item.refreshEnabled === "boolean" ? { refreshEnabled: item.refreshEnabled } : {}),
      ...(item.nodeRenames && Object.keys(item.nodeRenames).length > 0
        ? { nodeRenames: item.nodeRenames }
        : {}),
      ...(item.nodeNameTemplate && item.nodeNameTemplate.length > 0
        ? { nodeNameTemplate: item.nodeNameTemplate }
        : {}),
      ...(item.nodeNameFilter ? { nodeNameFilter: item.nodeNameFilter } : {}),
    }));
  }

  /**
   * 源的 payload 三路编码。
   *
   * `remote` 存 URL、`manual` 存节点文本、`monitor` 存监控配置的 JSON。三者共用
   * `payloadEnc` 一个加密字段，所以读写必须成对：只改一边会让另一类源读出乱码。
   */
  function encodeSourcePayload(input: SourceInput): string {
    if (input.kind === "remote") return input.url ?? "";
    if (input.kind === "monitor") return JSON.stringify(input.monitorConfig ?? { baseUrl: "" });
    return input.manualText ?? "";
  }

  function decodeSourcePayload(
    stored: StoredSource,
    payload: string
  ): Pick<SourceDto, "url" | "manualText" | "monitorConfig"> {
    if (stored.kind === "remote") return { url: payload };
    if (stored.kind === "monitor") {
      try {
        const parsed = JSON.parse(payload) as unknown;
        if (parsed && typeof parsed === "object") {
          const record = parsed as Record<string, unknown>;
          const baseUrl = typeof record.baseUrl === "string" ? record.baseUrl : "";
          const appPassword = typeof record.appPassword === "string" ? record.appPassword : "";
          const serverIds = Array.isArray(record.serverIds)
            ? record.serverIds.filter((id): id is string => typeof id === "string" && id.length > 0)
            : [];
          return {
            monitorConfig: {
              baseUrl,
              ...(appPassword ? { appPassword } : {}),
              ...(serverIds.length > 0 ? { serverIds } : {}),
            },
          };
        }
      } catch {
        // 落盘内容损坏时退回空配置：让界面能打开并重新填写，而不是整个源列表 500
      }
      return { monitorConfig: { baseUrl: "" } };
    }
    return { manualText: payload };
  }

  async function toSourceDto(stored: StoredSource): Promise<SourceDto> {
    const keys = requireEncryptionKeys(env);
    let payload: string;
    try {
      payload = await decryptString(stored.payloadEnc, keys);
    } catch {
      throw new ApiError(
        500,
        "INTERNAL_ERROR",
        "源数据解密失败，请重新录入源（ENCRYPTION_KEY 可能已更换）"
      );
    }
    return {
      id: stored.id,
      name: stored.name,
      kind: stored.kind,
      ...decodeSourcePayload(stored, payload),
      enabled: stored.enabled,
      refreshEnabled: stored.refreshEnabled ?? stored.enabled,
      ...(stored.userAgent ? { userAgent: stored.userAgent } : {}),
      ...(stored.activation
        ? {
            activation: {
              enabled: stored.activation.enabled,
              productUrl: stored.activation.productUrl,
              username: stored.activation.username,
              ...(stored.activation.flaresolverrUrl
                ? { flaresolverrUrl: stored.activation.flaresolverrUrl }
                : {}),
              ...(stored.activation.byparrUrl ? { byparrUrl: stored.activation.byparrUrl } : {}),
              ...(stored.activation.fetcherUrl ? { fetcherUrl: stored.activation.fetcherUrl } : {}),
              hasPassword: Boolean(stored.activation.passwordEnc),
            },
          }
        : {}),
      ...(stored.nodeRenames && Object.keys(stored.nodeRenames).length > 0
        ? { nodeRenames: stored.nodeRenames }
        : {}),
      ...(stored.nodeNameTemplate && stored.nodeNameTemplate.length > 0
        ? { nodeNameTemplate: stored.nodeNameTemplate }
        : {}),
      ...(stored.nodeNameFilter ? { nodeNameFilter: stored.nodeNameFilter } : {}),
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }

  async function listSources(): Promise<SourceDto[]> {
    // 即使当前没有源也校验密钥，保证未配置密钥时 fail closed
    requireEncryptionKeys(env);
    const stored = await listStoredSources();
    return Promise.all(stored.map((item) => toSourceDto(item)));
  }

  async function saveSources(
    inputs: SourceInput[],
    options: { baseUpdatedAt?: string } = {}
  ): Promise<SourceDto[]> {
    const keys = requireEncryptionKeys(env);
    const existing = await listStoredSources();
    if (options.baseUpdatedAt !== undefined && options.baseUpdatedAt !== latestUpdatedAt(existing)) {
      throw new ApiError(409, "CONFLICT", "数据已被其他标签页修改，请刷新后重试");
    }
    const existingById = new Map(existing.map((item) => [item.id, item]));
    const now = new Date().toISOString();
    const nextIds = new Set<string>();

    const stored: StoredSource[] = [];
    const sessionInvalidationIds: string[] = [];
    for (let index = 0; index < inputs.length; index += 1) {
      const input = inputs[index];
      const previous = existingById.get(input.id ?? "");
      const id = previous?.id ?? randomId();
      nextIds.add(id);
      const payload = encodeSourcePayload(input);
      const nodeRenames =
        input.nodeRenames && Object.keys(input.nodeRenames).length > 0 ? input.nodeRenames : undefined;
      const nodeNameTemplate =
        input.nodeNameTemplate && input.nodeNameTemplate.length > 0 ? input.nodeNameTemplate : undefined;
      const nodeNameFilter = input.nodeNameFilter;
      const enabled = input.enabled ?? true;
      const refreshEnabled = typeof input.refreshEnabled === "boolean" ? input.refreshEnabled : undefined;

      let activation: StoredFlowerCloudActivation | undefined;
      if (input.kind === "remote" && input.activation) {
        const hasNewPassword =
          typeof input.activation.password === "string" && input.activation.password.length > 0;
        const previousPasswordEnc = previous?.activation?.passwordEnc ?? "";
        if (input.activation.enabled && !hasNewPassword && !previousPasswordEnc) {
          throw new ApiError(
            400,
            "VALIDATION_ERROR",
            `第 ${index + 1} 个源：首次启用花云自动激活必须填写登录密码`
          );
        }
        const passwordEnc = hasNewPassword
          ? await encryptString(input.activation.password!, keys[0])
          : previousPasswordEnc;
        activation = {
          enabled: input.activation.enabled,
          productUrl: input.activation.productUrl.trim(),
          username: input.activation.username.trim(),
          ...(input.activation.flaresolverrUrl?.trim()
            ? { flaresolverrUrl: input.activation.flaresolverrUrl.trim() }
            : {}),
          ...(input.activation.byparrUrl?.trim()
            ? { byparrUrl: input.activation.byparrUrl.trim() }
            : {}),
          ...(input.activation.fetcherUrl?.trim()
            ? { fetcherUrl: input.activation.fetcherUrl.trim() }
            : {}),
          passwordEnc,
        };
        if (
          previous?.activation &&
          (hasNewPassword ||
            !activation.enabled ||
            previous.activation.productUrl !== activation.productUrl ||
            previous.activation.username !== activation.username)
        ) {
          sessionInvalidationIds.push(id);
        }
      } else if (previous?.activation) {
        sessionInvalidationIds.push(id);
      }

      stored.push({
        id,
        name: input.name,
        kind: input.kind,
        payloadEnc: await encryptString(payload, keys[0]),
        enabled,
        ...(refreshEnabled !== undefined ? { refreshEnabled } : {}),
        ...(input.userAgent ? { userAgent: input.userAgent } : {}),
        ...(activation ? { activation } : {}),
        ...(nodeRenames ? { nodeRenames } : {}),
        ...(nodeNameTemplate ? { nodeNameTemplate } : {}),
        ...(nodeNameFilter ? { nodeNameFilter } : {}),
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      });
    }

    await kv.put(KEY_SOURCES, JSON.stringify(stored));

    // 删除已移除源的快照与会话缓存，以及激活配置变更后的旧会话缓存
    const removedIds = existing.filter((item) => !nextIds.has(item.id)).map((item) => item.id);
    await Promise.all([
      ...removedIds.map((id) => kv.delete(snapshotKey(id)).catch(() => {})),
      ...removedIds.map((id) => kv.delete(activationSessionKey(id)).catch(() => {})),
      ...sessionInvalidationIds.map((id) => kv.delete(activationSessionKey(id)).catch(() => {})),
    ]);

    // 源集合或节点改名都会影响已生成的 YAML：清掉订阅缓存，下次访问重新生成。
    // 顺带把「指向已删除源」的绑定剔掉：删掉一个源不需要逐条重存订阅，刷新后自然
    // 只聚合仍然存在的源。剔空也保持 explicit——绝不退回「全部启用源」，否则用户没
    // 勾选过的源会悄悄进订阅（详见 `SubscriptionSourceMode`）。
    const subs = await listStoredSubscriptions();
    const pruned: StoredSubscription[] = [];
    const nextSubs = subs.map((sub) => {
      if (resolveSourceMode(sub) !== "explicit") return sub;
      const sourceIds = sub.sourceIds.filter((id) => nextIds.has(id));
      if (sourceIds.length === sub.sourceIds.length) return sub;
      const next = {
        ...sub,
        sourceIds,
        sourceMode: "explicit" as SubscriptionSourceMode,
        updatedAt: now,
      };
      pruned.push(next);
      return next;
    });
    if (pruned.length > 0) {
      // 收紧绑定时先更新内联索引再写主表，确保快路径不会拿旧绑定生成已删除源的内容
      await Promise.all(pruned.map((sub) => writeSubscriptionIndexes(sub)));
      await writeSubscriptions(nextSubs);
    }
    await Promise.all(nextSubs.map((sub) => kv.delete(cacheKey(sub.id)).catch(() => {})));

    return Promise.all(stored.map((item) => toSourceDto(item)));
  }

  /** 仅调整存储顺序，不改密文、更新时间、节点快照或订阅缓存。 */
  async function reorderSources(ids: string[]): Promise<SourceDto[]> {
    requireEncryptionKeys(env);
    const stored = reorderByIds(await listStoredSources(), ids);
    await kv.put(KEY_SOURCES, JSON.stringify(stored));
    return Promise.all(stored.map(toSourceDto));
  }

  async function listStoredSubscriptions(): Promise<StoredSubscription[]> {
    return readJsonArray<StoredSubscription>(kv, KEY_SUBS);
  }

  function buildBuiltinDefaultConfig(): SubscriptionConfig {
    return buildDefaultUserConfig("standard") as unknown as SubscriptionConfig;
  }

  /** 读取历史上遗留的全局默认配置（只读，供历史订阅迁移与回退使用） */
  async function readLegacyGlobalConfig(): Promise<SubscriptionConfig | null> {
    const stored = await readJson<unknown>(kv, KEY_CONFIG);
    return isPlainObject(stored) ? stored : null;
  }

  function resolveConfigFromParts(
    sub: Pick<StoredSubscription, "customConfigEnabled" | "chainIds" | "configMigrated">,
    subConfig: SubscriptionConfig | null | undefined,
    legacyGlobalConfig: SubscriptionConfig | null | undefined
  ): SubscriptionConfig {
    if (sub.configMigrated) {
      return subConfig ?? buildBuiltinDefaultConfig();
    }
    const base =
      sub.customConfigEnabled && subConfig
        ? subConfig
        : legacyGlobalConfig ?? buildBuiltinDefaultConfig();
    return filterConfigChainsByLegacyIds(base, sub.chainIds);
  }

  function stripLegacyConfigFields(sub: StoredSubscription): StoredSubscription {
    const next: StoredSubscription = { ...sub, configMigrated: true };
    delete next.customConfigEnabled;
    delete next.chainIds;
    return next;
  }

  /**
   * 订阅自己的生成配置：每个订阅一个 KV 键，明文 JSON（内容不含节点凭据）。
   * 读出来不是对象（记录损坏）时按不存在处理，由调用方按内置默认配置回退。
   */
  async function getSubscriptionConfig(subscriptionId: string): Promise<SubscriptionConfig | null> {
    const value = await readJson<unknown>(kv, subscriptionConfigKey(subscriptionId));
    return isPlainObject(value) ? value : null;
  }

  /** 批量读取多个订阅的生成配置：N 个订阅只消耗 ⌈N/100⌉ 次 KV 操作 */
  async function getSubscriptionConfigs(
    subscriptionIds: string[]
  ): Promise<Map<string, SubscriptionConfig>> {
    const ids = [...new Set(subscriptionIds)];
    const configs = new Map<string, SubscriptionConfig>();
    for (let index = 0; index < ids.length; index += KV_BULK_READ_LIMIT) {
      const chunk = ids.slice(index, index + KV_BULK_READ_LIMIT);
      const values = await kv.get(
        chunk.map((id) => subscriptionConfigKey(id)),
        "json"
      );
      for (const [key, value] of values) {
        if (!isPlainObject(value)) continue;
        configs.set(key.slice(subscriptionConfigKey("").length), value);
      }
    }
    return configs;
  }

  async function putSubscriptionConfig(
    subscriptionId: string,
    config: SubscriptionConfig
  ): Promise<void> {
    await kv.put(subscriptionConfigKey(subscriptionId), JSON.stringify(config));
  }

  async function deleteSubscriptionConfig(subscriptionId: string): Promise<void> {
    await kv.delete(subscriptionConfigKey(subscriptionId));
  }

  /**
   * 订阅此刻生效的配置（只读，不写 KV）。
   * 已迁移订阅只读 `subcfg:<id>` 一次；尚未迁移的历史订阅按旧规则回退 `meta:config` 并按原 `chainIds` 过滤链。
   */
  async function effectiveSubscriptionConfig(
    sub: Pick<StoredSubscription, "id" | "customConfigEnabled" | "chainIds" | "configMigrated">,
    preloadedSubConfig?: SubscriptionConfig | null
  ): Promise<SubscriptionConfig> {
    const subConfig =
      preloadedSubConfig !== undefined ? preloadedSubConfig : await getSubscriptionConfig(sub.id);
    if (sub.configMigrated) {
      return subConfig ?? buildBuiltinDefaultConfig();
    }
    if (sub.customConfigEnabled && subConfig) {
      return filterConfigChainsByLegacyIds(subConfig, sub.chainIds);
    }
    const legacyGlobal = await readLegacyGlobalConfig();
    return resolveConfigFromParts(sub, subConfig, legacyGlobal);
  }

  /**
   * 批量解析多条订阅此刻生效的配置（只读，不写 KV）。
   * 供定时刷新与单源刷新使用：所有订阅配置用一次批量读拿到，历史订阅按需读一次 `meta:config`。
   */
  async function effectiveSubscriptionConfigs(
    subs: ReadonlyArray<
      Pick<StoredSubscription, "id" | "customConfigEnabled" | "chainIds" | "configMigrated">
    >
  ): Promise<Map<string, SubscriptionConfig>> {
    const existingConfigs = await getSubscriptionConfigs(subs.map((item) => item.id));
    const needsLegacy = subs.some(
      (item) => !item.configMigrated && !(item.customConfigEnabled && existingConfigs.has(item.id))
    );
    const legacyGlobal = needsLegacy ? await readLegacyGlobalConfig() : null;
    const resolved = new Map<string, SubscriptionConfig>();
    for (const sub of subs) {
      resolved.set(sub.id, resolveConfigFromParts(sub, existingConfigs.get(sub.id), legacyGlobal));
    }
    return resolved;
  }

  async function ensureAgeToken(
    sub: StoredSubscription,
    keys: string[]
  ): Promise<{ sub: StoredSubscription; changed: boolean }> {
    if (sub.ageTokenHash && sub.ageTokenEnc) return { sub, changed: false };
    const ageToken = generateToken();
    const ageTokenHash = await sha256Hex(ageToken);
    const ageTokenEnc = await encryptString(ageToken, keys[0]);
    return { sub: { ...sub, ageTokenHash, ageTokenEnc }, changed: true };
  }

  /**
   * 惰性补齐历史订阅的独立 ageToken，并完成「全局默认配置 -> 按订阅独立配置」迁移。
   * 迁移时将每条历史订阅当前实际生效的配置写入各自的 `subcfg:<id>`，保留旧 `meta:config` 只读不删以便回滚。
   */
  async function ensureSubscriptionsReady(
    subs: StoredSubscription[]
  ): Promise<{ subs: StoredSubscription[]; configs: Map<string, SubscriptionConfig> }> {
    const keys = requireEncryptionKeys(env);
    const unmigrated = subs.filter((item) => !item.configMigrated);
    const existingConfigs = await getSubscriptionConfigs(subs.map((item) => item.id));
    const needsLegacy = unmigrated.some(
      (item) => !(item.customConfigEnabled && existingConfigs.has(item.id))
    );
    const legacyGlobal = needsLegacy ? await readLegacyGlobalConfig() : null;

    let changed = false;
    const next: StoredSubscription[] = [];
    const configs = new Map<string, SubscriptionConfig>();
    for (const item of subs) {
      const ageChecked = await ensureAgeToken(item, keys);
      let current = ageChecked.sub;
      let itemChanged = ageChecked.changed;

      const currentConfig = existingConfigs.get(current.id);
      if (!current.configMigrated) {
        const materialized = resolveConfigFromParts(current, currentConfig, legacyGlobal);
        await putSubscriptionConfig(current.id, materialized);
        configs.set(current.id, materialized);
        current = stripLegacyConfigFields(current);
        itemChanged = true;
      } else {
        configs.set(current.id, currentConfig ?? buildBuiltinDefaultConfig());
      }

      if (itemChanged) {
        await writeSubscriptionIndexes(current);
        changed = true;
      }
      next.push(current);
    }
    if (changed) await writeSubscriptions(next);
    return { subs: next, configs };
  }

  async function toSubscriptionDto(
    stored: StoredSubscription,
    origin: string,
    config: SubscriptionConfig
  ): Promise<SubscriptionDto> {
    const keys = requireEncryptionKeys(env);
    let token: string;
    let ageToken: string;
    try {
      token = await decryptString(stored.tokenEnc, keys);
      if (!stored.ageTokenEnc) {
        throw new Error("missing ageTokenEnc");
      }
      ageToken = await decryptString(stored.ageTokenEnc, keys);
    } catch {
      throw new ApiError(
        500,
        "INTERNAL_ERROR",
        "订阅数据解密失败，请重新创建订阅（ENCRYPTION_KEY 可能已更换）"
      );
    }
    return {
      id: stored.id,
      name: stored.name,
      sourceIds: stored.sourceIds,
      sourceMode: resolveSourceMode(stored),
      monitorNodeIds: stored.monitorNodeIds ?? [],
      config,
      link: `${origin}/sub/${token}`,
      ageLink: `${origin}/age/${ageToken}`,
      // 创建订阅时 origin 为空，此时不产出半截短链
      ...(stored.shortCode && origin ? { shortLink: `${origin}/s/${stored.shortCode}` } : {}),
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }

  async function toSubscriptionDtos(
    subs: StoredSubscription[],
    origin: string,
    preloadedConfigs?: Map<string, SubscriptionConfig>
  ): Promise<SubscriptionDto[]> {
    const configs = preloadedConfigs ?? (await effectiveSubscriptionConfigs(subs));
    return Promise.all(
      subs.map((item) =>
        toSubscriptionDto(item, origin, configs.get(item.id) ?? buildBuiltinDefaultConfig())
      )
    );
  }

  async function toSubscriptionDtoWithConfig(
    stored: StoredSubscription,
    origin: string
  ): Promise<SubscriptionDto> {
    const config = await effectiveSubscriptionConfig(stored);
    return toSubscriptionDto(stored, origin, config);
  }

  async function listSubscriptions(origin: string): Promise<SubscriptionDto[]> {
    requireEncryptionKeys(env);
    const { subs, configs } = await ensureSubscriptionsReady(await listStoredSubscriptions());
    return toSubscriptionDtos(subs, origin, configs);
  }

  /** 仅调整订阅数组顺序，不改 token、更新时间与缓存。 */
  async function reorderSubscriptions(ids: string[], origin: string): Promise<SubscriptionDto[]> {
    requireEncryptionKeys(env);
    const { subs, configs } = await ensureSubscriptionsReady(await listStoredSubscriptions());
    const stored = reorderByIds(subs, ids);
    await writeSubscriptions(stored);
    return toSubscriptionDtos(stored, origin, configs);
  }

  async function writeSubscriptions(subs: StoredSubscription[]): Promise<void> {
    await kv.put(KEY_SUBS, JSON.stringify(subs));
  }

  function assertSubsVersion(current: StoredSubscription[], baseUpdatedAt?: string): void {
    if (baseUpdatedAt === undefined) return;
    if (baseUpdatedAt !== latestUpdatedAt(current)) {
      throw new ApiError(409, "CONFLICT", "数据已被其他标签页修改，请刷新后重试");
    }
  }

  async function createSubscription(
    input: {
      name: string;
      sourceIds: string[];
      sourceMode?: SubscriptionSourceMode;
      monitorNodeIds?: string[];
      config?: SubscriptionConfig;
    },
    options: { baseUpdatedAt?: string } = {}
  ): Promise<{ dto: SubscriptionDto; token: string; ageToken: string }> {
    const keys = requireEncryptionKeys(env);
    const subs = await listStoredSubscriptions();
    assertSubsVersion(subs, options.baseUpdatedAt);
    const token = generateToken();
    const tokenHash = await sha256Hex(token);
    const ageToken = generateToken();
    const ageTokenHash = await sha256Hex(ageToken);
    const now = new Date().toISOString();
    const initialConfig = input.config ?? buildBuiltinDefaultConfig();
    const stored: StoredSubscription = {
      id: randomId(),
      name: input.name,
      tokenHash,
      tokenEnc: await encryptString(token, keys[0]),
      ageTokenHash,
      ageTokenEnc: await encryptString(ageToken, keys[0]),
      sourceIds: resolveSourceMode(input) === "all" ? [] : input.sourceIds,
      sourceMode: resolveSourceMode(input),
      monitorNodeIds: input.monitorNodeIds ?? [],
      configMigrated: true,
      createdAt: now,
      updatedAt: now,
    };
    subs.push(stored);
    // 先落配置再写主表与索引：避免新订阅已被访问但独立配置尚未落盘
    await putSubscriptionConfig(stored.id, initialConfig);
    await writeSubscriptions(subs);
    await writeSubscriptionIndexes(stored);
    return { dto: await toSubscriptionDto(stored, "", initialConfig), token, ageToken };
  }

  async function deleteSubscription(
    id: string,
    options: { baseUpdatedAt?: string } = {}
  ): Promise<boolean> {
    const subs = await listStoredSubscriptions();
    // 版本校验必须在存在性判断之前，确保其他标签页已删除时也能回 409 触发刷新
    assertSubsVersion(subs, options.baseUpdatedAt);
    const target = subs.find((item) => item.id === id);
    if (!target) return false;
    // 撤销时先失效索引再写主表，确保已删除的链接不会因索引残留继续命中
    await deleteSubscriptionIndexes(target);
    await writeSubscriptions(subs.filter((item) => item.id !== id));
    await Promise.all([
      kv.delete(cacheKey(id)),
      target.shortCode ? kv.delete(shortCodeKey(target.shortCode)) : Promise.resolve(),
      kv.delete(subscriptionConfigKey(id)),
    ]);
    return true;
  }

  /**
   * 轮换 token。短链与 age 专用凭据同样是访问凭据，轮换时一并作废或重签，
   * 确保泄露后的旧链接全部立即失效。
   */
  async function rotateSubscriptionToken(
    id: string,
    origin: string,
    options: { baseUpdatedAt?: string } = {}
  ): Promise<SubscriptionDto | null> {
    const keys = requireEncryptionKeys(env);
    const subs = await listStoredSubscriptions();
    assertSubsVersion(subs, options.baseUpdatedAt);
    const index = subs.findIndex((item) => item.id === id);
    if (index < 0) return null;

    const previous = subs[index];
    const { shortCode } = previous;
    const token = generateToken();
    const tokenHash = await sha256Hex(token);
    const ageToken = generateToken();
    const ageTokenHash = await sha256Hex(ageToken);
    const rotated: StoredSubscription = {
      ...previous,
      tokenHash,
      tokenEnc: await encryptString(token, keys[0]),
      ageTokenHash,
      ageTokenEnc: await encryptString(ageToken, keys[0]),
      updatedAt: new Date().toISOString(),
    };
    delete rotated.shortCode;
    subs[index] = rotated;
    await deleteSubscriptionIndexes(previous);
    await writeSubscriptions(subs);
    await writeSubscriptionIndexes(rotated);
    if (shortCode) await kv.delete(shortCodeKey(shortCode));
    return toSubscriptionDtoWithConfig(rotated, origin);
  }

  /**
   * 更新订阅的名称、所含源、监控白名单与生成配置。链接与 token 保持不变，
   * 改动后清掉该订阅缓存以便按新设置重新生成。
   */
  async function updateSubscription(
    id: string,
    patch: {
      name?: string;
      sourceIds?: string[];
      sourceMode?: SubscriptionSourceMode;
      monitorNodeIds?: string[];
      config?: SubscriptionConfig;
    },
    origin: string,
    options: { baseUpdatedAt?: string } = {}
  ): Promise<SubscriptionDto | null> {
    const subs = await listStoredSubscriptions();
    assertSubsVersion(subs, options.baseUpdatedAt);
    const index = subs.findIndex((item) => item.id === id);
    if (index < 0) return null;

    const previous = subs[index];
    // 只传 sourceIds 的老客户端没有模式概念：沿用当前模式，避免把 explicit 空绑定误解为全部启用源
    const sourceMode = patch.sourceMode ?? resolveSourceMode(previous);
    const nextConfig = patch.config ?? (await effectiveSubscriptionConfig(previous));
    const shouldWriteConfig = patch.config !== undefined || !previous.configMigrated;
    const updated: StoredSubscription = stripLegacyConfigFields({
      ...previous,
      sourceMode,
      sourceIds: sourceMode === "all" ? [] : patch.sourceIds ?? previous.sourceIds,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.monitorNodeIds !== undefined ? { monitorNodeIds: patch.monitorNodeIds } : {}),
      updatedAt: new Date().toISOString(),
    });
    subs[index] = updated;
    if (shouldWriteConfig) await putSubscriptionConfig(id, nextConfig);
    await writeSubscriptionIndexes(updated);
    await writeSubscriptions(subs);
    await kv.delete(cacheKey(id));
    return toSubscriptionDto(updated, origin, nextConfig);
  }

  /** 保存某条订阅独立的生成配置并清掉其订阅缓存。 */
  async function saveSubscriptionConfig(
    id: string,
    config: SubscriptionConfig,
    origin: string
  ): Promise<SubscriptionDto | null> {
    const keys = requireEncryptionKeys(env);
    const subs = await listStoredSubscriptions();
    const index = subs.findIndex((item) => item.id === id);
    if (index < 0) return null;

    const previous = subs[index];
    await putSubscriptionConfig(id, config);
    const ageChecked = await ensureAgeToken(previous, keys);
    let current = ageChecked.sub;
    const needsMetaWrite = ageChecked.changed || !previous.configMigrated;
    if (!previous.configMigrated) {
      current = stripLegacyConfigFields(current);
    }
    if (needsMetaWrite) {
      subs[index] = current;
      await writeSubscriptionIndexes(current);
      await writeSubscriptions(subs);
    }
    await kv.delete(cacheKey(id));
    return toSubscriptionDto(current, origin, config);
  }

  /** 将某条订阅的生成配置恢复为内置默认值并清掉其订阅缓存。 */
  async function resetSubscriptionConfig(
    id: string,
    origin: string
  ): Promise<SubscriptionDto | null> {
    return saveSubscriptionConfig(id, buildBuiltinDefaultConfig(), origin);
  }

  async function findSubscriptionByToken(token: string): Promise<StoredSubscription | null> {
    const tokenHash = await sha256Hex(token);
    const raw = await kv.get(tokenIndexKey(tokenHash), "text");
    if (!raw) return null;
    if (!raw.startsWith("{")) {
      const subs = await listStoredSubscriptions();
      return subs.find((item) => item.id === raw && item.tokenHash === tokenHash) ?? null;
    }
    try {
      const record = JSON.parse(raw) as StoredSubscription;
      if (record && record.tokenHash === tokenHash && typeof record.id === "string") return record;
    } catch {
      // 索引损坏时按未命中处理
    }
    return null;
  }

  async function findSubscriptionByAgeToken(ageToken: string): Promise<StoredSubscription | null> {
    const ageTokenHash = await sha256Hex(ageToken);
    const raw = await kv.get(ageTokenIndexKey(ageTokenHash), "text");
    if (!raw) return null;
    if (!raw.startsWith("{")) {
      const subs = await listStoredSubscriptions();
      return subs.find((item) => item.id === raw && item.ageTokenHash === ageTokenHash) ?? null;
    }
    try {
      const record = JSON.parse(raw) as StoredSubscription;
      if (record && record.ageTokenHash === ageTokenHash && typeof record.id === "string") return record;
    } catch {
      // 索引损坏时按未命中处理
    }
    return null;
  }

  /**
   * 为订阅生成短链。同一订阅最多保留一条，重复调用幂等返回现有短码。
   * 短码是 16 字符 base64url（96 bit 熵），索引 `short:{code}` -> subscriptionId。
   */
  async function createShortLink(
    id: string,
    origin: string,
    options: { baseUpdatedAt?: string } = {}
  ): Promise<SubscriptionDto | null> {
    requireEncryptionKeys(env);
    const subs = await listStoredSubscriptions();
    assertSubsVersion(subs, options.baseUpdatedAt);
    const index = subs.findIndex((item) => item.id === id);
    if (index < 0) return null;

    const previous = subs[index];
    if (previous.shortCode) return toSubscriptionDtoWithConfig(previous, origin);

    let code = "";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = generateShortCode();
      if (await kv.get(shortCodeKey(candidate), "text")) continue;
      code = candidate;
      break;
    }
    if (!code) throw new ApiError(500, "INTERNAL_ERROR", "短链生成失败，请重试");

    // 先占索引再写订阅记录：中途失败最多留下一条指向不存在订阅的索引，
    // findSubscriptionByShortCode 的双条件校验会把它当成未命中。
    await kv.put(shortCodeKey(code), previous.id);
    const updated: StoredSubscription = {
      ...previous,
      shortCode: code,
      updatedAt: new Date().toISOString(),
    };
    subs[index] = updated;
    await writeSubscriptions(subs);
    await writeSubscriptionIndexes(updated);
    return toSubscriptionDtoWithConfig(updated, origin);
  }

  /** 撤销短链：清订阅记录里的短码并删索引。本来没有短链时幂等返回当前状态。 */
  async function revokeShortLink(
    id: string,
    origin: string,
    options: { baseUpdatedAt?: string } = {}
  ): Promise<SubscriptionDto | null> {
    const subs = await listStoredSubscriptions();
    assertSubsVersion(subs, options.baseUpdatedAt);
    const index = subs.findIndex((item) => item.id === id);
    if (index < 0) return null;

    const previous = subs[index];
    if (!previous.shortCode) return toSubscriptionDtoWithConfig(previous, origin);

    const { shortCode } = previous;
    const updated: StoredSubscription = {
      ...previous,
      updatedAt: new Date().toISOString(),
    };
    delete updated.shortCode;
    subs[index] = updated;
    await writeSubscriptionIndexes(updated);
    await writeSubscriptions(subs);
    await kv.delete(shortCodeKey(shortCode));
    return toSubscriptionDtoWithConfig(updated, origin);
  }

  /**
   * 轮换短链：作废旧短码并签发新短码，token 链接保持不变。
   *
   * 与 createShortLink 的幂等语义不同，每次调用都换新码——短链外泄后只需要换分享入口，
   * 已导入的客户端仍可继续用原 token 链接。
   */
  async function rotateShortLink(
    id: string,
    origin: string,
    options: { baseUpdatedAt?: string } = {}
  ): Promise<SubscriptionDto | null> {
    requireEncryptionKeys(env);
    const subs = await listStoredSubscriptions();
    assertSubsVersion(subs, options.baseUpdatedAt);
    const index = subs.findIndex((item) => item.id === id);
    if (index < 0) return null;

    const previous = subs[index];
    const previousCode = previous.shortCode;

    let code = "";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = generateShortCode();
      if (await kv.get(shortCodeKey(candidate), "text")) continue;
      code = candidate;
      break;
    }
    if (!code) throw new ApiError(500, "INTERNAL_ERROR", "短链生成失败，请重试");

    // 先占新索引再写订阅记录：中途失败时记录里仍是旧短码，旧短链继续可用。
    await kv.put(shortCodeKey(code), previous.id);
    const updated: StoredSubscription = {
      ...previous,
      shortCode: code,
      updatedAt: new Date().toISOString(),
    };
    subs[index] = updated;
    await writeSubscriptions(subs);
    await writeSubscriptionIndexes(updated);
    if (previousCode && previousCode !== code) await kv.delete(shortCodeKey(previousCode));
    return toSubscriptionDtoWithConfig(updated, origin);
  }

  /**
   * 按短码解析订阅。索引命中后还要与订阅记录里的 shortCode 对齐，
   * 这样残留索引（例如撤销时的写失败）不会把已经撤销的短链复活。
   */
  async function findSubscriptionByShortCode(code: string): Promise<StoredSubscription | null> {
    if (!SHORT_CODE_PATTERN.test(code)) return null;
    const id = await kv.get(shortCodeKey(code), "text");
    if (!id) return null;
    const subs = await listStoredSubscriptions();
    return subs.find((item) => item.id === id && item.shortCode === code) ?? null;
  }

  /**
   * 快照与缓存和源 payload 用同一套加密：KV 里不得留明文 server / port / 密码。
   * 读不出来（升级前的明文记录、ENCRYPTION_KEY 变更）按未命中处理，由调用方重新抓取/生成。
   */
  async function getSnapshot(sourceId: string): Promise<SnapshotRecord | null> {
    const keys = requireEncryptionKeys(env);
    const raw = await kv.get(snapshotKey(sourceId), "text");
    return decryptJson<SnapshotRecord>(snapshotKey(sourceId), raw, keys);
  }

  /**
   * 批量读取多个源的快照，返回与 sourceIds 等长的数组（缺失为 null）。
   * 走 KV 批量读：N 个源只消耗 ⌈N/100⌉ 次外部操作，而不是 N 次串行往返。
   *
   * 记录是密文，所以批量读取 `text`、解密在本地做（每片仍只算 1 次操作）。
   * 不要为了「拿到对象」退回逐 key 的 `kv.get(key, "json")`——那会变成 N 次往返。
   */
  async function getSnapshots(sourceIds: string[]): Promise<Array<SnapshotRecord | null>> {
    if (sourceIds.length === 0) return [];
    const keys = requireEncryptionKeys(env);

    const chunks: string[][] = [];
    for (let index = 0; index < sourceIds.length; index += KV_BULK_READ_LIMIT) {
      chunks.push(sourceIds.slice(index, index + KV_BULK_READ_LIMIT));
    }

    const maps = await Promise.all(
      chunks.map((chunk) => kv.get(chunk.map((key) => snapshotKey(key)), "text"))
    );

    const values = new Map<string, string | null>();
    for (const map of maps) {
      for (const [key, value] of map) values.set(key, value);
    }

    return Promise.all(
      sourceIds.map((id) => decryptJson<SnapshotRecord>(snapshotKey(id), values.get(snapshotKey(id)), keys))
    );
  }

  async function putSnapshot(record: SnapshotRecord): Promise<void> {
    const keys = requireEncryptionKeys(env);
    await kv.put(snapshotKey(record.sourceId), await encryptJson(record, keys), {
      expirationTtl: TTL_SNAPSHOT,
    });
  }

  async function deleteSnapshot(sourceId: string): Promise<void> {
    await kv.delete(snapshotKey(sourceId));
  }

  async function getCache(subId: string): Promise<CacheRecord | null> {
    const keys = requireEncryptionKeys(env);
    const raw = await kv.get(cacheKey(subId), "text");
    return decryptJson<CacheRecord>(cacheKey(subId), raw, keys);
  }

  async function putCache(record: CacheRecord): Promise<void> {
    const keys = requireEncryptionKeys(env);
    await kv.put(cacheKey(record.subscriptionId), await encryptJson(record, keys), {
      expirationTtl: TTL_CACHE,
    });
  }

  async function deleteCache(subId: string): Promise<void> {
    await kv.delete(cacheKey(subId));
  }

  async function getStatus(): Promise<StatusRecord | null> {
    return readJson<StatusRecord>(kv, KEY_STATUS);
  }

  async function putStatus(status: StatusRecord): Promise<void> {
    await kv.put(KEY_STATUS, JSON.stringify(status));
  }

  /**
   * 新版本检测缓存（`meta:update-check`）。
   * 只缓存版本号本身，TTL 6 小时；过期或缺失都按未命中处理，由调用方决定是否重新抓。
   */
  async function getUpdateCheck(): Promise<UpdateCheckRecord | null> {
    return readJson<UpdateCheckRecord>(kv, KEY_UPDATE_CHECK);
  }

  async function putUpdateCheck(record: UpdateCheckRecord): Promise<void> {
    await kv.put(KEY_UPDATE_CHECK, JSON.stringify(record), { expirationTtl: TTL_UPDATE_CHECK });
  }

  /** 抢刷新锁并在短延迟后回读校验，发现被其他实例覆盖则按竞争失败返回 false 且不删对方的锁。 */
  async function acquireLock(owner: string): Promise<boolean> {
    const existing = await kv.get(KEY_LOCK, "text");
    if (existing) return false;
    await kv.put(KEY_LOCK, owner, { expirationTtl: TTL_LOCK });
    await sleep(LOCK_SETTLE_MS);
    return (await kv.get(KEY_LOCK, "text")) === owner;
  }

  async function releaseLock(owner: string): Promise<void> {
    const existing = await kv.get(KEY_LOCK, "text");
    if (existing === owner) await kv.delete(KEY_LOCK);
  }

  /** 返回当前刷新锁的持有者，没有锁时返回 null。 */
  async function getLockOwner(): Promise<string | null> {
    return (await kv.get(KEY_LOCK, "text")) || null;
  }

  /** 读取单条源解密后的激活凭据，仅在后台刷新链路使用，禁止通过管理接口返回。 */
  async function getSourceActivationCredentials(sourceId: string): Promise<{
    productUrl: string;
    username: string;
    password: string;
    flaresolverrUrl?: string;
    byparrUrl?: string;
    fetcherUrl?: string;
  } | null> {
    const keys = requireEncryptionKeys(env);
    const stored = await listStoredSources();
    const target = stored.find((item) => item.id === sourceId);
    if (!target?.activation?.enabled || !target.activation.passwordEnc) return null;
    try {
      const password = await decryptString(target.activation.passwordEnc, keys);
      if (!password) return null;
      return {
        productUrl: target.activation.productUrl,
        username: target.activation.username,
        password,
        ...(target.activation.flaresolverrUrl
          ? { flaresolverrUrl: target.activation.flaresolverrUrl }
          : {}),
        ...(target.activation.byparrUrl ? { byparrUrl: target.activation.byparrUrl } : {}),
        ...(target.activation.fetcherUrl ? { fetcherUrl: target.activation.fetcherUrl } : {}),
      };
    } catch {
      return null;
    }
  }

  async function getActivationSession(sourceId: string): Promise<FlowerCloudSessionRecord | null> {
    const keys = requireEncryptionKeys(env);
    const raw = await kv.get(activationSessionKey(sourceId), "text");
    return decryptJson<FlowerCloudSessionRecord>(activationSessionKey(sourceId), raw, keys);
  }

  async function putActivationSession(sourceId: string, record: FlowerCloudSessionRecord): Promise<void> {
    const keys = requireEncryptionKeys(env);
    await kv.put(activationSessionKey(sourceId), await encryptJson(record, keys), {
      expirationTtl: TTL_ACTIVATION_SESSION,
    });
  }

  async function deleteActivationSession(sourceId: string): Promise<void> {
    await kv.delete(activationSessionKey(sourceId));
  }

  return {
    listSources,
    listSourceSummaries,
    listStoredSources,
    listStoredSubscriptions,
    saveSources,
    reorderSources,
    getSourceActivationCredentials,
    getActivationSession,
    putActivationSession,
    deleteActivationSession,
    listSubscriptions,
    reorderSubscriptions,
    createSubscription,
    deleteSubscription,
    updateSubscription,
    rotateSubscriptionToken,
    findSubscriptionByToken,
    findSubscriptionByAgeToken,
    createShortLink,
    revokeShortLink,
    rotateShortLink,
    findSubscriptionByShortCode,
    getSubscriptionConfig,
    getSubscriptionConfigs,
    putSubscriptionConfig,
    deleteSubscriptionConfig,
    saveSubscriptionConfig,
    resetSubscriptionConfig,
    effectiveSubscriptionConfig,
    effectiveSubscriptionConfigs,
    getSnapshot,
    getSnapshots,
    putSnapshot,
    deleteSnapshot,
    getCache,
    putCache,
    deleteCache,
    getStatus,
    putStatus,
    acquireLock,
    releaseLock,
    getLockOwner,
    getUpdateCheck,
    putUpdateCheck,
  };
}

export type Store = ReturnType<typeof createStore>;


