// Shared OpenAPI schemas (zod) and security requirements.
import { z } from '@hono/zod-openapi';

export const ErrorSchema = z.object({
  error: z.object({ code: z.string().openapi({ example: 'forbidden' }), message: z.string() }),
}).openapi('Error');

export const errorResponse = (description: string) => ({ content: { 'application/json': { schema: ErrorSchema } }, description });

export const OkSchema = z.object({ ok: z.literal(true) }).openapi('Ok');

export const Uuid = z.string().uuid();
export const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).openapi({ example: '2026-12-07' });

export const security = {
  bearer: [{ bearerAuth: [] }],
  scheduler: [{ schedulerSecret: [] }],
  ops: [{ opsSecret: [] }],
  zalo: [{ zaloWebhookSecret: [] }],
};

export const SECURITY_SCHEMES = {
  bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Supabase Auth access token of a signed-in user.' },
  schedulerSecret: { type: 'apiKey', in: 'header', name: 'x-scheduler-secret', description: 'SCHEDULER_SECRET (pg_cron).' },
  opsSecret: { type: 'apiKey', in: 'header', name: 'x-ops-secret', description: 'OPS_SECRET (operators only).' },
  zaloWebhookSecret: { type: 'apiKey', in: 'header', name: 'X-Bot-Api-Secret-Token', description: 'ZALO_WEBHOOK_SECRET, sent by Zalo with each webhook call.' },
} as const;
