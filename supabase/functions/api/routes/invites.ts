// FR-A01 / FR-B03 — a signed-in user accepts an invitation (student, assistant or guardian).
import { createRoute, z } from '@hono/zod-openapi';
import type { RouteModule } from '../lib/app_types.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { ApiError } from '../lib/errors.ts';
import { requireUser } from '../lib/guards.ts';
import { errorResponse, security } from '../lib/schemas.ts';

const route = createRoute({
  method: 'post', path: '/api/invites/accept', tags: ['Invitations'], security: security.bearer,
  summary: 'Accept an invitation link',
  description: 'Invitations expire after 7 days and can be used once. Guardians must send consent=true (Law 91/2025/QH15).',
  request: { body: { required: true, content: { 'application/json': { schema: z.object({
    token: z.string().min(1).max(256),
    consent: z.boolean().optional(),
    consentTextVersion: z.string().max(40).optional(),
  }).openapi('AcceptInviteRequest') } } } },
  responses: {
    200: { description: 'Accepted', content: { 'application/json': { schema: z.object({ ok: z.literal(true), kind: z.string(), tenantId: z.string() }).openapi('AcceptInviteResponse') } } },
    401: errorResponse('Not signed in'),
    404: errorResponse('Invalid or expired invitation'),
    409: errorResponse('Already used'),
    422: errorResponse('Consent required'),
  },
});

export const inviteRoutes: RouteModule = (app, deps) => {
  app.openapi(route, async (c) => {
    const { userId } = await requireUser(c, deps);
    const { token, consent, consentTextVersion } = c.req.valid('json');
    if (token.length < 22) throw new ApiError(404, 'not_found', 'Invalid invitation');
    const r = await deps.admin.acceptInvitation({ userId, tokenSha256Hex: await sha256Hex(token), consent: consent === true, consentTextVersion: consentTextVersion ?? 'v1' });
    switch (r.status) {
      case 'ok':
        deps.log('info', 'invitation accepted', { tenant_id: r.tenantId, kind: r.kind });
        return c.json({ ok: true as const, kind: r.kind, tenantId: r.tenantId }, 200);
      case 'consent_required': throw new ApiError(422, 'consent_required', 'Consent is required');
      case 'already_used': throw new ApiError(409, 'already_used', 'Invitation already used');
      case 'conflict': throw new ApiError(409, 'conflict', 'Already linked');
      default: throw new ApiError(404, 'not_found', 'Invalid or expired invitation');
    }
  });
};
