// Zalo Bot webhook. Zalo sends the secret configured with setWebhook in X-Bot-Api-Secret-Token.
// Always answers 200 quickly once authenticated, so Zalo does not retry storms; failures are logged.
import { createRoute, z } from '@hono/zod-openapi';
import { parseZaloUpdate } from '../../_shared/domain/zalo.ts';
import type { RouteModule } from '../lib/app_types.ts';
import { requireSecret } from '../lib/guards.ts';
import { errorResponse, security } from '../lib/schemas.ts';
import { handleInbound } from '../services/webhook.ts';

const ZaloUpdate = z.object({
  ok: z.boolean().optional(),
  result: z.object({
    event_name: z.string().openapi({ example: 'message.text.received' }),
    message: z.object({
      message_id: z.union([z.string(), z.number()]),
      date: z.number().optional(),
      text: z.string().optional(),
      from: z.object({ id: z.union([z.string(), z.number()]), display_name: z.string().optional(), is_bot: z.boolean().optional() }),
      chat: z.object({ id: z.union([z.string(), z.number()]), chat_type: z.string().optional().openapi({ example: 'PRIVATE' }) }),
    }).passthrough().optional(), // other event types are acknowledged and ignored
  }).passthrough(),
}).passthrough().openapi('ZaloUpdate', {
  example: {
    ok: true,
    result: {
      event_name: 'message.text.received',
      message: {
        message_id: 'm-1', date: 1765000000000, text: '/link ABCDE-FGHJK',
        from: { id: 'zalo-user-1', display_name: 'Phụ huynh A', is_bot: false },
        chat: { id: 'zalo-user-1', chat_type: 'PRIVATE' },
      },
    },
  },
});

const route = createRoute({
  method: 'post', path: '/api/zalo/webhook', tags: ['Zalo bot'], security: security.zalo,
  summary: 'Inbound updates from the Zalo Bot Platform',
  description:
    'Commands: `/link <code>` (or just the code), `/dongy` (consent), `/stop`, `/help`. In a class group, @mention the bot with the class code. ' +
    'Personal codes are refused in groups and class codes are refused in private chats.',
  request: { body: { required: true, content: { 'application/json': { schema: ZaloUpdate } } } },
  responses: {
    200: { description: 'Handled (or ignored)', content: { 'application/json': { schema: z.object({ ok: z.literal(true), outcome: z.string() }).openapi('ZaloWebhookResult') } } },
    401: errorResponse('Bad secret'),
    503: errorResponse('Webhook secret not configured'),
  },
});

export const zaloWebhookRoutes: RouteModule = (app, deps) => {
  app.openapi(route, async (c) => {
    requireSecret(c, 'X-Bot-Api-Secret-Token', deps.config.zaloWebhookSecret);
    const msg = parseZaloUpdate(c.req.valid('json'));
    if (!msg) return c.json({ ok: true as const, outcome: 'ignored' }, 200);
    try {
      const r = await handleInbound(deps, msg);
      return c.json({ ok: true as const, outcome: r.outcome }, 200);
    } catch (e) {
      deps.log('error', 'zalo inbound failed', { error: e instanceof Error ? e.message : String(e), request_id: c.get('requestId') });
      return c.json({ ok: true as const, outcome: 'error' }, 200);
    }
  });
};
