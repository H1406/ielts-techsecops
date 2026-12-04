// FR-A03 / FR-H / FR-I03 — guardian opens the weekly report with a tokenized link, no account.
// POST { token } → latest SENT weekly report of exactly one student.
// Returns only guardian-safe fields: no submission content, self-reported reasons or private notes.
import { fail, json, serve, sha256Bytea } from '../_shared/http.ts';
import { adminClient } from '../_shared/supabase.ts';

serve('guardian-report', async (req, log) => {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST');
  const { token } = await req.json().catch(() => ({ token: null }));
  if (typeof token !== 'string' || token.length < 22 || token.length > 128) return fail(404, 'not_found', 'Invalid link');

  const db = adminClient();
  const { data: tok } = await db.from('guardian_access_tokens')
    .select('id, tenant_id, expires_at, revoked_at, guardian_link:guardian_links(id, student_id, consent_at, revoked_at)')
    .eq('token_hash', await sha256Bytea(token))
    .maybeSingle();

  // deno-lint-ignore no-explicit-any
  const link = (tok as any)?.guardian_link as { id: string; student_id: string; consent_at: string | null; revoked_at: string | null } | undefined;
  const valid = tok && !tok.revoked_at && new Date(tok.expires_at) > new Date() && link && link.consent_at && !link.revoked_at;
  if (!valid) {
    log('warn', 'guardian token rejected');
    return fail(404, 'not_found', 'Invalid or expired link'); // same response for every failure: no enumeration
  }

  const { data: report } = await db.from('weekly_reports')
    .select('id, week_start, data, body_text, teacher_note, sent_at')
    .eq('student_id', link.student_id).eq('status', 'sent')
    .order('week_start', { ascending: false }).limit(1).maybeSingle();

  await db.from('guardian_access_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', tok.id);
  if (report) {
    await db.from('report_deliveries').update({ opened_at: new Date().toISOString(), status: 'opened' })
      .eq('report_id', report.id).eq('guardian_link_id', link.id).is('opened_at', null);
  }
  log('info', 'guardian report served', { tenant_id: tok.tenant_id, has_report: !!report });
  if (!report) return fail(404, 'no_report', 'No report yet');

  return json({ ...report.data, teacherNote: report.teacher_note, bodyText: report.body_text, weekStart: report.week_start });
});
