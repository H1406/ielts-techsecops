// FR-A02 permission catalogue and role → permission matrix.
// MUST match supabase/migrations/*_core_tenancy.sql (permissions.test.ts enforces this).

export const PERMISSIONS = [
  'tenant.manage', 'class.read', 'class.write', 'class.delete', 'student.read', 'student.write',
  'guardian.contact.read', 'guardian.write', 'challenge.write', 'submission.grade', 'assessment.write',
  'report.review', 'report.send', 'note.private', 'alert.read', 'data.export', 'data.delete', 'audit.read',
  'centre.aggregate.read', 'self.work', 'self.report.read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ['owner', 'assistant', 'student', 'guardian', 'centre_manager'] as const;
export type RoleKey = (typeof ROLES)[number];

export const ROLE_PERMISSIONS: Record<RoleKey, readonly Permission[]> = {
  owner: [
    'tenant.manage', 'class.read', 'class.write', 'class.delete', 'student.read', 'student.write',
    'guardian.contact.read', 'guardian.write', 'challenge.write', 'submission.grade', 'assessment.write',
    'report.review', 'report.send', 'note.private', 'alert.read', 'data.export', 'data.delete', 'audit.read',
  ],
  assistant: ['class.read', 'student.read', 'challenge.write', 'submission.grade', 'assessment.write', 'alert.read'],
  student: ['self.work', 'self.report.read'],
  guardian: ['self.report.read'],
  centre_manager: ['class.read', 'student.read', 'alert.read', 'centre.aggregate.read', 'audit.read'],
};

/** Permission check against a flattened permission list (as returned by public.my_contexts()). */
export function can(perms: readonly string[] | undefined | null, p: Permission): boolean {
  return !!perms && perms.includes(p);
}

export function roleCan(role: RoleKey, p: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(p);
}

/** Which home screen a context lands on (staff vs student). */
export function homeFor(perms: readonly string[]): 'teacher' | 'student' | 'none' {
  if (can(perms, 'class.read')) return 'teacher';
  if (can(perms, 'self.work')) return 'student';
  return 'none';
}
