# three refinements in one pass:
# 1) provider display names prettified (qoder -> Qoder) — display layer only, keys untouched
# 2) menu opens with all providers collapsed
# 3) accordion typography aligned to the trigger label (14px)
p = '/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx'
t = open(p, encoding='utf8').read()

# --- 1) provider display prettifier, hoisted near the composer helpers ---
anchor = 'export function SessionDetailPage()'
helper = '''// provider ids are lowercase config keys; the display layer owes the operator
// canonical vendor casing. extend the table as new vendors appear — unknown
// ids fall back to first-letter capitalization
const PROVIDER_DISPLAY: Record<string, string> = {
  qoder: "Qoder", openai: "OpenAI", anthropic: "Anthropic", google: "Google",
  deepseek: "DeepSeek", zhipu: "Zhipu", moonshot: "Moonshot", openrouter: "OpenRouter",
  azure: "Azure", groq: "Groq", mistral: "Mistral", xai: "xAI", ollama: "Ollama",
};
const prettyProvider = (id: string) => PROVIDER_DISPLAY[id.toLowerCase()] ?? id.charAt(0).toUpperCase() + id.slice(1);
// a model key is "provider/id" — prettify only the provider segment for display
const prettyModelKey = (key: string) => {
  const i = key.indexOf("/");
  return i < 0 ? key : `${prettyProvider(key.slice(0, i))}/${key.slice(i + 1)}`;
};

'''
i = t.index(anchor)
t = t[:i] + helper + t[i:]

# trigger label: display prettified key
old_label = '<span className="composer-ctl-label">{displayModel || "默认模型"}</span>'
assert old_label in t
t = t.replace(old_label, '<span className="composer-ctl-label">{displayModel ? prettyModelKey(displayModel) : "默认模型"}</span>')

# accordion head: prettified provider
old_head = '<span className="accord-name">{g.provider}</span>'
assert old_head in t
t = t.replace(old_head, '<span className="accord-name">{prettyProvider(g.provider)}</span>')

# model rows keep just the model id (no provider segment) — untouched

# --- 2) open fully collapsed ---
old_open = 'setCascadeProvider(displayModel?.includes("/") ? displayModel.split("/")[0] : null);'
assert old_open in t
t = t.replace(old_open, 'setCascadeProvider(null);')

open(p, 'w', encoding='utf8').write(t)
print('tsx polish ok')
