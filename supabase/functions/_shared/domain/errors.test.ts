import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERROR_CATALOG, fromPgError, isCatalogCode } from './errors.ts';

// Parse public.error_catalog seed rows so TS and SQL can never drift (DB audit item 4).
const migrationsDir = join(__dirname, '../../../migrations');
const sql = readdirSync(migrationsDir).filter((f) => f.endsWith('_error_catalog.sql'))
  .map((f) => readFileSync(join(migrationsDir, f), 'utf8')).join('\n');
const block = sql.slice(sql.indexOf('insert into public.error_catalog'), sql.indexOf('create or replace function app.raise_error'));
const rows = [...block.matchAll(/\('([a-z_.]+)',\s+'([0-9A-Z]{5})',\s+(\d{3}),\s+'((?:[^']|'')*)'\)/g)]
  .map((m) => ({ code: m[1], sqlstate: m[2], http: Number(m[3]), description: m[4].replace(/''/g, "'") }));

describe('error catalog mirrors SQL', () => {
  it('has the same codes', () => {
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.map((r) => r.code).sort()).toEqual(Object.keys(ERROR_CATALOG).sort());
  });
  for (const r of rows) {
    it(`${r.code} matches`, () => {
      expect(isCatalogCode(r.code)).toBe(true);
      if (!isCatalogCode(r.code)) return;
      expect(ERROR_CATALOG[r.code]).toEqual({ sqlstate: r.sqlstate, http: r.http, description: r.description });
    });
  }
});

describe('fromPgError', () => {
  it('maps a catalogued business error with its JSON detail', () => {
    const m = fromPgError({ code: '23514', message: 'task.due_after_cutoff', details: '{"due_at":"x"}', hint: 'h' });
    expect(m).toMatchObject({ code: 'task.due_after_cutoff', status: 422, catalogued: true, detail: { due_at: 'x' }, pgCode: '23514' });
  });
  it('keeps non-JSON detail as text', () => {
    expect(fromPgError({ code: 'P0001', message: 'homework.attempts_exhausted', details: 'plain' }).detail).toBe('plain');
  });
  it('maps generic SQLSTATEs and extracts the constraint name', () => {
    expect(fromPgError({ code: '23514', message: 'new row for relation "tasks" violates check constraint "tasks_day_mon_to_sat"' }))
      .toMatchObject({ code: 'db.check_violation', status: 422, catalogued: false, constraint: 'tasks_day_mon_to_sat' });
    expect(fromPgError({ code: '42501', message: 'permission denied for table job_runs' })).toMatchObject({ code: 'permission.denied', status: 403 });
    expect(fromPgError({ code: '23505', message: 'dup' }).status).toBe(409);
    expect(fromPgError({ code: '23503', message: 'fk' }).code).toBe('db.foreign_key_violation');
    expect(fromPgError({ code: '23502', message: 'nn' }).code).toBe('db.not_null_violation');
    expect(fromPgError({ code: '22P02', message: 'bad uuid' }).code).toBe('db.invalid_value');
    expect(fromPgError({ code: 'PGRST116', message: 'no rows' })).toMatchObject({ code: 'db.not_found', status: 404 });
    expect(fromPgError({ code: 'PGRST200', message: 'no relationship' })).toMatchObject({ code: 'db.schema_error', status: 500 });
    expect(fromPgError({ code: 'XX000', message: 'boom' })).toMatchObject({ code: 'internal', status: 500 });
    expect(fromPgError({})).toMatchObject({ code: 'internal', status: 500 });
  });
});
