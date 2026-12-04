// Operator endpoints for the Zalo bot (protected by OPS_SECRET). Used once at setup and for diagnostics.
import { createRoute, z } from '@hono/zod-openapi';
import type { RouteModule } from '../lib/app_types.ts';
import { ApiError } from '../lib/errors.ts';
import { requireSecret } from '../lib/guards.ts';
import { errorResponse, security } from '../lib/schemas.ts';
import { dispatchOutbox } from '../services/dispatcher.ts';
import { DispatchSummary } from './scheduler.ts';

const WebhookInfo = z.object({ url: z.string().nullable(), updatedAt: z.union([z.string(), z.number()]).nullable() }).openapi('ZaloWebhookInfo');

const botStatus = createRoute({
  method: 'get', path: '/api/ops/zalo/bot', tags: ['Ops'], security: security.ops,
  summary: 'Bot identity (getMe) and current webhook (getWebhookInfo)',
  responses: {
    200: { description: 'Bot status', content: { 'application/json': { schema: z.object({
      bot: z.object({ id: z.string(), accountName: z.string().nullable(), canJoinGroups: z.boolean().nullable() }),
      webhook: WebhookInfo, expectedWebhookUrl: z.string().nullable(),
    }) } } },
    401: errorResponse('Bad secret'), 503: errorResponse('Bot or secret not configured'),
  },
});

const setWebhook = createRoute({
  method: 'post', path: '/api/ops/zalo/webhook', tags: ['Ops'], security: security.ops,
  summary: 'Point the bot webhook at this API (setWebhook with ZALO_WEBHOOK_SECRET)',
  request: { body: { required: false, content: { 'application/json': { schema: z.object({ url: z.string().url().optional() }) } } } },
  responses: {
    200: { description: 'Webhook set', content: { 'application/json': { schema: WebhookInfo } } },
    401: errorResponse('Bad secret'), 422: errorResponse('No public URL known'), 503: errorResponse('Bot or secret not configured'),
  },
});

const dispatchNow = createRoute({
  method: 'post', path: '/api/ops/zalo/dispatch', tags: ['Ops'], security: security.ops,
  summary: 'Drain the Zalo outbox now (same as the scheduler does every tick)',
  responses: { 200: { description: 'Dispatched', content: { 'application/json': { schema: DispatchSummary } } }, 401: errorResponse('Bad secret') },
});

const testMessage = createRoute({
  method: 'post', path: '/api/ops/zalo/test-message', tags: ['Ops'], security: security.ops,
  summary: 'Send a plain text message to a chat id (connectivity test)',
  request: { body: { required: true, content: { 'application/json': { schema: z.object({ chatId: z.string().min(1), text: z.string().min(1).max(2000) }) } } } },
  responses: {
    200: { description: 'Sent', content: { 'application/json': { schema: z.object({ messageId: z.string().nullable() }) } } },
    401: errorResponse('Bad secret'), 502: errorResponse('Zalo refused the message'), 503: errorResponse('Bot not configured'),
  },
});

export const opsRoutes: RouteModule = (app, deps) => {
  const bot = () => {
    if (!deps.bot) throw new ApiError(503, 'not_configured', 'ZALO_BOT_TOKEN is not configured');
    return deps.bot;
  };
  const webhookUrl = () => (deps.config.publicApiUrl ? `${deps.config.publicApiUrl.replace(/\/+$/, '')}/api/zalo/webhook` : null);

  app.openapi(botStatus, async (c) => {
    requireSecret(c, 'x-ops-secret', deps.config.opsSecret);
    const b = bot();
    const [me, webhook] = await Promise.all([b.getMe(), b.getWebhookInfo()]);
    return c.json({ bot: { id: me.id, accountName: me.accountName, canJoinGroups: me.canJoinGroups }, webhook, expectedWebhookUrl: webhookUrl() }, 200);
  });

  app.openapi(setWebhook, async (c) => {
    requireSecret(c, 'x-ops-secret', deps.config.opsSecret);
    const b = bot();
    if (!deps.config.zaloWebhookSecret) throw new ApiError(503, 'not_configured', 'ZALO_WEBHOOK_SECRET is not configured');
    const body = await c.req.json().catch(() => ({})) as { url?: string };
    const url = body.url ?? webhookUrl();
    if (!url) throw new ApiError(422, 'no_url', 'Set PUBLIC_API_URL or pass url');
    return c.json(await b.setWebhook(url, deps.config.zaloWebhookSecret), 200);
  });

  app.openapi(dispatchNow, async (c) => {
    requireSecret(c, 'x-ops-secret', deps.config.opsSecret);
    return c.json(await dispatchOutbox(deps), 200);
  });

  app.openapi(testMessage, async (c) => {
    requireSecret(c, 'x-ops-secret', deps.config.opsSecret);
    const { chatId, text } = c.req.valid('json');
    try {
      return c.json(await bot().sendMessage(chatId, text), 200);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(502, 'zalo_error', e instanceof Error ? e.message : String(e));
    }
  });
};
