// Teacher actions that need the service role: send one report now (FR-H04), delete a student (FR-K02),
// and the web push public key (FR-G01). Each checks the caller's permission in the record's tenant first.
import { createRoute, z } from '@hono/zod-openapi';
import type { RouteModule } from '../lib/app_types.ts';
import { ApiError } from '../lib/errors.ts';
import { requirePerm, requireUser } from '../lib/guards.ts';
import { errorResponse, security, Uuid } from '../lib/schemas.ts';
import { deleteStudent, sendReportNow } from '../services/admin_actions.ts';
import { dispatchOutbox } from '../services/dispatcher.ts';

const sendNow = createRoute({
  method: 'post', path: '/api/reports/{id}/send', tags: ['Reports'], security: security.bearer,
  summary: 'Send one weekly report now (FR-H04)',
  description:
    'Needs report.send. Approves the report if needed, enqueues it for every allowed recipient (BR-09 consent rules), ' +
    'marks it sent (immutable from now on, BR-12) and dispatches at once. Quiet hours still defer the Zalo message.',
  request: { params: z.object({ id: Uuid }) },
  responses: {
    200: { description: 'Sent', content: { 'application/json': { schema: z.object({
      reportId: z.string(), enqueued: z.number(), skipped: z.number(), markedSent: z.number(), dispatched: z.number(),
    }).openapi('SendReportResult') } } },
    401: errorResponse('Not signed in'), 403: errorResponse('Needs report.send'),
    404: errorResponse('No such report'), 409: errorResponse('Already sent'),
  },
});

const removeStudent = createRoute({
  method: 'delete', path: '/api/students/{id}', tags: ['Data governance'], security: security.bearer,
  summary: 'Delete a student and all their data, including files (FR-K02)',
  description:
    'Needs data.delete. Removes Storage files first, then the student, their work, grades, reports, guardians who were ' +
    'linked only to them and their student membership; personal data in the audit trail is redacted. Database backups ' +
    'age out within 30 days (NFR-R04); `backupsExpireAt` is when deletion is complete everywhere.',
  request: { params: z.object({ id: Uuid }) },
  responses: {
    200: { description: 'Deleted', content: { 'application/json': { schema: z.object({
      deletionId: z.string().nullable(), filesDeleted: z.number(), loginRemoved: z.boolean(), backupsExpireAt: z.string(),
    }).openapi('DeleteStudentResult') } } },
    401: errorResponse('Not signed in'), 403: errorResponse('Needs data.delete'),
    404: errorResponse('No such student'), 502: errorResponse('Storage error; nothing deleted'),
  },
});

const pushKey = createRoute({
  method: 'get', path: '/api/push/public-key', tags: ['Notifications'],
  summary: 'VAPID public key for web push subscriptions (FR-G01, NFR-C02)',
  responses: {
    200: { description: 'Key', content: { 'application/json': { schema: z.object({ publicKey: z.string().nullable() }) } } },
  },
});

export const teacherRoutes: RouteModule = (app, deps) => {
  app.openapi(sendNow, async (c) => {
    const { repo, userId } = await requireUser(c, deps);
    const id = c.req.valid('param').id;
    const report = await deps.admin.getReport(id);
    // Same answer for "missing" and "not yours" so ids can't be probed across tenants.
    if (!report || !(await repo.hasPerm(report.tenantId, 'report.review'))) throw new ApiError(404, 'not_found', 'Report not found');
    await requirePerm(repo, report.tenantId, 'report.send');
    const r = await sendReportNow(deps, id, userId);
    const d = await dispatchOutbox(deps);
    deps.log('info', 'report sent now', { tenant_id: r.tenantId, report_id: id, enqueued: r.enqueued });
    return c.json({ reportId: id, enqueued: r.enqueued, skipped: r.skipped, markedSent: r.markedSent, dispatched: d.sent }, 200);
  });

  app.openapi(removeStudent, async (c) => {
    const { repo, userId } = await requireUser(c, deps);
    const id = c.req.valid('param').id;
    const student = await deps.admin.getStudent(id);
    if (!student || !(await repo.hasPerm(student.tenantId, 'student.read'))) throw new ApiError(404, 'not_found', 'Student not found');
    await requirePerm(repo, student.tenantId, 'data.delete');
    const r = await deleteStudent(deps, id, userId);
    const backupsExpireAt = new Date(deps.now().getTime() + 30 * 86_400_000).toISOString();
    deps.log('info', 'student deleted', { tenant_id: student.tenantId, deletion_id: r.deletionId, files: r.filesDeleted });
    return c.json({ ...r, backupsExpireAt }, 200);
  });

  app.openapi(pushKey, (c) => c.json({ publicKey: deps.config.vapidPublicKey }, 200));
};
