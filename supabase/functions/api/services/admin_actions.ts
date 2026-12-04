// Teacher actions that need the service role after an explicit permission check in the route:
// send one weekly report now (FR-H04) and delete a student with their files (FR-K02).
import { resolveSettings } from '../../_shared/domain/config.ts';
import type { Deps } from '../deps.ts';
import { ApiError } from '../lib/errors.ts';
import { sendWeeklyReports } from './weekly.ts';

/** Approves (if needed) and sends one report now; deliveries go out on this tick's dispatcher run. */
export async function sendReportNow(deps: Deps, reportId: string, actorId: string) {
  const report = await deps.admin.getReport(reportId);
  if (!report) throw new ApiError(404, 'not_found', 'Report not found');
  if (report.status === 'sent') throw new ApiError(409, 'already_sent', 'This report was already sent (BR-12)');
  if (report.status !== 'approved') await deps.admin.approveReport(reportId, actorId);
  const tenant = (await deps.admin.listTenants()).find((t) => t.id === report.tenantId);
  const s = resolveSettings((tenant?.settings ?? {}) as never);
  const summary = await sendWeeklyReports(deps, report.tenantId, s, report.weekStart, { onlyReportId: reportId });
  return { reportId, tenantId: report.tenantId, ...summary };
}

/** Removes Storage files first, then the database rows (FR-K02, SEC-06). Backups expire within 30 days. */
export async function deleteStudent(deps: Deps, studentId: string, actorId: string) {
  const student = await deps.admin.getStudent(studentId);
  if (!student) throw new ApiError(404, 'not_found', 'Student not found');
  const files = await deps.admin.listStudentFiles(student.tenantId, studentId);
  const removed = files.length ? await deps.admin.removeFiles(files) : 0;
  if (removed < files.length) throw new ApiError(502, 'storage_error', 'Some files could not be removed; nothing else was deleted. Try again.');
  const logId = await deps.admin.deleteStudentData(studentId, actorId, removed);
  const loginRemoved = student.userId ? await deps.admin.deleteUserIfOrphan(student.userId) : false;
  return { deletionId: logId, filesDeleted: removed, loginRemoved };
}
