import { createRoute, z } from '@hono/zod-openapi';
import type { RouteModule } from '../lib/app_types.ts';

const route = createRoute({
  method: 'get', path: '/api/health', tags: ['System'], summary: 'Liveness and configuration check',
  responses: {
    200: {
      description: 'Service is up',
      content: { 'application/json': { schema: z.object({
        ok: z.literal(true),
        time: z.string(),
        zalo: z.object({ botConfigured: z.boolean(), webhookSecretConfigured: z.boolean(), groupsEnabled: z.boolean() }),
      }).openapi('Health') } },
    },
  },
});

export const healthRoutes: RouteModule = (app, deps) => {
  app.openapi(route, (c) => c.json({
    ok: true as const,
    time: deps.now().toISOString(),
    zalo: { botConfigured: !!deps.bot, webhookSecretConfigured: !!deps.config.zaloWebhookSecret, groupsEnabled: deps.config.zaloGroupsEnabled },
  }, 200));
};
