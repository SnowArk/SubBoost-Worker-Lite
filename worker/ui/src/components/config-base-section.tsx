/**
 * 生成配置 → 基础和 DNS 配置。
 *
 * 与原版 subboost 的「基础和DNS配置」保持一致：提供可编辑的 YAML 区域来接管
 * mixed-port / allow-lan / dns / tun / hosts / sniffer 等顶层配置；
 * 留空时由上方的「混合端口」「允许局域网连接」与「规则模式」自动生成默认基础段与防泄露 DNS。
 */
import * as React from "react";
import { FileCode2, RotateCcw } from "lucide-react";
import { buildDefaultBaseConfigYaml, validateBaseConfigYaml } from "@subboost/core/config/base-yaml";
import { DEFAULT_SUBBOOST_CONFIG } from "@subboost/core/config/defaults";
import { resolveRuleMode } from "@subboost/core/generator/dns";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { Icon } from "@subboost/ui/components/ui/icon";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { Textarea } from "@subboost/ui/components/ui/textarea";
import { cn } from "@subboost/ui/lib/utils";
import type { ConfigRecord } from "../lib/rule-editor";

export type ConfigBaseSectionProps = {
  config: ConfigRecord;
  previewError?: string | null;
  onChange: (next: ConfigRecord) => void;
};

function readMixedPort(config: ConfigRecord): number {
  const raw = config.mixedPort;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 65535
    ? raw
    : DEFAULT_SUBBOOST_CONFIG.mixedPort;
}

function readAllowLan(config: ConfigRecord): boolean {
  return typeof config.allowLan === "boolean" ? config.allowLan : DEFAULT_SUBBOOST_CONFIG.allowLan;
}

const BASE_YAML_PLACEHOLDER = `# 留空时自动生成默认基础段与 DNS；需要自定义可点击右上角「填入默认模板」后修改
mixed-port: ${DEFAULT_SUBBOOST_CONFIG.mixedPort}
allow-lan: ${DEFAULT_SUBBOOST_CONFIG.allowLan}
mode: rule
log-level: info
unified-delay: true
tcp-concurrent: true

dns:
  enable: true
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  nameserver:
    - https://1.1.1.1/dns-query#disable-ipv6=true`;

export function ConfigBaseSection({ config, previewError = null, onChange }: ConfigBaseSectionProps) {
  const mixedPort = readMixedPort(config);
  const allowLan = readAllowLan(config);
  const ruleMode = resolveRuleMode(config);
  const dnsYaml = typeof config.dnsYaml === "string" ? config.dnsYaml : "";
  const hasCustomYaml = dnsYaml.trim().length > 0;

  const [portText, setPortText] = React.useState(() => String(mixedPort));
  const [portError, setPortError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setPortText(String(mixedPort));
    setPortError(null);
  }, [mixedPort]);

  const yamlError = React.useMemo(() => validateBaseConfigYaml(dnsYaml), [dnsYaml]);
  const effectiveYamlError =
    yamlError ?? (hasCustomYaml && previewError && previewError.startsWith("基础和 DNS 配置") ? previewError : null);

  const handlePortChange = (rawValue: string) => {
    setPortText(rawValue);
    const trimmed = rawValue.trim();
    if (!/^\d+$/u.test(trimmed)) {
      setPortError("混合端口需为 1–65535 的整数");
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      setPortError("混合端口需为 1–65535 的整数");
      return;
    }
    setPortError(null);
    if (parsed !== mixedPort) {
      onChange({ ...config, mixedPort: parsed });
    }
  };

  const handlePortBlur = () => {
    if (!portError) return;
    setPortText(String(mixedPort));
    setPortError(null);
  };

  const handleFillDefaultTemplate = async () => {
    const templateYaml = buildDefaultBaseConfigYaml({ mixedPort, allowLan, ruleMode });
    if (hasCustomYaml && dnsYaml.trim() !== templateYaml.trim()) {
      const confirmed = await confirmDialog({
        title: "覆盖当前自定义 YAML？",
        description: "填入当前默认模板会替换输入框中现有的基础和 DNS 配置；未点击页面保存前，仍可点击「放弃」还原。",
        confirmText: "填入模板",
        variant: "warning",
      });
      if (!confirmed) return;
    }
    onChange({ ...config, dnsYaml: templateYaml });
  };

  const handleClearCustomYaml = () => {
    onChange({ ...config, dnsYaml: "" });
  };

  const isDefaultPort = mixedPort === DEFAULT_SUBBOOST_CONFIG.mixedPort;

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <span className="flex flex-wrap items-center gap-2">
              基础运行参数
              {hasCustomYaml ? (
                <Badge variant="outline" className="shrink-0">自定义 YAML 接管中</Badge>
              ) : (
                <Badge variant="secondary" className="shrink-0">自动生成中</Badge>
              )}
            </span>
          </CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            {hasCustomYaml
              ? "下方已填写自定义 YAML，订阅生成时将完全采用 YAML 里的配置；清空自定义 YAML 后以下参数恢复生效。"
              : `当前自定义 YAML 留空，订阅将按以下参数和「${ruleMode === "clash-meta" ? "Clash 专用" : "通用规则"}」模式自动生成基础段与 DNS 配置。`}
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div aria-disabled={hasCustomYaml} className={cn("space-y-4", hasCustomYaml && "opacity-60")}>
            <FormField
              label="混合端口（mixed-port）"
              description="本地 HTTP / SOCKS5 混合代理监听端口（1–65535，默认 7897）。"
              error={portError ?? undefined}
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={portText}
                  inputMode="numeric"
                  disabled={hasCustomYaml}
                  onChange={(event) => handlePortChange(event.target.value)}
                  onBlur={handlePortBlur}
                  placeholder={String(DEFAULT_SUBBOOST_CONFIG.mixedPort)}
                  aria-label="混合端口"
                  className="flex-1 font-mono text-xs sm:max-w-xs"
                />
                <Button
                  type="button"
                  variant="ghost"
                  disabled={hasCustomYaml || isDefaultPort}
                  onClick={() => onChange({ ...config, mixedPort: DEFAULT_SUBBOOST_CONFIG.mixedPort })}
                >
                  恢复默认
                </Button>
              </div>
            </FormField>

            <SwitchField
              label="允许局域网连接（allow-lan）"
              description="允许同一局域网下的其他设备通过此端口使用代理（默认开启）。"
              checked={allowLan}
              disabled={hasCustomYaml}
              onCheckedChange={(checked) => onChange({ ...config, allowLan: checked })}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="space-y-1">
            <CardTitle>
              <span className="flex flex-wrap items-center gap-2">
                基础和DNS配置
                <Badge variant="outline">YAML</Badge>
              </span>
            </CardTitle>
            <p className="text-xs leading-relaxed text-fg-45">
              可自由编辑 `mixed-port`、`allow-lan`、`dns`、`tun`、`hosts`、`sniffer`、`profile` 等顶层 YAML；请勿写入
              `proxies`、`proxy-groups`、`rule-providers`、`rules`，这些段落由 SubBoost 自动生成。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-end sm:shrink-0 sm:self-auto">
            {hasCustomYaml ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleClearCustomYaml}
              >
                <Icon icon={RotateCcw} />
                清空并恢复自动生成
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleFillDefaultTemplate()}
            >
              <Icon icon={FileCode2} />
              填入默认模板
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <Textarea
            value={dnsYaml}
            onChange={(event) => onChange({ ...config, dnsYaml: event.target.value })}
            className="min-h-[260px] resize-y font-mono text-xs sm:min-h-[420px]"
            spellCheck={false}
            placeholder={BASE_YAML_PLACEHOLDER}
            aria-label="基础和 DNS 配置 YAML"
            aria-invalid={effectiveYamlError !== null}
            aria-describedby={effectiveYamlError ? "config-base-yaml-error" : undefined}
          />
          {effectiveYamlError ? (
            <div id="config-base-yaml-error">
              <InlineNote tone="danger" alert>
                <span className="whitespace-pre-wrap break-words">{effectiveYamlError}</span>
              </InlineNote>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </>
  );
}
