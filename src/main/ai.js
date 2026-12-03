// AI connector: one interface over many LLM providers, cloud or local.
//   anthropic  - Claude via the official @anthropic-ai/sdk
//   openai-compatible (OpenAI, Groq, OpenRouter, Mistral, DeepSeek, LM Studio,
//                      vLLM, llama.cpp server, any custom /v1 endpoint)
//   gemini     - Google Gemini REST API
//   ollama     - local Ollama native API
// The API key is encrypted with the OS keychain (safeStorage) before it is stored.
const { net, safeStorage } = require('electron');
const Anthropic = require('@anthropic-ai/sdk');

const AnthropicClient = Anthropic.default || Anthropic;

const PROVIDERS = {
  anthropic: { name: 'Anthropic (Claude)', kind: 'anthropic', baseUrl: '', model: 'claude-opus-5-5', needsKey: true },
  openai: { name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', needsKey: true },
  gemini: { name: 'Google Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: '', needsKey: true },
  groq: { name: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: '', needsKey: true },
  openrouter: { name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: '', needsKey: true },
  mistral: { name: 'Mistral', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1', model: '', needsKey: true },
  deepseek: { name: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: '', needsKey: true },
  ollama: { name: 'Ollama (local)', kind: 'ollama', baseUrl: 'http://localhost:11434', model: '', needsKey: false, local: true },
  lmstudio: { name: 'LM Studio (local)', kind: 'openai', baseUrl: 'http://localhost:1234/v1', model: '', needsKey: false, local: true },
  custom: { name: 'Custom OpenAI-compatible', kind: 'openai', baseUrl: '', model: '', needsKey: false },
};

// Claude models that accept the server-side refusal fallback chain.
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
// Claude models that accept output_config.effort.
const EFFORT_MODEL = /^claude-(fable|mythos|opus-5|sonnet-5|haiku-5|opus-4-[678])/;

// Newer OpenAI models reject max_tokens and want max_completion_tokens, while many
// compatible servers only know max_tokens. Remembers which models asked for the new one.
const completionTokenModels = new Set();

let store = null;

// ----------------------------------------------------------------- config

function rawConfig() {
  return { provider: 'anthropic', baseUrl: '', model: '', apiKeyEnc: '', ...(store.get('ai') || {}) };
}

function apiKey() {
  const enc = rawConfig().apiKeyEnc;
  if (!enc) return '';
  try {
    if (enc.startsWith('plain:')) return Buffer.from(enc.slice(6), 'base64').toString('utf8');
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch {
    return '';
  }
}

function resolved() {
  const c = rawConfig();
  const p = PROVIDERS[c.provider] || PROVIDERS.anthropic;
  return { ...c, kind: p.kind, baseUrl: (c.baseUrl || p.baseUrl || '').replace(/\/+$/, ''), model: c.model || p.model, key: apiKey(), preset: p };
}

function publicConfig() {
  const c = resolved();
  return {
    provider: c.provider,
    baseUrl: rawConfig().baseUrl,
    defaultBaseUrl: c.preset.baseUrl,
    model: rawConfig().model,
    defaultModel: c.preset.model,
    hasKey: !!c.key,
    keyStorage: safeStorage.isEncryptionAvailable() ? 'system keychain' : 'local file (keychain unavailable)',
    configured: !!(c.model && (c.key || !c.preset.needsKey) && (c.baseUrl || c.kind === 'anthropic')),
    providers: Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => [id, { name: p.name, baseUrl: p.baseUrl, model: p.model, needsKey: p.needsKey, local: !!p.local }])),
  };
}

function setConfig({ provider, baseUrl, model, apiKey: key, clearKey } = {}) {
  const c = rawConfig();
  if (provider && PROVIDERS[provider]) {
    if (provider !== c.provider) { c.baseUrl = ''; c.model = ''; c.apiKeyEnc = ''; }
    c.provider = provider;
  }
  if (typeof baseUrl === 'string') c.baseUrl = baseUrl.trim();
  if (typeof model === 'string') c.model = model.trim();
  if (clearKey) c.apiKeyEnc = '';
  if (typeof key === 'string' && key.trim()) {
    c.apiKeyEnc = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(key.trim()).toString('base64')
      : `plain:${Buffer.from(key.trim()).toString('base64')}`;
  }
  store.set('ai', c);
  return publicConfig();
}

// ------------------------------------------------------------- helpers

class AIError extends Error {}

// The provider's own explanation, whatever shape the error body has.
async function errorDetail(res) {
  let body = '';
  try {
    body = await res.text();
    const j = JSON.parse(body);
    const d = j.error?.message || j.error || j.message || body;
    return typeof d === 'string' ? d : JSON.stringify(d);
  } catch {
    return /^\s*</.test(body) ? '' : body; // skip HTML error pages
  }
}

// Plain-language message first, then the provider's wording for troubleshooting.
function friendlyError(status, detail) {
  let msg;
  if (/not a chat model|only supported in v1\/responses|does not support chat/i.test(detail)) msg = "This model can't be used for chat. Choose a different model in Settings → AI assistant.";
  else if (/insufficient_quota|exceeded your current quota|insufficient balance/i.test(detail) || status === 402) msg = "You've reached your AI provider's usage limit or run out of credit. Check your plan and billing, or try again later.";
  else if (status === 401 || /api key not valid/i.test(detail)) msg = 'Your API key was not accepted. Check it in Settings → AI assistant.';
  else if (status === 403) msg = "Your API key doesn't have access to this model. Choose another model or check your key.";
  else if (status === 404) msg = 'Model not found. Check the model name and base URL in Settings → AI assistant.';
  else if (status === 429) msg = 'Too many requests right now. Wait a moment and try again.';
  else if (status >= 500) msg = 'The AI provider is having problems. Try again in a few minutes.';
  else msg = "The AI model couldn't process this request. Try again, or choose a different model in Settings → AI assistant.";
  const d = detail.trim().slice(0, 300);
  return new AIError(`${msg} (Error ${status}${d ? `: ${d}` : ''})`);
}

async function httpError(res) {
  return friendlyError(res.status, await errorDetail(res));
}

async function request(url, opts) {
  try {
    return await net.fetch(url, opts);
  } catch (err) {
    if (opts?.signal?.aborted) throw new AIError('Cancelled');
    throw new AIError(`Could not reach ${new URL(url).host}: ${err.message}. Is the server running and the URL correct?`);
  }
}

// Read an SSE / NDJSON body line by line.
async function* lines(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield line;
    }
  }
  if (buf.trim()) yield buf.trim();
}

function anthropicClient(c) {
  return new AnthropicClient({ apiKey: c.key, ...(c.baseUrl ? { baseURL: c.baseUrl } : {}), maxRetries: 2 });
}

function anthropicError(err) {
  if (err instanceof AnthropicClient.AuthenticationError) return new AIError('Invalid Anthropic API key.');
  if (err instanceof AnthropicClient.PermissionDeniedError) return new AIError('This API key does not have access to that model.');
  if (err instanceof AnthropicClient.NotFoundError) return new AIError('Model not found — check the model name.');
  if (err instanceof AnthropicClient.RateLimitError) return new AIError('Rate limited by Anthropic — try again shortly.');
  if (err instanceof AnthropicClient.APIError) return new AIError(`Anthropic API error ${err.status ?? ''}: ${err.message}`);
  if (err instanceof AnthropicClient.APIUserAbortError) return new AIError('Cancelled');
  return err instanceof AIError ? err : new AIError(err.message || String(err));
}

// ------------------------------------------------------------- streaming

// Message content is a string, or an array of parts for models that take images:
// [{ type: 'text', text }, { type: 'image', mime: 'image/jpeg', data: <base64> }].
const parts = (content) => (typeof content === 'string' ? [{ type: 'text', text: content }] : content);
const textOf = (content) => parts(content).filter((p) => p.type === 'text').map((p) => p.text).join('\n\n');
const asAnthropic = (m) => ({
  role: m.role,
  content: typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'image'
    ? { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } } : { type: 'text', text: p.text })),
});
const asOpenAI = (m) => ({
  role: m.role,
  content: typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'image'
    ? { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } } : { type: 'text', text: p.text })),
});
const asGemini = (m) => ({
  role: m.role === 'assistant' ? 'model' : 'user',
  parts: parts(m.content).map((p) => (p.type === 'image' ? { inlineData: { mimeType: p.mime, data: p.data } } : { text: p.text })),
});
const asOllama = (m) => {
  const imgs = parts(m.content).filter((p) => p.type === 'image').map((p) => p.data);
  return { role: m.role, content: textOf(m.content), ...(imgs.length ? { images: imgs } : {}) };
};

// Stream a reply. messages: [{ role: 'user'|'assistant', content }] (see parts above).
// Calls onText(chunk) as text arrives; resolves with the full text.
async function stream({ system, messages, onText, signal, maxTokens = 4096 }) {
  const c = resolved();
  if (!c.model) throw new AIError('Choose a model in Settings → AI assistant first.');
  if (c.preset.needsKey && !c.key) throw new AIError('Add an API key in Settings → AI assistant first.');
  let full = '';
  const emit = (t) => { if (t) { full += t; onText?.(t); } };

  if (c.kind === 'anthropic') {
    const client = anthropicClient(c);
    const params = {
      model: c.model,
      max_tokens: Math.max(maxTokens, 16000),
      system,
      messages: messages.map(asAnthropic),
      ...(EFFORT_MODEL.test(c.model) ? { output_config: { effort: 'medium' } } : {}),
    };
    try {
      const s = FALLBACK_MODELS.has(c.model)
        ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
        : client.messages.stream(params, { signal });
      s.on('text', emit);
      const msg = await s.finalMessage();
      if (msg.stop_reason === 'refusal') throw new AIError(`The model declined to answer${msg.stop_details?.category ? ` (${msg.stop_details.category})` : ''}.`);
      return full;
    } catch (err) {
      throw anthropicError(err);
    }
  }

  if (c.kind === 'openai') {
    const id = `${c.baseUrl} ${c.model}`;
    const send = () => request(`${c.baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) },
      body: JSON.stringify({
        model: c.model,
        stream: true,
        // This limit also covers hidden reasoning, so a small one could leave no room for the answer.
        ...(completionTokenModels.has(id) ? { max_completion_tokens: Math.max(maxTokens, 16000) } : { max_tokens: maxTokens }),
        messages: [{ role: 'system', content: system }, ...messages.map(asOpenAI)],
      }),
    });
    let res = await send();
    if (res.status === 400 && !completionTokenModels.has(id)) {
      const detail = await errorDetail(res);
      if (!detail.includes('max_completion_tokens')) throw friendlyError(400, detail);
      completionTokenModels.add(id);
      res = await send();
    }
    if (!res.ok) throw await httpError(res);
    for await (const line of lines(res)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') break;
      try { emit(JSON.parse(data).choices?.[0]?.delta?.content); } catch { /* keep-alive */ }
    }
    return full;
  }

  if (c.kind === 'gemini') {
    const model = c.model.replace(/^models\//, '');
    const res = await request(`${c.baseUrl}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': c.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: messages.map(asGemini),
        generationConfig: { maxOutputTokens: maxTokens },
      }),
    });
    if (!res.ok) throw await httpError(res);
    for await (const line of lines(res)) {
      if (!line.startsWith('data:')) continue;
      try { for (const p of JSON.parse(line.slice(5)).candidates?.[0]?.content?.parts || []) emit(p.text); } catch { /* ignore */ }
    }
    return full;
  }

  if (c.kind === 'ollama') {
    const res = await request(`${c.baseUrl}/api/chat`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: c.model, stream: true, messages: [{ role: 'system', content: system }, ...messages.map(asOllama)] }),
    });
    if (!res.ok) throw await httpError(res);
    for await (const line of lines(res)) {
      try {
        const j = JSON.parse(line);
        if (j.error) throw new AIError(j.error);
        emit(j.message?.content);
        if (j.done) break;
      } catch (e) { if (e instanceof AIError) throw e; }
    }
    return full;
  }
  throw new AIError('Unknown provider');
}

// ---------------------------------------------------------------- models

async function listModels() {
  const c = resolved();
  if (c.preset.needsKey && !c.key) throw new AIError('Add an API key first.');
  if (c.kind === 'anthropic') {
    try {
      const ids = [];
      for await (const m of anthropicClient(c).models.list()) ids.push(m.id);
      return ids;
    } catch (err) { throw anthropicError(err); }
  }
  if (c.kind === 'openai') {
    const res = await request(`${c.baseUrl}/models`, { headers: c.key ? { authorization: `Bearer ${c.key}` } : {} });
    if (!res.ok) throw await httpError(res);
    return ((await res.json()).data || []).map((m) => m.id).sort();
  }
  if (c.kind === 'gemini') {
    const res = await request(`${c.baseUrl}/models?pageSize=200`, { headers: { 'x-goog-api-key': c.key } });
    if (!res.ok) throw await httpError(res);
    return ((await res.json()).models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''));
  }
  if (c.kind === 'ollama') {
    const res = await request(`${c.baseUrl}/api/tags`);
    if (!res.ok) throw await httpError(res);
    return ((await res.json()).models || []).map((m) => m.name);
  }
  return [];
}

async function test() {
  const started = Date.now();
  const text = await stream({ system: 'Reply with exactly: OK', messages: [{ role: 'user', content: 'Connection test. Reply with OK.' }], maxTokens: 20 });
  return { ok: true, reply: text.trim().slice(0, 80), ms: Date.now() - started, model: resolved().model };
}

module.exports = {
  init(s) { store = s; },
  PROVIDERS,
  publicConfig,
  setConfig,
  stream,
  listModels,
  test,
  isConfigured: () => publicConfig().configured,
};
