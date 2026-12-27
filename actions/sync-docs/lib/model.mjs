/**
 * Calls the model the team configured, with their own key, straight from the runner.
 * No SDK, so the Action needs no install step. The providers match the server's
 * optional LLM assist (`packages/core/src/assist-provider.ts`).
 */

export const PROVIDERS = ['anthropic', 'openai_compatible', 'gemini', 'ollama'];

const DEFAULT_BASE_URL = {
  anthropic: 'https://api.anthropic.com',
  openai_compatible: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  ollama: 'http://127.0.0.1:11434',
};
const REQUEST_TIMEOUT_MS = 8 * 60_000;
const MAX_OUTPUT_TOKENS = 32_000;

/** The configuration is wrong, so every page would fail the same way. */
export class ModelConfigError extends Error {}
/** This one answer can't be used. */
export class ModelAnswerError extends Error {}

export function readModelConfig(env) {
  const provider = String(env.INPUT_MODEL_PROVIDER ?? '').trim().toLowerCase().replace(/-/g, '_');
  const model = String(env.INPUT_MODEL ?? '').trim();
  const apiKey = String(env.INPUT_MODEL_API_KEY ?? '').trim();
  const baseUrl = (String(env.INPUT_MODEL_BASE_URL ?? '').trim() || DEFAULT_BASE_URL[provider] || '').replace(/\/+$/, '');

  if (!PROVIDERS.includes(provider)) {
    throw new ModelConfigError(`mode "rewrite" needs model-provider: ${PROVIDERS.join(', ')}.`);
  }
  if (!model) throw new ModelConfigError('mode "rewrite" needs model: the model id to use at that provider.');
  const url = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
  if (!url) throw new ModelConfigError('model-base-url is not a valid URL.');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local && provider !== 'ollama') {
    throw new ModelConfigError('model-base-url must use https, because the request carries your code and your key.');
  }
  // A model on your own network may need no key; the hosted ones always do.
  if (!apiKey && baseUrl === DEFAULT_BASE_URL[provider] && provider !== 'ollama') {
    throw new ModelConfigError('mode "rewrite" needs model-api-key. Store it as a repository secret.');
  }
  return { provider, model, apiKey, baseUrl };
}

function buildRequest(config, { system, user, schema, schemaName }) {
  const { provider, model, apiKey, baseUrl } = config;
  if (provider === 'anthropic') {
    return {
      url: `${baseUrl}/v1/messages`,
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: {
        model,
        max_tokens: MAX_OUTPUT_TOKENS,
        system,
        messages: [{ role: 'user', content: user }],
        ...(schema ? { output_config: { format: { type: 'json_schema', schema } } } : {}),
      },
    };
  }
  if (provider === 'gemini') {
    return {
      url: `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
      headers: { 'x-goog-api-key': apiKey },
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: schema
          ? { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema } } }
          : { responseMimeType: 'application/json' },
      },
    };
  }
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  if (provider === 'ollama') {
    return {
      url: `${baseUrl}/api/chat`,
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      body: { model, stream: false, format: schema ?? 'json', messages },
    };
  }
  return {
    url: `${baseUrl}/chat/completions`,
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    body: {
      model,
      messages,
      ...(schema
        ? { response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } } }
        : {}),
    },
  };
}

function readAnswer(provider, json) {
  if (provider === 'anthropic') {
    const stop = json?.stop_reason;
    if (stop === 'refusal') throw new ModelAnswerError('the model declined to answer');
    if (stop === 'max_tokens') throw new ModelAnswerError('the answer was cut off');
    if (stop === 'schema_enforcement_failed') throw new ModelAnswerError('the model could not produce the expected format');
    const texts = (json?.content ?? []).filter((block) => block?.type === 'text');
    return {
      text: texts.length > 0 ? texts[texts.length - 1].text : '',
      input: json?.usage?.input_tokens,
      output: json?.usage?.output_tokens,
    };
  }
  if (provider === 'gemini') {
    const candidate = json?.candidates?.[0];
    if (candidate?.finishReason === 'MAX_TOKENS') throw new ModelAnswerError('the answer was cut off');
    if (!candidate) throw new ModelAnswerError('the model declined to answer');
    return {
      text: (candidate.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join(''),
      input: json?.usageMetadata?.promptTokenCount,
      output: (json?.usageMetadata?.candidatesTokenCount ?? 0) + (json?.usageMetadata?.thoughtsTokenCount ?? 0),
    };
  }
  if (provider === 'ollama') {
    if (json?.done_reason === 'length') throw new ModelAnswerError('the answer was cut off');
    return { text: json?.message?.content ?? '', input: json?.prompt_eval_count, output: json?.eval_count };
  }
  const choice = json?.choices?.[0];
  if (choice?.message?.refusal) throw new ModelAnswerError('the model declined to answer');
  if (choice?.finish_reason === 'length') throw new ModelAnswerError('the answer was cut off');
  return { text: choice?.message?.content ?? '', input: json?.usage?.prompt_tokens, output: json?.usage?.completion_tokens };
}

export function parseJsonAnswer(text) {
  const trimmed = String(text ?? '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i);
  const body = fenced ? fenced[1] : trimmed;
  try {
    const value = JSON.parse(body);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Reported below.
  }
  throw new ModelAnswerError('the answer was not valid JSON');
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One question, one JSON answer. Rate limits and server errors are retried; a provider that
 * doesn't take a schema is asked again without one (the prompt describes the format too).
 */
export function createModel(config, { fetchImpl = fetch, sleep = wait } = {}) {
  const usage = { calls: 0, input_tokens: 0, output_tokens: 0 };

  async function ask(question) {
    let schema = question.schema;
    let lastError = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const request = buildRequest(config, { ...question, schema });
      let res;
      try {
        res = await fetchImpl(request.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...request.headers },
          body: JSON.stringify(request.body),
          redirect: 'error', // the key goes to the configured address and nowhere else
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        lastError = new ModelAnswerError(`no answer from ${config.provider} (${err?.name === 'TimeoutError' ? 'timed out' : 'connection failed'})`);
        await sleep(2000 * 2 ** attempt);
        continue;
      }
      if (res.ok) {
        usage.calls += 1;
        const answer = readAnswer(config.provider, await res.json());
        usage.input_tokens += Number(answer.input ?? 0);
        usage.output_tokens += Number(answer.output ?? 0);
        return parseJsonAnswer(answer.text);
      }
      const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      if ([401, 403, 404].includes(res.status)) {
        throw new ModelConfigError(`${config.provider} refused the request (${res.status}). Check model, model-api-key and model-base-url. ${detail}`);
      }
      if (res.status === 400 && schema) {
        schema = null;
        lastError = new ModelAnswerError(`${config.provider} rejected the request (400). ${detail}`);
        continue;
      }
      lastError = new ModelAnswerError(`${config.provider} answered ${res.status}. ${detail}`);
      if (res.status !== 429 && res.status < 500) throw lastError;
      const retryAfter = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 2000 * 2 ** attempt);
    }
    throw lastError;
  }

  return { ask, usage, label: `${config.provider}/${config.model}` };
}
