// FR-A01 / FR-B03 — a signed-in user accepts an invitation link (student, assistant or guardian).
// POST { token } with the user's JWT. Invitations expire after 7 days and can be used once.
import { fail, json, serve, sha256Bytea } from '../_shared/http.ts';
import { adminClient, userClient } from '../_shared/supabase.ts';

serve('accept-invite', async (req, log) => {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST');
  const { data: { user } } = await userClient(req).auth.getUser();
  if (!user) return fail(401, 'unauthenticated', 'Sign in first');

  const { token, consent, consentTextVersion } = await req.json().catch(() => ({ token: null }));
  if (typeof token !== 'string' || token.length < 22) return fail(404, 'not_found', 'Invalid invitation');

  const db = adminClient();
  const { data: inv } = await db.from('invitations').select('*').eq('token_hash', await sha256Bytea(token)).maybeSingle();
  if (!inv || inv.accepted_at || new Date(inv.expires_at) <= new Date()) return fail(404, 'not_found', 'Invalid or expired invitation');

  // FR-B03 / Law 91/2025/QH15: guardians must explicitly consent before any report is sent to them.
  if (inv.kind === 'guardian' && consent !== true) return fail(422, 'consent_required', 'Consent is required');

  const { data: role } = await db.from('roles').select('id').is('tenant_id', null).eq('key', inv.kind).single();
  if (!role) return fail(500, 'internal', 'Role missing');

  // Claim the invitation first so it can only be used once even under concurrent requests.
  const { data: claimed } = await db.from('invitations')
    .update({ accepted_at: new Date().toISOString(), accepted_by: user.id })
    .eq('id', inv.id).is('accepted_at', null).select('id');
  if (!claimed?.length) return fail(409, 'already_used', 'Invitation already used');

  if (inv.kind === 'student') {
    const { error } = await db.from('students').update({ user_id: user.id }).eq('id', inv.student_id).is('user_id', null);
    if (error) return fail(409, 'conflict', 'Student already linked');
  }
  if (inv.kind === 'guardian') {
    const { data: gl } = await db.from('guardian_links').select('guardian_id').eq('id', inv.guardian_link_id).single();
    if (gl) await db.from('guardians').update({ user_id: user.id }).eq('id', gl.guardian_id);
    await db.from('guardian_links').update({
      consent_at: new Date().toISOString(),
      consent_record: { by_user: user.id, via: 'invite_link', text_version: String(consentTextVersion ?? 'v1'), at: new Date().toISOString() },
    }).eq('id', inv.guardian_link_id);
  }

  const { data: membership, error: mErr } = await db.from('memberships')
    .upsert({ tenant_id: inv.tenant_id, user_id: user.id, role_id: role.id, class_scoped: inv.kind === 'assistant' },
            { onConflict: 'tenant_id,user_id,role_id' })
    .select('id').single();
  if (mErr || !membership) return fail(500, 'internal', 'Could not create membership');

  if (inv.kind === 'assistant' && inv.class_ids?.length) {
    await db.from('membership_class_scopes').upsert(
      inv.class_ids.map((class_id: string) => ({ membership_id: membership.id, class_id })),
    );
  }

  log('info', 'invitation accepted', { tenant_id: inv.tenant_id, kind: inv.kind });
  return json({ ok: true, kind: inv.kind, tenantId: inv.tenant_id });
});
