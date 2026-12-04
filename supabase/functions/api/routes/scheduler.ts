import { createRoute, z } from '@hono/zod-openapi';
import type { RouteModule } from '../lib/app_types.ts';
import { requireSecret } from '../lib/guards.ts';
import { errorResponse, security } from '../lib/schemas.ts';
import { tick } from '../services/scheduler.ts';

const DispatchSummary = z.object({
  claimed: z.number(), sent: z.number(), retry: z.number(), failed: z.number(), deferred: z.number(), cancelled: z.number(),
}).openapi('DispatchSummary');

const route = createRoute({
  method: 'post', path: '/api/scheduler/tick', tags: ['Scheduler'], security: security.scheduler,
  summary: 'Run due jobs once and drain the Zalo outbox and notification queue (pg_cron, every 5 min)',
  description: 'Idempotent: each job runs once per tenant-day (job_runs). Safe to call repeatedly.',
  responses: {
    200: { description: 'Jobs run', content: { 'application/json': { schema: z.object({
      ok: z.literal(true),
      ran: z.array(z.object({ tenant: z.string(), job: z.string(), ok: z.boolean(), out: z.record(z.string(), z.unknown()).optional() })),
      dispatch: DispatchSummary,
      notifications: z.object({ claimed: z.number(), sent: z.number(), retry: z.number(), failed: z.number(), deferred: z.number() }),
    }).openapi('TickResult') } } },
    401: errorResponse('Bad secret'),
    503: errorResponse('Secret not configured'),
  },
});

export const schedulerRoutes: RouteModule = (app, deps) => {
  app.openapi(route, async (c) => {
    requireSecret(c, 'x-scheduler-secret', deps.config.schedulerSecret);
    const r = await tick(deps);
    return c.json({ ok: true as const, ...r }, 200);
  });
};

export { DispatchSummary };
