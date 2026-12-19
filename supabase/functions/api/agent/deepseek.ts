// DeepSeek chat-completions client for the DA agent (OpenAI-compatible API, function calling).
// Secrets: DEEPSEEK_API_KEY (required to turn the agent on), DEEPSEEK_MODEL (default `deepseek-flash`, the
// current Flash model), DEEPSEEK_API_BASE (default https://api.deepseek.com). Any OpenAI-compatible endpoint works.
// Never logs prompts or answers: they hold class figures.
import type { LlmClient, LlmMessage, LlmToolCall } from '../deps.ts';
import { ApiError } from '../lib/errors.ts';

export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash';
export const DEEPSEEK_DEFAULT_BASE = 'https://api.deepseek.com';

interface ChatResponse {
  choices?: { message?: { content?: string | null; tool_calls?: LlmToolCall[]; reasoning_content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}

export function createDeepSeekClient(opts: {
  apiKey: string; model?: string; baseUrl?: string; timeoutMs?: number; fetch?: typeof fetch;
}): LlmClient {
  const model = opts.model || DEEPSEEK_DEFAULT_MODEL;
  const base = (opts.baseUrl || DEEPSEEK_DEFAULT_BASE).replace(/\/+$/, '');
  const doFetch = opts.fetch ?? fetch;
  return {
    model,
    async chat({ messages, tools, temperature = 0.2, maxTokens = 1500 }) {
      let res: Response;
      try {
        res = await doFetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
          body: JSON.stringify({
            model, messages, temperature, max_tokens: maxTokens, stream: false,
            ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
          }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
        });
      } catch (e) {
        throw new ApiError(502, 'agent_unreachable', `Model API unreachable: ${e instanceof Error ? e.name : 'error'}`);
      }
      const body = (await res.json().catch(() => ({}))) as ChatResponse;
      if (res.status === 401 || res.status === 403) throw new ApiError(502, 'agent_auth_failed', 'The model API refused the key (check DEEPSEEK_API_KEY)');
      if (res.status === 429) throw new ApiError(429, 'agent_rate_limited', 'The model API is busy or out of credit; try again later');
      if (!res.ok) throw new ApiError(502, 'agent_failed', `Model API error ${res.status}`);
      const m = body.choices?.[0]?.message;
      if (!m) throw new ApiError(502, 'agent_failed', 'Model API returned no message');
      const message: LlmMessage = { role: 'assistant', content: m.content ?? null };
      if (m.tool_calls?.length) message.tool_calls = m.tool_calls;
      if (m.reasoning_content) message.reasoning_content = m.reasoning_content;
      const usage = body.usage ? { promptTokens: body.usage.prompt_tokens ?? 0, completionTokens: body.usage.completion_tokens ?? 0 } : null;
      return { message, usage };
    },
  };
}
