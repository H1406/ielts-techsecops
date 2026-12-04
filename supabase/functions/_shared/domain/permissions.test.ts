import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { can, homeFor, PERMISSIONS, ROLE_PERMISSIONS, roleCan, ROLES } from './permissions.ts';

// Parse the role → permission matrix from the migration so TS and SQL can never drift (FR-A02).
const migrationsDir = join(__dirname, '../../../migrations');
const sql = readdirSync(migrationsDir).filter((f) => f.endsWith('_core_tenancy.sql'))
  .map((f) => readFileSync(join(migrationsDir, f), 'utf8')).join('\n');

const permBlock = sql.slice(sql.indexOf('insert into public.permissions'), sql.indexOf('insert into public.roles'));
const sqlPerms = [...permBlock.matchAll(/^\s*\('([a-z.]+)',\s+'[^']+'\)/gm)].map((m) => m[1]);
const matrixBlock = sql.slice(sql.indexOf('join (values'), sql.indexOf(') as p(role_key, perm)'));
const sqlPairs = new Set([...matrixBlock.matchAll(/\('([a-z_]+)', '([a-z.]+)'\)/g)].map((m) => `${m[1]}|${m[2]}`));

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
  it('encodes SRS restrictions', () => {
    expect(roleCan('assistant', 'guardian.contact.read')).toBe(false);
    expect(roleCan('assistant', 'class.delete')).toBe(false);
    expect(roleCan('student', 'student.read')).toBe(false);
    expect(roleCan('guardian', 'self.work')).toBe(false);
    expect(ROLE_PERMISSIONS.owner).not.toContain('self.work');
  });
  it('helpers', () => {
    expect(can(['class.read'], 'class.read')).toBe(true);
    expect(can(null, 'class.read')).toBe(false);
    expect(homeFor(ROLE_PERMISSIONS.owner)).toBe('teacher');
    expect(homeFor(ROLE_PERMISSIONS.student)).toBe('student');
    expect(homeFor(ROLE_PERMISSIONS.guardian)).toBe('none');
  });
});
