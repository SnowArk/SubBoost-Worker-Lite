/**
 * 节点 → 分享链接（v2ray 系订阅格式）。
 *
 * 与 `parser/protocols/*` 互为逆运算：解析器把 `ss://` / `vmess://` 等链接读成节点，
 * 这里把节点写回同一种链接，供 v2rayN / v2rayNG / Shadowrocket 等只认分享链接的客户端导入。
 *
 * 设计约定（改之前先读）：
 * - 只输出**确定等价**的字段。拿不准的字段宁可不写，也不写错——错误的分享链接会
 *   表现为「导入成功但连不上」，比直接拒绝更难排查。
 * - 名称一律 `encodeURIComponent`（fragment 里 `#` 与空格必须编码）。
 * - `ss://` 的 userinfo 用标准 base64 并去掉 `=` 填充（SIP002 + v2rayN `ToUri` 的写法）。
 * - 无法表达的节点（wireguard / snell / mieru / direct、socks4、socks5+TLS 等）返回 null，由调用方跳过。
 */
import type { ParsedNode } from "@subboost/core/types/node";
import { normalizeCertificateFingerprint } from "@subboost/core/mihomo/certificate-fingerprint";
import { isInfoNodePlaceholder } from "./info-node-placeholder";

/** 分享链接的协议集合：与 `FmtHandler.ResolveConfig` 认识的 scheme 保持一致 */
export type ShareLinkScheme = "ss" | "ssr" | "vmess" | "vless" | "trojan" | "hysteria2" | "tuic" | "socks" | "http" | "https";

function toBase64(text: string): string {
  if (typeof Buffer !== "undefined") return Buffer.from(text, "utf8").toString("base64");
  if (typeof TextEncoder !== "function" || typeof btoa !== "function") {
    throw new Error("当前环境不支持 Base64 编码");
  }
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** SIP002 的 userinfo 不带填充，客户端会自行补齐 */
function toBase64Unpadded(text: string): string {
  return toBase64(text).replace(/=+$/u, "");
}

/**
 * url-safe 且去填充的 Base64。
 *
 * 标准 Base64 里的 `/` 会截断 URI 的 authority（客户端与我们的解析器都会读成
 * 「没有端口」而把整条链接丢掉），所以放在 authority 里的 Base64 一律用 `-` / `_` 变体：
 * v2rayN 的 `Utils.Base64Decode` 与我们的 `decodeBase64` 都认。
 */
function toUrlSafeBase64Unpadded(text: string): string {
  return toBase64Unpadded(text).replace(/\+/gu, "-").replace(/\//gu, "_");
}

// ---------------------------------------------------------------------------
// SOCKS5
// ---------------------------------------------------------------------------

/**
 * SOCKS 的写法（改之前先看）：
 *
 * v2rayN 的 `SocksFmt.ToUri` 输出 `socks://<base64(Username:Password)>@host:port#名称`，
 * 导入侧 `ResolveSocksNew` 先 `UrlDecode` 再 `Utils.Base64Decode` 还原用户名/密码。
 * 这里用 url-safe 去填充变体（见 `toUrlSafeBase64Unpadded`）：标准 base64 里一旦出现
 * `/`，URI 的 authority 就被截断，v2rayN 与我们的解析器都会读成「没有端口」而整条丢。
 *
 * 只表达 socks5：v2rayN 的 SOCKS 类型没有 socks4 与 TLS 语义，写出去会被当成明文 socks5
 * 「导入成功但连不上」，宁可继续跳过。
 */
function buildSocksLink(node: Record<string, unknown>, name: string): string {
  const server = readString(node.server);
  const port = Number(node.port);
  if (!server || !Number.isFinite(port) || port <= 0) {
    throw new Error("SOCKS 节点缺少 server / port");
  }

  const username = readString(node.username);
  const password = readString(node.password);
  const userInfo = toUrlSafeBase64Unpadded(`${username}:${password}`);
  return `socks://${userInfo}@${formatHost(server)}:${port}#${encodeURIComponent(name)}`;
}

// ---------------------------------------------------------------------------
// HTTP / HTTPS 代理
// ---------------------------------------------------------------------------

/**
 * HTTP(S) 代理的写法（改之前先看）：
 *
 * - 用标准 URL 形态：`http(s)://用户名:密码@地址:端口?sni=…#名称`。`https` 的 TLS 语义由 scheme
 *   本身承载，塞不进查询串。
 * - v2rayN 的 `FmtHandler.Resolve` 没有 HTTP 分支，根本不吃 `http://` 链接（它的 HTTP 类型
 *   只能走 `v2rayn://` 内部格式，而那种格式没有 TLS 字段）。所以这里不追求 v2rayN 兼容：
 *   写一条会被当成明文 HTTP 的链接比不写更糟。
 * - 本仓库解析器与 subconverter 都认标准 URL 形态，往返可验证。
 * - `sni` / `skip-cert-verify` / `headers` 用查询串带走，解析侧的 `applyStandardUrlQueryParams`
 *   会把它们读回节点；其余扩展字段不写，宁缺不错。
 *
 * 注意：mihomo 里 `type: http` 且 `tls: true` 与 `type: https` 等价，这里统一输出成 `https://`，
 * 再解析回来会变成 `type: https`（语义相同，字面不同）。
 */
function buildHttpProxyLink(
  node: Record<string, unknown>,
  name: string,
  scheme: "http" | "https"
): string {
  const server = readString(node.server);
  const port = Number(node.port);
  if (!server || !Number.isFinite(port) || port <= 0) {
    throw new Error("HTTP 代理节点缺少 server / port");
  }

  const username = readString(node.username);
  const password = readString(node.password);
  const auth = username
    ? `${encodeURIComponent(username)}${password ? `:${encodeURIComponent(password)}` : ""}@`
    : "";

  const headers = readRecord(node.headers);
  const query = buildQuery([
    ["sni", readString(node.sni)],
    ["allowInsecure", node["skip-cert-verify"] === true ? "1" : ""],
    ["headers", Object.keys(headers).length > 0 ? JSON.stringify(headers) : ""],
  ]);

  return `${scheme}://${auth}${formatHost(server)}:${port}${query}#${encodeURIComponent(name)}`;
}

/** IPv6 字面量在 authority 里必须带方括号 */
function formatHost(server: string): string {
  const host = server.trim();
  if (host.startsWith("[") && host.endsWith("]")) return host;
  return host.includes(":") ? `[${host}]` : host;
}

/**
 * 读取要写进查询串的标量。
 *
 * `hop-interval`、`request-timeout` 这类字段在节点里是 number，客户端参数却要求字符串；
 * 只认字符串会把它们整条丢掉，导入后表现为「参数没了、连不上」。
 */
function readString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 只保留非空参数，避免生成 `key=` 这种会被客户端当成空值覆盖的写法 */
function buildQuery(params: Array<[string, string]>): string {
  const parts: string[] = [];
  for (const [key, value] of params) {
    const text = value.trim();
    if (!text) continue;
    parts.push(`${key}=${encodeURIComponent(text)}`);
  }
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

/** 查询串里的 `,` 在 alpn 这类多值参数里应保留原样，故单独编码规则 */
function joinList(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item) => readString(item)).filter(Boolean).join(",");
  }
  return readString(value);
}

// ---------------------------------------------------------------------------
// Shadowsocks（SIP002）
// ---------------------------------------------------------------------------

/**
 * Clash 的 `plugin: obfs` + `plugin-opts: {mode, host}` → SIP002 的
 * `plugin=obfs-local;obfs=<mode>;obfs-host=<host>`。
 *
 * 注意：v2rayN 的 `ShadowsocksFmt.ResolveSip002` 只还原 `obfs=http`，
 * `obfs=tls` 会被丢弃。这里仍按协议如实输出，客户端支不支持由客户端决定，
 * 不在生成侧伪造一个不同的 mode。
 */
function buildSsPluginParam(plugin: string, opts: Record<string, unknown>): string {
  const name = plugin.toLowerCase();
  if (name === "obfs" || name === "obfs-local" || name === "simple-obfs") {
    const mode = readString(opts.mode) || readString(opts.obfs);
    const host = readString(opts.host) || readString(opts["obfs-host"]);
    const parts = ["obfs-local"];
    if (mode) parts.push(`obfs=${mode}`);
    if (host) parts.push(`obfs-host=${host}`);
    return parts.join(";");
  }

  // v2ray-plugin / gost-plugin：把键值对原样展开
  const parts = [name];
  for (const [rawKey, rawValue] of Object.entries(opts)) {
    const key = rawKey.trim();
    if (!key) continue;
    if (rawValue === true) {
      parts.push(key);
      continue;
    }
    if (rawValue === false || rawValue === undefined || rawValue === null) continue;
    const value = readString(rawValue);
    if (!value) continue;
    // SIP002 要求 `;` `=` `\` 转义
    parts.push(`${key}=${value.replace(/([;=\\])/gu, "\\$1")}`);
  }
  return parts.join(";");
}

function buildSsLink(node: Record<string, unknown>, name: string): string {
  const cipher = readString(node.cipher);
  const secret = readString(node["password"]);
  const server = readString(node.server);
  const port = Number(node.port);
  if (!cipher || !secret || !server || !Number.isFinite(port) || port <= 0) {
    throw new Error("SS 节点缺少 cipher / password / server / port");
  }

  const userInfo = toBase64Unpadded(`${cipher}:${secret}`);
  const plugin = readString(node.plugin);
  const query: string[] = [];
  if (plugin) {
    const pluginParam = buildSsPluginParam(plugin, readRecord(node["plugin-opts"]));
    query.push(`plugin=${encodeURIComponent(pluginParam)}`);
  }
  if (node["udp-over-tcp"] === true) query.push("uot=1");
  if (node.tfo === true) query.push("tfo=1");

  const suffix = query.length > 0 ? `/?${query.join("&")}` : "";
  return `ss://${userInfo}@${formatHost(server)}:${port}${suffix}#${encodeURIComponent(name)}`;
}

// ---------------------------------------------------------------------------
// VMess（v2rayN / v2rayN-G 通用的 base64(JSON) 形态）
// ---------------------------------------------------------------------------

/** Clash 的 transport + opts → vmess JSON 的 net / host / path / type */
function vmessTransportFields(node: Record<string, unknown>): {
  net: string;
  host?: string;
  path?: string;
  type?: string;
  serviceName?: string;
  method?: string;
  mode?: string;
  authority?: string;
} {
  const network = readString(node.network) || "tcp";

  if (network === "ws") {
    const wsOpts = readRecord(node["ws-opts"]);
    const headers = readRecord(wsOpts.headers);
    const host = readString(headers.Host) || readString(headers.host);
    const path = readString(wsOpts.path);
    const isHttpUpgrade = wsOpts["v2ray-http-upgrade"] === true;
    return {
      net: isHttpUpgrade ? "httpupgrade" : "ws",
      ...(host ? { host } : {}),
      ...(path ? { path } : {}),
    };
  }

  if (network === "h2") {
    const h2Opts = readRecord(node["h2-opts"]);
    return {
      net: "h2",
      ...(joinList(h2Opts.host) ? { host: joinList(h2Opts.host) } : {}),
      ...(readString(h2Opts.path) ? { path: readString(h2Opts.path) } : {}),
    };
  }

  if (network === "grpc") {
    const grpcOpts = readRecord(node["grpc-opts"]);
    return {
      net: "grpc",
      ...(readString(grpcOpts["grpc-service-name"])
        ? { path: readString(grpcOpts["grpc-service-name"]) }
        : {}),
      ...(readString(grpcOpts._grpcType) ? { mode: readString(grpcOpts._grpcType) } : {}),
      ...(readString(grpcOpts._grpcAuthority) ? { authority: readString(grpcOpts._grpcAuthority) } : {}),
    };
  }

  if (network === "http") {
    const httpOpts = readRecord(node["http-opts"]);
    const headers = readRecord(httpOpts.headers);
    const hostList = headers.Host ?? headers.host;
    return {
      // vmess 的 http 伪装在 JSON 里是 net=tcp + type=http
      net: "tcp",
      type: "http",
      ...(joinList(hostList) ? { host: joinList(hostList) } : {}),
      ...(joinList(httpOpts.path) ? { path: joinList(httpOpts.path) } : {}),
      ...(readString(httpOpts.method) ? { method: readString(httpOpts.method) } : {}),
    };
  }

  return { net: "tcp" };
}

function buildVmessLink(node: Record<string, unknown>, name: string): string {
  const uuid = readString(node.uuid);
  const server = readString(node.server);
  const port = Number(node.port);
  if (!uuid || !server || !Number.isFinite(port) || port <= 0) {
    throw new Error("VMess 节点缺少 uuid / server / port");
  }

  const transport = vmessTransportFields(node);
  const tls = node.tls === true;
  const payload: Record<string, unknown> = {
    v: "2",
    ps: name,
    add: server,
    port: String(port),
    id: uuid,
    aid: String(Number(node.alterId ?? node.aid ?? 0) || 0),
    scy: readString(node.cipher) || "auto",
    net: transport.net,
  };
  if (transport.host) payload.host = transport.host;
  if (transport.path) payload.path = transport.path;
  if (transport.type) payload.type = transport.type;
  if (transport.method) payload.method = transport.method;
  if (transport.mode) payload.mode = transport.mode;
  if (transport.authority) payload.authority = transport.authority;
  if (tls) {
    payload.tls = "tls";
    const sni = readString(node.servername);
    if (sni) payload.sni = sni;
    const alpn = joinList(node.alpn);
    if (alpn) payload.alpn = alpn;
    const fp = readString(node["client-fingerprint"]);
    if (fp) payload.fp = fp;
  }
  if (node["skip-cert-verify"] === true) payload.allowInsecure = "1";
  const packetEncoding = readString(node["packet-encoding"]);
  if (packetEncoding) payload.packetEncoding = packetEncoding;
  if (node["authenticated-length"] === true) payload.authenticatedLength = "1";
  if (node["global-padding"] === true) payload.globalPadding = "1";

  return `vmess://${toBase64(JSON.stringify(payload))}`;
}

// ---------------------------------------------------------------------------
// VLESS
// ---------------------------------------------------------------------------

function buildVlessLink(node: Record<string, unknown>, name: string): string {
  const uuid = readString(node.uuid);
  const server = readString(node.server);
  const port = Number(node.port);
  if (!uuid || !server || !Number.isFinite(port) || port <= 0) {
    throw new Error("VLESS 节点缺少 uuid / server / port");
  }

  const reality = readRecord(node["reality-opts"]);
  const realityPublicKey = readString(reality["public-key"]);
  const tls = node.tls === true;
  const security = realityPublicKey ? "reality" : tls ? "tls" : "none";
  const network = readString(node.network) || "tcp";

  let type = network;
  let path = "";
  let host = "";
  let serviceName = "";
  let mode = "";
  let authority = "";

  if (network === "ws") {
    const wsOpts = readRecord(node["ws-opts"]);
    const headers = readRecord(wsOpts.headers);
    path = readString(wsOpts.path);
    host = readString(headers.Host) || readString(headers.host);
    if (wsOpts["v2ray-http-upgrade"] === true) type = "httpupgrade";
  } else if (network === "h2") {
    const h2Opts = readRecord(node["h2-opts"]);
    path = readString(h2Opts.path);
    host = joinList(h2Opts.host);
  } else if (network === "grpc") {
    const grpcOpts = readRecord(node["grpc-opts"]);
    serviceName = readString(grpcOpts["grpc-service-name"]);
    mode = readString(grpcOpts._grpcType);
    authority = readString(grpcOpts._grpcAuthority);
  } else if (network === "http") {
    const httpOpts = readRecord(node["http-opts"]);
    const headers = readRecord(httpOpts.headers);
    type = "http";
    path = joinList(httpOpts.path);
    host = joinList(headers.Host ?? headers.host);
  } else if (network === "xhttp") {
    const xhttpOpts = readRecord(node["xhttp-opts"]);
    path = readString(xhttpOpts.path);
    host = readString(xhttpOpts.host);
    mode = readString(xhttpOpts.mode);
  }

  const query = buildQuery([
    ["encryption", readString(node.encryption) || "none"],
    ["security", security],
    ["type", type],
    ["sni", tls || realityPublicKey ? readString(node.servername) : ""],
    ["fp", readString(node["client-fingerprint"])],
    ["alpn", joinList(node.alpn)],
    ["flow", readString(node.flow)],
    ["pbk", realityPublicKey],
    ["sid", readString(reality["short-id"])],
    ["spx", readString(reality._spiderX ?? reality["spider-x"])],
    ["path", path],
    ["host", host],
    ["serviceName", serviceName],
    ["mode", mode],
    ["authority", authority],
    ["packet-encoding", readString(node["packet-encoding"])],
    ["allowInsecure", node["skip-cert-verify"] === true ? "1" : ""],
    ["tfo", node.tfo === true ? "1" : ""],
  ]);

  return `vless://${encodeURIComponent(uuid)}@${formatHost(server)}:${port}${query}#${encodeURIComponent(name)}`;
}

// ---------------------------------------------------------------------------
// Trojan
// ---------------------------------------------------------------------------

function buildTrojanLink(node: Record<string, unknown>, name: string): string {
  const secret = readString(node["password"]);
  const server = readString(node.server);
  const port = Number(node.port);
  if (!secret || !server || !Number.isFinite(port) || port <= 0) {
    throw new Error("Trojan 节点缺少 password / server / port");
  }

  const network = readString(node.network) || "tcp";
  let type = network;
  let path = "";
  let host = "";
  let serviceName = "";
  let mode = "";
  let authority = "";

  if (network === "ws") {
    const wsOpts = readRecord(node["ws-opts"]);
    const headers = readRecord(wsOpts.headers);
    path = readString(wsOpts.path);
    host = readString(headers.Host) || readString(headers.host);
    if (wsOpts["v2ray-http-upgrade"] === true) type = "httpupgrade";
  } else if (network === "grpc") {
    const grpcOpts = readRecord(node["grpc-opts"]);
    serviceName = readString(grpcOpts["grpc-service-name"]);
    mode = readString(grpcOpts._grpcType);
    authority = readString(grpcOpts._grpcAuthority);
  }

  const query = buildQuery([
    ["security", "tls"],
    ["type", type],
    ["sni", readString(node.sni)],
    ["alpn", joinList(node.alpn)],
    ["fp", readString(node["client-fingerprint"])],
    ["path", path],
    ["host", host],
    ["serviceName", serviceName],
    ["mode", mode],
    ["authority", authority],
    ["allowInsecure", node["skip-cert-verify"] === true ? "1" : ""],
  ]);

  return `trojan://${encodeURIComponent(secret)}@${formatHost(server)}:${port}${query}#${encodeURIComponent(name)}`;
}

// ---------------------------------------------------------------------------
// Hysteria2
// ---------------------------------------------------------------------------

/**
 * 端口跳跃与指纹的写法（改之前先看）：
 *
 * - 端口跳跃：官方 URI 规范把多端口写在 authority 的端口段（`host:443,20000-30000`），
 *   但 v2rayN 的 `Utils.TryUri` 解析不了带逗号的端口，会把整条节点丢掉。v2rayN / v2rayNG
 *   读的是 `mport` 查询参数（`Hysteria2Fmt.ResolveHy2UriQuery`），所以这里写 `mport`；
 *   本仓库自己的解析器同样认 `mport`（`ports` 只是 mihomo YAML 的键名，URI 里没人读）。
 * - 证书指纹：`pinSHA256` 是官方规范与 v2rayN `Hysteria2Fmt` 都在读的键，只写合法的
 *   sha256（64 位十六进制）。
 * - uTLS 客户端指纹（chrome 这类别名）走 `fp`，v2rayN 读进 `Fingerprint`；两者语义不同，
 *   不能互换：把别名写进 `pinSHA256` 会让客户端拿它比对证书，直接连不上。
 */
function buildHysteria2Link(node: Record<string, unknown>, name: string): string {
  const secret = readString(node["password"]);
  const server = readString(node.server);
  const port = Number(node.port);
  if (!secret || !server || !Number.isFinite(port) || port <= 0) {
    throw new Error("Hysteria2 节点缺少 password / server / port");
  }

  const certPin = normalizeCertificateFingerprint(node.fingerprint);
  const query = buildQuery([
    ["sni", readString(node.sni)],
    ["alpn", joinList(node.alpn)],
    ["obfs", readString(node.obfs)],
    ["obfs-password", readString(node["obfs-password"])],
    ["up", readString(node.up)],
    ["down", readString(node.down)],
    ["mport", readString(node.ports)],
    ["hop-interval", readString(node["hop-interval"])],
    ["pinSHA256", certPin ?? ""],
    ["fp", certPin ? "" : readString(node.fingerprint)],
    ["insecure", node["skip-cert-verify"] === true ? "1" : ""],
  ]);

  return `hysteria2://${encodeURIComponent(secret)}@${formatHost(server)}:${port}${query}#${encodeURIComponent(name)}`;
}

// ---------------------------------------------------------------------------
// TUIC
// ---------------------------------------------------------------------------

function buildTuicLink(node: Record<string, unknown>, name: string): string {
  const server = readString(node.server);
  const port = Number(node.port);
  const token = readString(node.token);
  const uuid = readString(node.uuid);
  const secret = readString(node["password"]);
  if (!server || !Number.isFinite(port) || port <= 0) {
    throw new Error("TUIC 节点缺少 server / port");
  }
  if (!token && (!uuid || !secret)) {
    throw new Error("TUIC 节点缺少 token 或 uuid + password");
  }

  const userInfo = token
    ? encodeURIComponent(token)
    : `${encodeURIComponent(uuid)}:${encodeURIComponent(secret)}`;

  const query = buildQuery([
    ["congestion_control", readString(node["congestion-controller"])],
    ["udp_relay_mode", readString(node["udp-relay-mode"])],
    ["sni", readString(node.sni)],
    ["alpn", joinList(node.alpn)],
    ["allow_insecure", node["skip-cert-verify"] === true ? "1" : ""],
    ["disable_sni", node["disable-sni"] === true ? "1" : ""],
    ["reduce_rtt", node["reduce-rtt"] === true ? "1" : ""],
    ["fast_open", node.tfo === true ? "1" : ""],
    ["request_timeout", readString(node["request-timeout"])],
    ["heartbeat_interval", readString(node["heartbeat-interval"])],
    ["max_open_streams", readString(node["max-open-streams"])],
    ["max_idle_time", readString(node["max-idle-time"])],
  ]);

  return `tuic://${userInfo}@${formatHost(server)}:${port}${query}#${encodeURIComponent(name)}`;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * 把一个节点序列化成分享链接。
 *
 * 返回 `null` 表示该节点无法用分享链接表达（wireguard / snell / mieru / direct、socks4 …），
 * 调用方应跳过而不是编造一条。
 */
export function buildNodeShareLink(node: ParsedNode | Record<string, unknown>): string | null {
  const record = node as Record<string, unknown>;
  if (isInfoNodePlaceholder(record)) return null;
  const type = readString(record.type).toLowerCase();
  // 名称保持原文：URI 的 fragment 由各构造器编码，vmess 的 `ps` 直接写原文（JSON 自带 UTF-8）
  const name = readString(record.name) || readString(record.server) || "节点";

  try {
    switch (type) {
      case "ss":
        return buildSsLink(record, name);
      case "vmess":
        return buildVmessLink(record, name);
      case "vless":
        return buildVlessLink(record, name);
      case "trojan":
        return buildTrojanLink(record, name);
      case "hysteria2":
        return buildHysteria2Link(record, name);
      case "tuic":
        return buildTuicLink(record, name);
      case "socks5":
        // socks5 + TLS 表达不了：分享链接没有 tls 开关，写成明文 socks5 会「导入成功但连不上」
        if (record.tls === true) return null;
        return buildSocksLink(record, name);
      case "http":
      case "https": {
        // mihomo 里 `type: http` + `tls: true` 与 https 等价
        const tls = type === "https" || record.tls === true;
        return buildHttpProxyLink(record, name, tls ? "https" : "http");
      }
      default:
        return null;
    }
  } catch {
    // 字段不全或非法：宁可少一条，也不要生成连不上的链接
    return null;
  }
}

export type ShareLinkBuildResult = {
  /** 一行一个分享链接，顺序与输入一致 */
  links: string[];
  /** 无法用分享链接表达、被跳过的节点数 */
  skipped: number;
};

/** 批量转换；跳过不可表达的节点并统计数量 */
export function buildNodeShareLinks(nodes: readonly ParsedNode[]): ShareLinkBuildResult {
  const links: string[] = [];
  let skipped = 0;
  for (const node of nodes) {
    const link = buildNodeShareLink(node);
    if (link) links.push(link);
    else skipped += 1;
  }
  return { links, skipped };
}

/**
 * 生成 v2ray 系订阅内容：一行一个分享链接，整体 Base64。
 *
 * v2rayN 的 `AddBatchServers` 第一步就是 `IsBase64String`，命中后解码逐行解析，
 * 因此这里的换行必须是 `\n`（客户端按行切分）。
 */
export function buildBase64Subscription(nodes: readonly ParsedNode[]): ShareLinkBuildResult & { body: string } {
  const { links, skipped } = buildNodeShareLinks(nodes);
  return {
    links,
    skipped,
    body: toBase64(links.join("\n")),
  };
}
