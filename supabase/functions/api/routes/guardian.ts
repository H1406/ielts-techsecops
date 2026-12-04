// FR-A03 / FR-H / FR-I03 — guardian opens the weekly report with a tokenized link, no account.
// The token lives in the URL fragment of /r#<token> and is POSTed here, so it never reaches logs.
import { createRoute, z } from '@hono/zod-openapi';
import type { RouteModule } from '../lib/app_types.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { ApiError } from '../lib/errors.ts';
import { errorResponse } from '../lib/schemas.ts';

const route = createRoute({
  method: 'post', path: '/api/guardian/report', tags: ['Guardian'],
  summary: 'Latest sent weekly report for a guardian link token',
  description: 'Returns only guardian-safe fields (no submission content, self-reported reasons or private notes). Every invalid token gets the same 404.',
  request: { body: { required: true, content: { 'application/json': { schema: z.object({ token: z.string().min(1).max(256) }).openapi('GuardianReportRequest') } } } },
  responses: {
    200: { description: 'Report', content: { 'application/json': { schema: z.record(z.string(), z.unknown()).openapi('GuardianReport') } } },
    404: errorResponse('Invalid or expired link, or no report yet'),
  },
});

export const guardianRoutes: RouteModule = (app, deps) => {
  app.openapi(route, async (c) => {
    const { token } = c.req.valid('json');
    if (token.length < 22 || token.length > 128) throw new ApiError(404, 'not_found', 'Invalid or expired link');
    const r = await deps.admin.guardianReport(await sha256Hex(token));
    if (r.status === 'invalid') {
      deps.log('warn', 'guardian token rejected', { request_id: c.get('requestId') });
      throw new ApiError(404, 'not_found', 'Invalid or expired link');
    }
    deps.log('info', 'guardian report served', { tenant_id: r.tenantId, has_report: r.status === 'ok' });
    if (r.status === 'no_report') throw new ApiError(404, 'no_report', 'No report yet');
    return c.json(r.body, 200);
  });
};
