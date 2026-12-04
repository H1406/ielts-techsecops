// Zalo Bot API client (Zalo Bot Platform, https://bot.zaloplatforms.com).
// Base: https://bot-api.zaloplatforms.com/bot<TOKEN>/<method>; JSON in, `{ ok, result | error_code, description }` out.
// The token is part of the URL: never log request URLs.
import type { ZaloBot, ZaloBotInfo, ZaloWebhookInfo } from '../deps.ts';

export const ZALO_BOT_API_BASE = 'https://bot-api.zaloplatforms.com';

export class ZaloApiError extends Error {
  constructor(readonly method: string, readonly errorCode: number | null, readonly httpStatus: number | null, description: string) {
    super(`zalo ${method} failed: ${errorCode ?? httpStatus ?? 'network'} ${description}`.trim());
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ZaloClientOptions {
  token: string;
  baseUrl?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

export function createZaloBotClient(opts: ZaloClientOptions): ZaloBot {
  const base = (opts.baseUrl ?? ZALO_BOT_API_BASE).replace(/\/+$/, '');
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => fetch(i, init));
  const timeoutMs = opts.timeoutMs ?? 10_000;

  async function call<T>(method: string, body?: Record<string, unknown>): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${base}/bot${opts.token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new ZaloApiError(method, null, null, e instanceof Error ? e.name : 'network_error');
    } finally {
      clearTimeout(timer);
    }
    // deno-lint-ignore no-explicit-any
    const json: any = await res.json().catch(() => null);
    if (!res.ok || !json || json.ok !== true) {
      throw new ZaloApiError(method, typeof json?.error_code === 'number' ? json.error_code : null, res.status,
        typeof json?.description === 'string' ? json.description : 'unexpected response');
    }
    return json.result as T;
  }

  const webhookInfo = (r: { url?: string; updated_at?: string | number } | null): ZaloWebhookInfo =>
    ({ url: r?.url ? r.url : null, updatedAt: r?.updated_at ?? null });

  return {
    async getMe(): Promise<ZaloBotInfo> {
      // deno-lint-ignore no-explicit-any
      const r = await call<any>('getMe');
      return { id: String(r?.id ?? ''), accountName: r?.account_name ?? null, canJoinGroups: typeof r?.can_join_groups === 'boolean' ? r.can_join_groups : null, raw: r };
    },
    async sendMessage(chatId, text) {
      const r = await call<{ message_id?: string | number }>('sendMessage', { chat_id: chatId, text });
      return { messageId: r?.message_id != null ? String(r.message_id) : null };
    },
    async setWebhook(url, secretToken) {
      if (secretToken.length < 8 || secretToken.length > 256) throw new Error('secret_token must be 8–256 characters');
      return webhookInfo(await call('setWebhook', { url, secret_token: secretToken }));
    },
    async getWebhookInfo() {
      return webhookInfo(await call('getWebhookInfo'));
    },
    async deleteWebhook() {
      return webhookInfo(await call('deleteWebhook'));
    },
  };
}
