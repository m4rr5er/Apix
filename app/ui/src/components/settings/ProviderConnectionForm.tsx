import { useId, useState } from "react";
import { useT } from "../../i18n";
import { API_TYPE_LABELS, getApiTypeDescription, PROVIDER_API_OPTIONS } from "./lib/providerHeaders";
import { getUserAgentOptions, isUserAgentOverriddenByApiType, isValidUserAgent } from "./lib/userAgentPresets";

export type ProviderCompatDraft = {
  supportsDeveloperRole: boolean;
  supportsReasoningEffort: boolean;
  requiresReasoningContentOnAssistantMessages?: boolean;
  supportsStrictMode?: boolean;
};

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="pv-field">
      <span className="pv-label">{label}</span>
      <span className="pv-control">{children}</span>
      {hint ? <span className="pv-hint">{hint}</span> : null}
    </label>
  );
}

function SecretInput({ value, onChange, placeholder, ariaLabel }: { value: string; onChange: (value: string) => void; placeholder?: string; ariaLabel: string }) {
  const [visible, setVisible] = useState(false);
  const t = useT();
  return (
    <span className="pv-secret">
      <input type={visible ? "text" : "password"} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={ariaLabel} autoComplete="off" spellCheck={false} />
      <button type="button" className="btn btn-ghost pv-mini-btn" onClick={() => setVisible(!visible)} data-tip={visible ? t("隐藏") : t("显示")} aria-label={visible ? t("隐藏密钥") : t("显示密钥")}>
        {visible ? t("隐藏") : t("显示")}
      </button>
    </span>
  );
}

/** Connection + compatibility fields shared by add and edit drafts. */
export function ProviderConnectionForm(props: {
  baseUrl: string;
  api: string;
  apiKey: string;
  userAgent: string;
  editHasKey: boolean;
  onChangeBaseUrl: (value: string) => void;
  onChangeApi: (value: string) => void;
  onChangeApiKey: (value: string) => void;
  onChangeUserAgent: (value: string) => void;
  compat: ProviderCompatDraft;
  onChangeCompat: (next: ProviderCompatDraft) => void;
}) {
  const t = useT();
  const uaListId = useId();
  const uaOptions = getUserAgentOptions(t);
  const userAgentInvalid = Boolean(props.userAgent.trim()) && !isValidUserAgent(props.userAgent);
  const userAgentOverridden = isUserAgentOverriddenByApiType(props.api);
  const apiOptions = [...PROVIDER_API_OPTIONS];
  if (props.api && !apiOptions.includes(props.api)) apiOptions.push(props.api);

  return (
    <div className="pv-form-grid">
      <Field label={t("Base URL")} hint={t("填到版本路径（如 /v1）；获取模型成功后会按该地址保存")}>
        <input value={props.baseUrl} onChange={(event) => props.onChangeBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" spellCheck={false} />
      </Field>

      <Field label={t("API 类型")} hint={props.api ? t(getApiTypeDescription(props.api)) : t("选择 pi provider registry 中的协议名称")}> 
        <select className="settings-select pv-select" value={props.api} onChange={(event) => props.onChangeApi(event.target.value)}>
          <option value="">{t("跟随 pi 默认")}</option>
          {apiOptions.map((option) => (
            <option key={option} value={option}>
              {API_TYPE_LABELS[option] ?? `${t("自定义")}: ${option}`}
            </option>
          ))}
        </select>
      </Field>

      <Field
        label={t("API Key")}
        hint={props.editHasKey ? t("密钥不回显；留空保持不变，输入新值则替换") : t("写入 pi 的 auth.json；部分网关也可留空改用环境变量")}
      >
        <SecretInput value={props.apiKey} onChange={props.onChangeApiKey} placeholder={props.editHasKey ? t("已保存，留空保持不变") : "sk-..."} ariaLabel={t("API Key")} />
      </Field>

      <Field label={t("User-Agent")} hint={userAgentOverridden ? t("该 API 类型会由 pi 覆盖 User-Agent，此项不会生效") : t("留空使用 pi 运行时默认；可选择预设或手写任意值")}>
        <input list={uaListId} value={props.userAgent} onChange={(event) => props.onChangeUserAgent(event.target.value)} placeholder={t("运行时默认（不写入）")} spellCheck={false} />
        <datalist id={uaListId}>
          {uaOptions.map((option) => (
            <option key={`${option.group ?? "default"}-${option.value}`} value={option.value} label={option.label} />
          ))}
        </datalist>
        {userAgentInvalid ? <span className="pv-error-text">{t("User-Agent 不能包含控制字符")}</span> : null}
      </Field>

      <div className="pv-field pv-compat-field">
        <span className="pv-label">{t("兼容性")}</span>
        <div className="pv-compat-grid">
          <label className="pv-check-row" data-tip={t("把 system 提示改作 developer role 发送；不支持该角色的网关闭")}> 
            <input
              type="checkbox"
              checked={props.compat.supportsDeveloperRole}
              onChange={(event) => props.onChangeCompat({ ...props.compat, supportsDeveloperRole: event.target.checked })}
            />
            <span>{t("Developer Role")}</span>
          </label>
          <label className="pv-check-row" data-tip={t("允许发送 reasoning_effort；勾选任一思考档位时会自动打开")}> 
            <input
              type="checkbox"
              checked={props.compat.supportsReasoningEffort}
              onChange={(event) => props.onChangeCompat({ ...props.compat, supportsReasoningEffort: event.target.checked })}
            />
            <span>{t("推理强度参数")}</span>
          </label>
          <label className="pv-check-row" data-tip={t("DeepSeek 系网关要求回放 reasoning_content；未表态时保存会按 DeepSeek 特征自动判定")}> 
            <input
              type="checkbox"
              checked={props.compat.requiresReasoningContentOnAssistantMessages === true}
              onChange={(event) => props.onChangeCompat({ ...props.compat, requiresReasoningContentOnAssistantMessages: event.target.checked })}
            />
            <span>{t("回放思考内容")}</span>
          </label>
          <label className="pv-check-row pv-strict-row" data-tip={t("strict JSON-schema 工具采样；默认值随 pi 协议而变，因此提供三态")}> 
            <span>{t("严格工具采样")}</span>
            <select
              className="settings-select pv-inline-select"
              value={props.compat.supportsStrictMode === undefined ? "follow" : props.compat.supportsStrictMode ? "on" : "off"}
              onChange={(event) =>
                props.onChangeCompat({
                  ...props.compat,
                  supportsStrictMode: event.target.value === "follow" ? undefined : event.target.value === "on",
                })
              }
            >
              <option value="follow">{t("跟随 pi 默认")}</option>
              <option value="on">{t("开")}</option>
              <option value="off">{t("关")}</option>
            </select>
          </label>
        </div>
      </div>
    </div>
  );
}
