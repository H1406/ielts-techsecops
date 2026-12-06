import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { can, CLASS_SCOPED_ROLES, homeFor, PERMISSIONS, ROLE_PERMISSIONS, roleCan, ROLES } from './permissions.ts';

// Parse the role → permission matrix from the migration so TS and SQL can never drift (FR-A02).
const migrationsDir = join(__dirname, '../../../migrations');
const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(join(migrationsDir, f), 'utf8'));
const sql = files.filter((s) => s.includes('insert into public.permissions')).join('\n');

const permBlock = sql.slice(sql.indexOf('insert into public.permissions'), sql.indexOf('insert into public.roles'));
const sqlPerms = [...permBlock.matchAll(/^\s*\('([a-z.]+)',\s+'[^']+'\)/gm)].map((m) => m[1]);
// Every role seed block in every migration (core_tenancy, class_scoped_roles, …).
const sqlPairs = new Set(files.flatMap((s) => [...s.matchAll(/join \(values([\s\S]*?)\) as p\(role_key, perm\)/g)])
  .flatMap((b) => [...b[1].matchAll(/\('([a-z_]+)', '([a-z.]+)'\)/g)].map((m) => `${m[1]}|${m[2]}`)));
const scopedInSql = new Set(files.flatMap((s) => [
  ...[...s.matchAll(/update public\.roles set class_scoped = true where tenant_id is null and key = '([a-z_]+)'/g)].map((m) => m[1]),
  ...[...s.matchAll(/insert into public\.roles \(key, name, class_scoped\) values \('([a-z_]+)', '[^']+', true\)/g)].map((m) => m[1]),
]));

describe('FR-A02 permission matrix', () => {
  it('catalogue matches SQL', () => {
    expect([...sqlPerms].sort()).toEqual([...PERMISSIONS].sort());
  });
  // 100% of cells: every role × every permission.
  for (const role of ROLES) {
    for (const perm of PERMISSIONS) {
      it(`${role} × ${perm}`, () => {
        expect(roleCan(role, perm)).toBe(sqlPairs.has(`${role}|${perm}`));
      });
    }
  }
  it('class-scoped roles match SQL (roles.class_scoped)', () => {
    expect([...scopedInSql].sort()).toEqual([...CLASS_SCOPED_ROLES].sort());
  });
  it('encodes SRS restrictions', () => {
    expect(roleCan('assistant', 'guardian.contact.read')).toBe(false);
    expect(roleCan('assistant', 'class.delete')).toBe(false);
    expect(roleCan('student', 'student.read')).toBe(false);
    expect(roleCan('guardian', 'self.work')).toBe(false);
    expect(ROLE_PERMISSIONS.owner).not.toContain('self.work');
    for (const p of ['tenant.manage', 'class.delete', 'data.delete', 'data.export', 'audit.read'] as const) {
      expect(roleCan('teacher', p)).toBe(false);
    }
  });
  it('helpers', () => {
    expect(can(['class.read'], 'class.read')).toBe(true);
    expect(can(null, 'class.read')).toBe(false);
    expect(homeFor(ROLE_PERMISSIONS.owner)).toBe('teacher');
    expect(homeFor(ROLE_PERMISSIONS.student)).toBe('student');
    expect(homeFor(ROLE_PERMISSIONS.guardian)).toBe('none');
  });
});
