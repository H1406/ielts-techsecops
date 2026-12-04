// Teacher-facing Zalo linking and delivery tracking. All calls act as the signed-in user (RLS + RPC checks).
import { createRoute, z } from '@hono/zod-openapi';
import { LINK_CODE_TTL_HOURS, linkCodeFromBytes, normalizeLinkCode } from '../../_shared/domain/zalo.ts';
import type { RouteModule } from '../lib/app_types.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { ApiError } from '../lib/errors.ts';
import { requirePerm, requireUser } from '../lib/guards.ts';
import { errorResponse, LocalDate, security, Uuid } from '../lib/schemas.ts';

const TargetKind = z.enum(['guardian', 'student', 'class_group']);

const createCode = createRoute({
  method: 'post', path: '/api/zalo/link-codes', tags: ['Zalo linking'], security: security.bearer,
  summary: 'Create a one-time code that links a Zalo chat to a guardian, a student or a class group',
  description:
    `guardian → targetId is a guardian_links.id (needs guardian.write); student → students.id (student.write); ` +
    `class_group → classes.id (class.write in scope). The code is shown once, only its hash is stored, it expires in ${LINK_CODE_TTL_HOURS} h, ` +
    'and creating a new code revokes the previous unused one.',
  request: { body: { required: true, content: { 'application/json': { schema: z.object({ targetKind: TargetKind, targetId: Uuid }).openapi('CreateLinkCodeRequest') } } } },
  responses: {
    201: { description: 'Code created', content: { 'application/json': { schema: z.object({
      id: z.string(), code: z.string().openapi({ example: 'ABCDE-FGHJK' }), expiresAt: z.string(), instructions: z.string(),
    }).openapi('LinkCode') } } },
    401: errorResponse('Not signed in'),
    403: errorResponse('No permission for this target'),
    422: errorResponse('Invalid body'),
  },
});

const ChatSchema = z.object({
  id: z.string(), tenantId: z.string(), chatKind: z.enum(['private', 'group']), targetKind: TargetKind,
  guardianLinkId: z.string().nullable(), studentId: z.string().nullable(), classId: z.string().nullable(),
  displayName: z.string().nullable(), linkedAt: z.string(), lastInboundAt: z.string().nullable(),
}).openapi('ZaloChat');

const listChats = createRoute({
  method: 'get', path: '/api/zalo/chats', tags: ['Zalo linking'], security: security.bearer,
  summary: 'Linked Zalo chats visible to the caller',
  description: 'Assistants see class groups and students in their classes, never guardian chats (no guardian.contact.read).',
  request: { query: z.object({ tenantId: Uuid, classId: Uuid.optional(), studentId: Uuid.optional() }) },
  responses: {
    200: { description: 'Chats', content: { 'application/json': { schema: z.object({ chats: z.array(ChatSchema) }) } } },
    401: errorResponse('Not signed in'),
  },
});

const unlinkChat = createRoute({
  method: 'delete', path: '/api/zalo/chats/{id}', tags: ['Zalo linking'], security: security.bearer,
  summary: 'Unlink a chat; pending messages to it are cancelled',
  request: { params: z.object({ id: Uuid }) },
  responses: { 204: { description: 'Unlinked' }, 401: errorResponse('Not signed in'), 403: errorResponse('Forbidden') },
});

const DeliverySchema = z.object({
  id: z.string(), reportId: z.string(), weekStart: z.string(), studentId: z.string(), studentName: z.string().nullable(),
  guardianLinkId: z.string().nullable(), status: z.enum(['pending', 'sent', 'delivered', 'opened', 'failed']),
  attempts: z.number(), lastError: z.string().nullable(), sentAt: z.string().nullable(), openedAt: z.string().nullable(),
}).openapi('ZaloDelivery');

const listDeliveries = createRoute({
  method: 'get', path: '/api/zalo/deliveries', tags: ['Zalo delivery'], security: security.bearer,
  summary: 'Weekly report delivery status over Zalo (FR-H05)',
  description: '`sentRate` = accepted by Zalo ÷ all deliveries (target ≥ 98%). `openedRate` counts guardians who opened the detail link.',
  request: { query: z.object({ tenantId: Uuid, weekStart: LocalDate }) },
  responses: {
    200: { description: 'Deliveries', content: { 'application/json': { schema: z.object({
      summary: z.object({ total: z.number(), pending: z.number(), sent: z.number(), opened: z.number(), failed: z.number(), sentRate: z.number().nullable(), openedRate: z.number().nullable() }),
      deliveries: z.array(DeliverySchema),
    }).openapi('ZaloDeliveries') } } },
    401: errorResponse('Not signed in'),
    403: errorResponse('Needs report.review'),
  },
});

const retryDelivery = createRoute({
  method: 'post', path: '/api/zalo/deliveries/{id}/retry', tags: ['Zalo delivery'], security: security.bearer,
  summary: 'Retry a failed delivery now (needs report.send)',
  request: { params: z.object({ id: Uuid }) },
  responses: {
    200: { description: 'Requeued', content: { 'application/json': { schema: z.object({ requeued: z.number() }) } } },
    401: errorResponse('Not signed in'), 403: errorResponse('Forbidden'),
  },
});

const rate = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 1000) / 10);

export const zaloLinkRoutes: RouteModule = (app, deps) => {
  app.openapi(createCode, async (c) => {
    const { repo } = await requireUser(c, deps);
    const { targetKind, targetId } = c.req.valid('json');
    let code: string | null = null;
    while (!code) code = linkCodeFromBytes(deps.randomBytes(32));
    const created = await repo.createLinkCode(targetKind, targetId, await sha256Hex(normalizeLinkCode(code)!));
    const instructions = targetKind === 'class_group'
      ? `Thêm bot vào nhóm Zalo của lớp, sau đó gửi trong nhóm: @<tên bot> /link ${code}`
      : `Nhắn riêng cho bot Zalo: /link ${code}`;
    return c.json({ id: created.id, code, expiresAt: created.expiresAt, instructions }, 201);
  });

  app.openapi(listChats, async (c) => {
    const { repo } = await requireUser(c, deps);
    const q = c.req.valid('query');
    return c.json({ chats: await repo.listChats(q) }, 200);
  });

  app.openapi(unlinkChat, async (c) => {
    const { repo } = await requireUser(c, deps);
    await repo.unlinkChat(c.req.valid('param').id);
    return c.body(null, 204);
  });

  app.openapi(listDeliveries, async (c) => {
    const { repo } = await requireUser(c, deps);
    const { tenantId, weekStart } = c.req.valid('query');
    await requirePerm(repo, tenantId, 'report.review');
    const deliveries = await repo.listDeliveries(tenantId, weekStart);
    const count = (...st: string[]) => deliveries.filter((d) => st.includes(d.status)).length;
    const sent = count('sent', 'delivered', 'opened');
    return c.json({
      summary: {
        total: deliveries.length, pending: count('pending'), sent, opened: count('opened'), failed: count('failed'),
        sentRate: rate(sent, deliveries.length), openedRate: rate(count('opened'), sent),
      },
      deliveries,
    }, 200);
  });

  app.openapi(retryDelivery, async (c) => {
    const { repo } = await requireUser(c, deps);
    const requeued = await repo.retryDelivery(c.req.valid('param').id);
    if (requeued === 0) throw new ApiError(409, 'not_retryable', 'Nothing to retry: delivery is not failed or the chat was unlinked');
    return c.json({ requeued }, 200);
  });
};
