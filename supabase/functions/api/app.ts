// Routed API for IELTS TeachSecOps (one Supabase Edge Function, many routes).
// Hono + @hono/zod-openapi: every route is declared with a zod schema, validated at runtime and
// published in /api/openapi.json; Swagger UI at /api/docs.
import { OpenAPIHono } from '@hono/zod-openapi';
import { swaggerUI } from '@hono/swagger-ui';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { Deps } from './deps.ts';
import type { AppEnv } from './lib/app_types.ts';
import { ApiError } from './lib/errors.ts';
import { SECURITY_SCHEMES } from './lib/schemas.ts';
import { analyticsRoutes } from './routes/analytics.ts';
import { guardianRoutes } from './routes/guardian.ts';
import { healthRoutes } from './routes/health.ts';
import { homeworkRoutes } from './routes/homework.ts';
import { inviteRoutes } from './routes/invites.ts';
import { opsRoutes } from './routes/ops.ts';
import { schedulerRoutes } from './routes/scheduler.ts';
import { teacherRoutes } from './routes/teacher.ts';
import { zaloLinkRoutes } from './routes/zalo_links.ts';
import { zaloWebhookRoutes } from './routes/zalo_webhook.ts';

export const API_VERSION = '1.0.0';

export function createApp(deps: Deps) {
  const app = new OpenAPIHono<AppEnv>({
    // Invalid input → 422 { error: { code, message } } (CLAUDE.md §9).
    defaultHook: (result, c) => {
      if (!result.success) {
        const message = result.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; ');
        return c.json({ error: { code: 'invalid_request', message } }, 422);
      }
    },
  });

  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id') ?? crypto.randomUUID();
    c.set('requestId', requestId);
    await next();
    c.header('x-request-id', requestId);
  });
  app.use('/api/*', cors({
    origin: deps.config.appBaseUrl || '*',
    allowHeaders: ['authorization', 'x-client-info', 'apikey', 'content-type', 'x-request-id'],
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  }));
  app.use('/api/*', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: { code: 'payload_too_large', message: 'Body over 1 MB' } }, 413) }));

  // Every error response is logged once with the request id, so a client report ("Mã lỗi: <request_id>")
  // leads straight to the log line. 4xx = warn (caller's mistake), 5xx = error with the database cause.
  app.onError((err, c) => {
    const base = { request_id: c.get('requestId'), method: c.req.method, path: c.req.path };
    if (err instanceof ApiError) {
      deps.log(err.status >= 500 ? 'error' : 'warn', 'request_failed', { ...base, status: err.status, code: err.code });
      return c.json({ error: { code: err.code, message: err.message } }, err.status);
    }
    const cause = err instanceof Error && err.cause && typeof err.cause === 'object' ? err.cause : undefined;
    deps.log('error', 'unhandled', { ...base, status: 500, error: err instanceof Error ? err.message : String(err), ...(cause ? { cause } : {}) });
    return c.json({ error: { code: 'internal', message: 'Internal error' } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: 'not_found', message: `No route ${c.req.method} ${c.req.path}` } }, 404));

  for (const register of [healthRoutes, guardianRoutes, inviteRoutes, schedulerRoutes, zaloWebhookRoutes, zaloLinkRoutes, teacherRoutes, homeworkRoutes, analyticsRoutes, opsRoutes]) {
    register(app, deps);
  }

  for (const [name, scheme] of Object.entries(SECURITY_SCHEMES)) {
    app.openAPIRegistry.registerComponent('securitySchemes', name, scheme as never);
  }

  app.doc('/api/openapi.json', (c) => {
    // On Supabase the gateway prefix (/functions/v1) is not visible to the function, so prefer the configured
    // public URL; locally, derive it from the request.
    const fromRequest = new URL(c.req.url).origin;
    return {
      openapi: '3.0.3',
      info: {
        title: 'IELTS TeachSecOps API',
        version: API_VERSION,
        description:
          'Routed backend (Supabase Edge Function `api`). Business rules: see CLAUDE.md / SRS codes in each route. ' +
          'Errors are JSON `{ error: { code, message } }`.',
      },
      servers: [{ url: deps.config.publicApiUrl ?? fromRequest }],
      tags: [
        { name: 'System' }, { name: 'Guardian' }, { name: 'Invitations' }, { name: 'Scheduler' },
        { name: 'Zalo bot', description: 'Webhook called by the Zalo Bot Platform' },
        { name: 'Zalo linking', description: 'Teacher links guardians, students and class groups' },
        { name: 'Zalo delivery', description: 'Weekly report delivery tracking (FR-H05)' },
        { name: 'Homework', description: 'Web homework: assign, answer online (MCQ, T/F/NG, gap fill), auto-grade, results (FR-HW)' },
        { name: 'Analytics', description: 'Before/after personalization analysis and the DA agent (teacher only)' },
        { name: 'Reports', description: 'Weekly reports (FR-H04)' }, { name: 'Data governance', description: 'Deletion on request (FR-K02)' },
        { name: 'Notifications', description: 'Web push, email and Zalo notices (FR-G01, FR-F04, FR-G04)' }, { name: 'Ops' },
      ],
    };
  });

  // Relative URL so it works behind /functions/v1/api/docs and locally at /api/docs.
  app.get('/api/docs', swaggerUI({ url: './openapi.json', persistAuthorization: true }));
  app.get('/api', (c) => c.redirect('./api/docs'));

  return app;
}
