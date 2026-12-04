/**
 * Provider User-Agent presets and validation (pure logic ported from v1).
 * Some gateways whitelist official CLI/SDK user agents; arbitrary custom values
 * remain valid, so the UI uses an input+datalist rather than a closed select.
 */

export const USER_AGENT_UNSET = "";

export type UserAgentPreset = {
  value: string;
  /** Human label for values that are not self-explanatory protocol strings. */
  labelZh?: string;
  /** Chinese-as-key group label; the caller translates it at render time. */
  groupZh?: string;
};

export const USER_AGENT_PRESETS: readonly UserAgentPreset[] = [
  // Official CLIs / clients — the group most UA-whitelisting gateways accept.
  { value: "claude-cli/2.1.161 (external, cli)", groupZh: "官方 CLI / 客户端" },
  { value: "claude-cli/2.1.161", groupZh: "官方 CLI / 客户端" },
  { value: "claude-cli/1.0.60 (external, cli)", groupZh: "官方 CLI / 客户端" },
  { value: "claude-code/1.0.0", groupZh: "官方 CLI / 客户端" },
  { value: "claude-code/0.1.0", groupZh: "官方 CLI / 客户端" },
  { value: "codex-cli/1.0.0", groupZh: "官方 CLI / 客户端" },
  { value: "Kilo-Code/1.0", groupZh: "官方 CLI / 客户端" },
  { value: "cursor-agent/1.0", groupZh: "官方 CLI / 客户端" },
  { value: "pi-coding-agent", groupZh: "官方 CLI / 客户端" },
  // Official SDK defaults.
  { value: "OpenAI/JS 6.26.0", groupZh: "官方 SDK" },
  { value: "anthropic-sdk-typescript/0.27.3", groupZh: "官方 SDK" },
  { value: "openai-node/4.0.0", groupZh: "官方 SDK" },
  { value: "GoogleGenerativeAI/1.0.0", groupZh: "官方 SDK" },
  { value: "Mistral/1.0.0", groupZh: "官方 SDK" },
  // Generic HTTP clients / browser.
  { value: "python-requests/2.31.0", groupZh: "通用 HTTP 客户端" },
  { value: "axios/1.6.0", groupZh: "通用 HTTP 客户端" },
  { value: "Go-http-client/1.1", groupZh: "通用 HTTP 客户端" },
  { value: "curl/8.5.0", groupZh: "通用 HTTP 客户端" },
  {
    value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    labelZh: "Chrome 浏览器",
    groupZh: "通用 HTTP 客户端",
  },
];

/**
 * Options for the single-input combobox. The first entry is the explicit
 * "do not write" value; selecting it is the same persisted result as clearing
 * the field (no User-Agent key is written).
 */
export function getUserAgentOptions(t: (zh: string) => string = (zh) => zh): Array<{ value: string; label: string; group?: string }> {
  const presetOptions = USER_AGENT_PRESETS.map((preset) => ({
    value: preset.value,
    label: preset.labelZh ? t(preset.labelZh) : preset.value,
    ...(preset.groupZh ? { group: t(preset.groupZh) } : {}),
  }));
  return [{ value: USER_AGENT_UNSET, label: t("运行时默认（不写入）") }, ...presetOptions];
}

/** Header safety: control characters are injection-capable and would be silently ignored. */
export function isValidUserAgent(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return !/[\x00-\x1f\x7f]/.test(value);
}

const UA_OVERRIDING_API_TYPES = new Set(["openai-codex-responses"]);

/** pi overrides user-configured UA unconditionally for these API types. */
export function isUserAgentOverriddenByApiType(apiType: string | undefined): boolean {
  const normalized = apiType?.trim().toLowerCase();
  return normalized ? UA_OVERRIDING_API_TYPES.has(normalized) : false;
}
