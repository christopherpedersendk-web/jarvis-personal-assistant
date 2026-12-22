import { createLocalModelPool } from './local-model-pool.mjs';
import { randomUUID } from 'node:crypto';
import { localProvidersOnly, redactSecrets } from './privacy.mjs';
import { validateOllamaUrl } from './ollama-client.mjs';

const SUPPORTED_PROVIDERS = Object.freeze(['openai', 'anthropic', 'gemini', 'openrouter', 'ollama']);
const PROVIDER_SET = new Set(SUPPORTED_PROVIDERS);

export function parseProviderModel(modelSpec, fallbackModel = 'gpt-4.1-mini') {
  const raw = String(modelSpec || fallbackModel || '').trim();
  const prefixMatch = /^([a-z]+):(.+)$/i.exec(raw);
  if (prefixMatch && PROVIDER_SET.has(prefixMatch[1].toLowerCase())) {
    return { provider: prefixMatch[1].toLowerCase(), model: prefixMatch[2].trim(), raw };
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith('claude-')) return { provider: 'anthropic', model: raw, raw };
  if (lower.startsWith('gemini-')) return { provider: 'gemini', model: raw, raw };
  return { provider: 'openai', model: raw || fallbackModel, raw: raw || fallbackModel };
}

function normalizeInputMessages(input) {
  if (typeof input === 'string') return [{ role: 'user', content: input }];
  if (!Array.isArray(input)) return [];
  const messages = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'function_call') {
      messages.push({
        role: 'assistant',
        toolCall: {
          id: String(item.call_id || randomUUID()),
          name: String(item.name || ''),
          arguments: String(item.arguments || '{}'),
        },
      });
    } else if (item.type === 'function_call_output') {
      messages.push({
        role: 'tool',
        callId: String(item.call_id || ''),
        content: String(item.output || ''),
      });
    } else if (item.role === 'user' || item.role === 'assistant') {
      const content = Array.isArray(item.content)
        ? item.content
        : String(item.content ?? item.text ?? '');
      messages.push({ role: item.role, content });
    }
  }
  return messages;
}

function extractTextFromParts(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(p => p && (p.type === 'input_text' || p.type === 'output_text' || p.type === 'text'))
    .map(p => String(p.text || ''))
    .join('\n');
}

function normalizeToolsList(tools) {
  if (!Array.isArray(tools)) return [];
  return tools
    .filter(t => t && t.type === 'function' && t.name)
    .map(t => ({
      name: String(t.name),
      description: String(t.description || ''),
      parameters: t.parameters || { type: 'object', properties: {} },
    }));
}

function buildAnthropicPayload({ model, instructions, input, tools, tool_choice, max_output_tokens }) {
  const normalized = normalizeInputMessages(input);
  const messages = [];
  for (const msg of normalized) {
    if (msg.toolCall) {
      let parsedInput = {};
      try { parsedInput = JSON.parse(msg.toolCall.arguments || '{}'); } catch {}
      messages.push({
        role: 'assistant',
        content: [{ type: 'tool_use', id: msg.toolCall.id, name: msg.toolCall.name, input: parsedInput }],
      });
    } else if (msg.role === 'tool') {
      messages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: msg.callId, content: msg.content }],
      });
    } else if (Array.isArray(msg.content)) {
      const blocks = [];
      for (const part of msg.content) {
        if (part.type === 'input_text' || part.type === 'text') {
          blocks.push({ type: 'text', text: String(part.text || '') });
        } else if (part.type === 'input_image' && typeof part.image_url === 'string') {
          const dataMatch = /^data:([^;]+);base64,(.+)$/.exec(part.image_url);
          if (dataMatch) {
            blocks.push({
              type: 'image',
              source: { type: 'base64', media_type: dataMatch[1], data: dataMatch[2] },
            });
          }
        }
      }
      if (blocks.length) messages.push({ role: msg.role, content: blocks });
    } else {
      messages.push({ role: msg.role, content: String(msg.content || '') });
    }
  }
  const fnTools = tool_choice === 'none' ? [] : normalizeToolsList(tools);
  const anthropicTools = fnTools.map((t, index) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
    ...(index === fnTools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
  }));
  return {
    model,
    max_tokens: Math.max(64, Math.min(8192, Number(max_output_tokens) || 3500)),
    ...(instructions ? {
      system: [{ type: 'text', text: String(instructions), cache_control: { type: 'ephemeral' } }],
    } : {}),
    messages: messages.length ? messages : [{ role: 'user', content: 'Hej' }],
    ...(anthropicTools.length ? { tools: anthropicTools } : {}),
  };
}

function normalizeAnthropicResponse(data, model) {
  const output = [];
  const textParts = [];
  for (const block of Array.isArray(data?.content) ? data.content : []) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      textParts.push({ type: 'output_text', text: block.text });
    } else if (block?.type === 'tool_use') {
      output.push({
        type: 'function_call',
        call_id: String(block.id || randomUUID()),
        name: String(block.name || ''),
        arguments: JSON.stringify(block.input || {}),
      });
    }
  }
  if (textParts.length) {
    output.unshift({ type: 'message', role: 'assistant', content: textParts });
  }
  const usage = data?.usage || {};
  const inputTokens = Number(usage.input_tokens || 0) + Number(usage.cache_read_input_tokens || 0) + Number(usage.cache_creation_input_tokens || 0);
  return {
    id: String(data?.id || `anth_${randomUUID()}`),
    provider: 'anthropic',
    model: String(data?.model || model),
    status: 'completed',
    output,
    usage: {
      input_tokens: inputTokens,
      output_tokens: Number(usage.output_tokens || 0),
      input_tokens_details: { cached_tokens: Number(usage.cache_read_input_tokens || 0) },
    },
  };
}

function buildGeminiPayload({ instructions, input, tools, tool_choice, max_output_tokens }) {
  const normalized = normalizeInputMessages(input);
  const contents = [];
  const callNamesById = new Map();
  for (const msg of normalized) {
    if (msg.toolCall) {
      let argsObj = {};
      try { argsObj = JSON.parse(msg.toolCall.arguments || '{}'); } catch {}
      if (msg.toolCall.id && msg.toolCall.name) {
        callNamesById.set(msg.toolCall.id, msg.toolCall.name);
      }
      contents.push({ role: 'model', parts: [{ functionCall: { name: msg.toolCall.name, args: argsObj } }] });
    } else if (msg.role === 'tool') {
      let respObj;
      try { respObj = JSON.parse(msg.content); } catch { respObj = { output: msg.content }; }
      const fnName = callNamesById.get(msg.callId) || msg.callId || 'tool';
      contents.push({
        role: 'user',
        parts: [{ functionResponse: { name: fnName, response: respObj } }],
      });
    } else if (Array.isArray(msg.content)) {
      const parts = [];
      for (const part of msg.content) {
        if (part.type === 'input_text' || part.type === 'text') {
          parts.push({ text: String(part.text || '') });
        } else if (part.type === 'input_image' && typeof part.image_url === 'string') {
          const dataMatch = /^data:([^;]+);base64,(.+)$/.exec(part.image_url);
          if (dataMatch) parts.push({ inline_data: { mime_type: dataMatch[1], data: dataMatch[2] } });
        }
      }
      if (parts.length) contents.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts });
    } else {
      contents.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(msg.content || '') }] });
    }
  }
  const fnTools = tool_choice === 'none' ? [] : normalizeToolsList(tools);
  return {
    ...(instructions ? { systemInstruction: { parts: [{ text: String(instructions) }] } } : {}),
    contents: contents.length ? contents : [{ role: 'user', parts: [{ text: 'Hej' }] }],
    generationConfig: {
      maxOutputTokens: Math.max(64, Math.min(8192, Number(max_output_tokens) || 3500)),
    },
    ...(fnTools.length ? {
      tools: [{
        functionDeclarations: fnTools.map(t => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      }],
    } : {}),
  };
}

function normalizeGeminiResponse(data, model) {
  const output = [];
  const textParts = [];
  const candidate = data?.candidates?.[0];
  for (const part of Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []) {
    if (typeof part?.text === 'string' && part.text) {
      textParts.push({ type: 'output_text', text: part.text });
    } else if (part?.functionCall) {
      output.push({
        type: 'function_call',
        call_id: `gem_${randomUUID().slice(0, 12)}`,
        name: String(part.functionCall.name || ''),
        arguments: JSON.stringify(part.functionCall.args || {}),
      });
    }
  }
  if (textParts.length) {
    output.unshift({ type: 'message', role: 'assistant', content: textParts });
  }
  const meta = data?.usageMetadata || {};
  return {
    id: `gem_${randomUUID()}`,
    provider: 'gemini',
    model,
    status: 'completed',
    output,
    usage: {
      input_tokens: Number(meta.promptTokenCount || 0),
      output_tokens: Number(meta.candidatesTokenCount || 0),
      input_tokens_details: { cached_tokens: Number(meta.cachedContentTokenCount || 0) },
    },
  };
}

function buildChatCompletionsPayload({ model, instructions, input, tools, tool_choice, max_output_tokens, provider = 'openrouter' }) {
  const normalized = normalizeInputMessages(input);
  const messages = [];
  if (instructions) messages.push({ role: 'system', content: String(instructions) });
  for (const msg of normalized) {
    if (msg.toolCall) {
      messages.push({
        role: 'assistant',
        content: null,
        tool_calls: [{ id: msg.toolCall.id, type: 'function', function: { name: msg.toolCall.name, arguments: msg.toolCall.arguments } }],
      });
    } else if (msg.role === 'tool') {
      messages.push({ role: 'tool', tool_call_id: msg.callId, content: msg.content });
    } else if (Array.isArray(msg.content) && msg.content.some(p => p?.type === 'input_image' && typeof p.image_url === 'string')) {
      if (provider === 'ollama') {
        const images = [];
        for (const part of msg.content) {
          if (part?.type === 'input_image' && typeof part.image_url === 'string') {
            const match = /^data:[^;]+;base64,(.+)$/.exec(part.image_url);
            if (match) images.push(match[1]);
          }
        }
        messages.push({
          role: msg.role,
          content: extractTextFromParts(msg.content),
          ...(images.length ? { images } : {}),
        });
      } else {
        const parts = [];
        for (const part of msg.content) {
          if (part?.type === 'input_text' || part?.type === 'text') {
            parts.push({ type: 'text', text: String(part.text || '') });
          } else if (part?.type === 'input_image' && typeof part.image_url === 'string') {
            parts.push({ type: 'image_url', image_url: { url: part.image_url } });
          }
        }
        messages.push({ role: msg.role, content: parts.length ? parts : extractTextFromParts(msg.content) });
      }
    } else {
      messages.push({ role: msg.role, content: extractTextFromParts(msg.content) });
    }
  }
  const fnTools = tool_choice === 'none' ? [] : normalizeToolsList(tools);
  return {
    model,
    messages,
    max_tokens: Math.max(64, Math.min(8192, Number(max_output_tokens) || 3500)),
    ...(fnTools.length ? {
      tools: fnTools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
    } : {}),
  };
}

function normalizeChatCompletionsResponse(data, provider, model) {
  const output = [];
  const msg = data?.choices?.[0]?.message || data?.message || {};
  if (typeof msg.content === 'string' && msg.content.trim()) {
    output.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: msg.content }] });
  }
  for (const tc of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    const fn = tc?.function || {};
    output.push({
      type: 'function_call',
      call_id: String(tc.id || randomUUID()),
      name: String(fn.name || ''),
      arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {}),
    });
  }
  const usage = data?.usage || {};
  return {
    id: String(data?.id || `${provider}_${randomUUID()}`),
    provider,
    model: String(data?.model || model),
    status: 'completed',
    output,
    usage: {
      input_tokens: Number(usage.prompt_tokens || data?.prompt_eval_count || 0),
      output_tokens: Number(usage.completion_tokens || data?.eval_count || 0),
      input_tokens_details: { cached_tokens: Number(usage.prompt_tokens_details?.cached_tokens || 0) },
    },
  };
}

export class LlmRouter {
  constructor({
    env = process.env,
    fetchImpl = globalThis.fetch,
    openaiRequest = null,
    knownSecrets = () => [],
    localOnly = null,
    localModels = null,
  } = {}) {
    this.env = env;
    this.localModels = localModels ?? createLocalModelPool({ env, fetcher: fetchImpl });
    this.fetchImpl = fetchImpl;
    this.openaiRequest = openaiRequest;
    this.knownSecrets = knownSecrets;
    this.localOnly = localOnly;
  }

  isLocalOnly() {
    if (typeof this.localOnly === 'function') return Boolean(this.localOnly());
    if (typeof this.localOnly === 'boolean') return this.localOnly;
    return localProvidersOnly(this.env);
  }

  status() {
    const rawOpenai = String(this.env.OPENAI_API_KEY || '').trim();
    const openaiConfigured = rawOpenai.startsWith('sk-') && !rawOpenai.includes('REPLACE') && !rawOpenai.includes('DIN_');
    const anthropicConfigured = Boolean(this.env.ANTHROPIC_API_KEY && String(this.env.ANTHROPIC_API_KEY).trim().length >= 12);
    const geminiConfigured = Boolean(this.env.GEMINI_API_KEY && String(this.env.GEMINI_API_KEY).trim().length >= 12);
    const openrouterConfigured = Boolean(this.env.OPENROUTER_API_KEY && String(this.env.OPENROUTER_API_KEY).trim().length >= 12);
    let ollamaUrl = null;
    try { ollamaUrl = validateOllamaUrl(String(this.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim()); } catch { /* Do not expose malformed configuration. */ }

    return {
      providers: {
        openai: { configured: openaiConfigured },
        anthropic: { configured: anthropicConfigured },
        gemini: { configured: geminiConfigured },
        openrouter: { configured: openrouterConfigured },
        ollama: { configured: Boolean(ollamaUrl && (this.env.OLLAMA_BASE_URL || this.env.OLLAMA_MODEL)), baseUrl: ollamaUrl },
      },
      roles: {
        fast: parseProviderModel(this.env.OPENAI_FAST_MODEL || 'gpt-4.1-mini'),
        primary: parseProviderModel(this.env.OPENAI_TEXT_MODEL || 'gpt-6.1-sol'),
        escalation: parseProviderModel(this.env.OPENAI_ESCALATION_MODEL || this.env.OPENAI_TEXT_MODEL || 'gpt-6.1-sol'),
        vision: parseProviderModel(this.env.ASTINUS_VISION_MODEL || this.env.OPENAI_FAST_MODEL || 'gpt-4.1-mini'),
      },
    };
  }

  isModelConfigured(modelSpec) {
    const { provider } = parseProviderModel(modelSpec);
    const s = this.status().providers[provider];
    return Boolean(s?.configured);
  }

  async responses({ body = {}, timeoutMs = 90_000, signal = undefined } = {}) {
    const { provider, model } = parseProviderModel(body.model, this.env.OPENAI_TEXT_MODEL || 'gpt-6.1-sol');
    if (this.isLocalOnly() && provider !== 'ollama') {
      throw Object.assign(
        new Error(`Privatlivstilstand "local_only" blokerer sky-udbyderen "${provider}". Kun lokal Ollama er tilladt.`),
        { status: 503, code: 'LOCAL_ONLY_BLOCKED' },
      );
    }
    const redactedBody = redactSecrets({ ...body, model }, this.knownSecrets());
    const combinedSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);

    if (provider === 'openai') {
      if (typeof this.openaiRequest !== 'function') {
        throw new Error('OpenAI-klienten er ikke konfigureret.');
      }
      return this.openaiRequest('/responses', { method: 'POST', timeoutMs, body: redactedBody, signal });
    }

    if (provider === 'anthropic') {
      const key = String(this.env.ANTHROPIC_API_KEY || '').trim();
      if (!key) throw Object.assign(new Error('ANTHROPIC_API_KEY mangler på serveren.'), { providerStatus: 401 });
      const payload = buildAnthropicPayload(redactedBody);
      const response = await this.fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        redirect: 'error',
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: combinedSignal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw Object.assign(new Error(`Anthropic API ${response.status}: ${data.error?.message || 'ukendt fejl'}`), {
          providerStatus: response.status,
          providerCode: String(data.error?.type || ''),
        });
      }
      return normalizeAnthropicResponse(data, model);
    }

    if (provider === 'gemini') {
      const key = String(this.env.GEMINI_API_KEY || '').trim();
      if (!key) throw Object.assign(new Error('GEMINI_API_KEY mangler på serveren.'), { providerStatus: 401 });
      const payload = buildGeminiPayload(redactedBody);
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'x-goog-api-key': key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: combinedSignal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw Object.assign(new Error(`Gemini API ${response.status}: ${data.error?.message || 'ukendt fejl'}`), {
          providerStatus: response.status,
          providerCode: String(data.error?.status || ''),
        });
      }
      return normalizeGeminiResponse(data, model);
    }

    if (provider === 'openrouter') {
      const key = String(this.env.OPENROUTER_API_KEY || '').trim();
      if (!key) throw Object.assign(new Error('OPENROUTER_API_KEY mangler på serveren.'), { providerStatus: 401 });
      const payload = buildChatCompletionsPayload(redactedBody);
      const response = await this.fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'X-Title': 'ASTINUS',
        },
        body: JSON.stringify(payload),
        signal: combinedSignal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw Object.assign(new Error(`OpenRouter API ${response.status}: ${data.error?.message || 'ukendt fejl'}`), {
          providerStatus: response.status,
          providerCode: String(data.error?.code || ''),
        });
      }
      return normalizeChatCompletionsResponse(data, 'openrouter', model);
    }

    if (provider === 'ollama') {
      const rawBaseUrl = String(this.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim();
      const baseUrl = validateOllamaUrl(rawBaseUrl).replace(/\/+$/, '');
      const payload = { ...buildChatCompletionsPayload({ ...redactedBody, provider: 'ollama' }), stream: false };
      return this.localModels.chat(model, async () => {
        let providerStatus;
        try {
          const response = await this.fetchImpl(`${baseUrl}/api/chat`, {
            method: 'POST',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: combinedSignal,
          });
          if (!response.ok) {
            providerStatus = response.status;
            throw new Error();
          }
          const data = await response.json();
          combinedSignal.throwIfAborted();
          const current = validateOllamaUrl(String(this.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim());
          if (current !== baseUrl || data?.error || data?.done === false) throw new Error();
          const result = normalizeChatCompletionsResponse(data, 'ollama', model);
          if (!result.output.length) throw new Error();
          return result;
        } catch {
          if (combinedSignal.aborted) combinedSignal.throwIfAborted();
          throw Object.assign(new Error('Ollama kunne ikke levere et gyldigt svar.'), {
            code: 'OLLAMA_UNAVAILABLE', providerStatus,
          });
        }
      });
    }

    throw new Error(`Ikke-understøttet LLM-udbyder: ${provider}`);
  }
}
