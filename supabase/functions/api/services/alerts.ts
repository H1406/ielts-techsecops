// BR-11 detection (00:05 daily), FR-G04 07:00 digest, BR-10 review_first reminder (Sunday 18:00).
// The rules live in domain/alerts.ts; SQL only stores alerts with the one-per-kind-per-week cap.
import { detectAlerts } from '../../_shared/domain/alerts.ts';
import type { TenantSettings } from '../../_shared/domain/config.ts';
import type { Deps } from '../deps.ts';

export interface DetectSummary { evaluated: number; created: number; existing: number }

export async function detectTeacherAlerts(deps: Deps, tenantId: string, s: TenantSettings, weekStart: string, localDate: string): Promise<DetectSummary> {
  const rows = await deps.admin.alertCandidates(tenantId, weekStart, localDate);
  const found = detectAlerts(rows.map((r) => ({ ...r, dueAt: new Date(r.dueAt) })), weekStart, deps.now(), s);
  let created = 0;
  for (const a of found) {
    if (await deps.admin.recordAlert({ tenantId, weekStart, ...a })) created++;
  }
  return { evaluated: rows.length, created, existing: found.length - created };
}

export async function teacherDigest(deps: Deps, tenantId: string, localDate: string) {
  return { digests: await deps.admin.teacherDigest(tenantId, localDate) };
}

export async function reviewReminder(deps: Deps, tenantId: string, weekStart: string, localDate: string) {
  return { reminded: await deps.admin.reviewReminder(tenantId, weekStart, localDate) };
}
