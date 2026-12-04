import { describe, expect, it } from 'vitest';
import { createZaloBotClient, ZaloApiError } from './client.ts';

function fakeFetch(responses: { status?: number; body: unknown }[]) {
  const calls: { url: string; body: unknown }[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    const r = responses.shift() ?? { body: { ok: true, result: {} } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  };
  return { fn, calls };
}

describe('Zalo Bot API client', () => {
  it('calls https://bot-api.zaloplatforms.com/bot<token>/<method> with JSON', async () => {
    const f = fakeFetch([{ body: { ok: true, result: { message_id: 99, date: 1 } } }]);
    const bot = createZaloBotClient({ token: '123:abc', fetch: f.fn });
    expect(await bot.sendMessage('chat-1', 'xin chào')).toEqual({ messageId: '99' });
    expect(f.calls[0]).toEqual({ url: 'https://bot-api.zaloplatforms.com/bot123:abc/sendMessage', body: { chat_id: 'chat-1', text: 'xin chào' } });
  });

  it('maps getMe, webhook info and setWebhook', async () => {
    const f = fakeFetch([
      { body: { ok: true, result: { id: 5, account_name: 'bot', can_join_groups: false } } },
      { body: { ok: true, result: { url: 'https://x/api/zalo/webhook', updated_at: 1 } } },
      { body: { ok: true, result: { url: 'https://x/api/zalo/webhook', updated_at: 2 } } },
      { body: { ok: true, result: { url: '', updated_at: 3 } } },
    ]);
    const bot = createZaloBotClient({ token: 't', baseUrl: 'https://mock/', fetch: f.fn });
    expect(await bot.getMe()).toMatchObject({ id: '5', accountName: 'bot', canJoinGroups: false });
    expect(await bot.getWebhookInfo()).toEqual({ url: 'https://x/api/zalo/webhook', updatedAt: 1 });
    expect(await bot.setWebhook('https://x/api/zalo/webhook', 'secret-123')).toEqual({ url: 'https://x/api/zalo/webhook', updatedAt: 2 });
    expect(f.calls[2]).toEqual({ url: 'https://mock/bott/setWebhook', body: { url: 'https://x/api/zalo/webhook', secret_token: 'secret-123' } });
    expect(await bot.deleteWebhook()).toEqual({ url: null, updatedAt: 3 });
    await expect(bot.setWebhook('https://x', 'short')).rejects.toThrow(/8–256/);
  });

  it('throws ZaloApiError on ok:false, HTTP errors and network failures', async () => {
    const bot = createZaloBotClient({ token: 't', fetch: fakeFetch([{ status: 400, body: { ok: false, error_code: 400, description: 'chat not found' } }]).fn });
    const err = await bot.sendMessage('x', 'y').catch((e) => e);
    expect(err).toBeInstanceOf(ZaloApiError);
    expect(err.errorCode).toBe(400);
    expect(err.message).toContain('chat not found');
    expect(err.message).not.toContain('bott'); // the token-bearing URL is never in the error

    const bad = createZaloBotClient({ token: 't', fetch: async () => new Response('not json', { status: 502 }) });
    await expect(bad.getMe()).rejects.toMatchObject({ httpStatus: 502 });

    const down = createZaloBotClient({ token: 't', fetch: async () => { throw new TypeError('fetch failed'); } });
    await expect(down.getMe()).rejects.toMatchObject({ errorCode: null, httpStatus: null });
  });
});
