// One error contract from Postgres to the client (DB audit item 4).
// ERROR_CATALOG MUST match public.error_catalog in supabase/migrations/*_error_catalog.sql
// (errors.test.ts parses the migration and fails on any difference).
//
// Business errors raised in SQL via app.raise_error(code, detail) arrive as
//   { code: <SQLSTATE>, message: <catalog code>, details: <JSON text>, hint: <description> }
// (PostgREST / supabase-js shape). fromPgError() turns any database error into a stable code + HTTP status.

export interface CatalogEntry { sqlstate: string; http: number; description: string }

export const ERROR_CATALOG = {
  'auth.not_authenticated': { sqlstate: '28000', http: 401, description: 'Sign in first' },
  'permission.denied': { sqlstate: '42501', http: 403, description: 'You do not have permission for this action' },
  'tenant.already_owner': { sqlstate: '23505', http: 409, description: 'This user already owns a tenant' },
  'tenant.inactive': { sqlstate: '42501', http: 403, description: 'The tenant is suspended or closed' },
  'tenant.status_managed': { sqlstate: '42501', http: 403, description: 'Tenant status is managed by the system and operators only' },
  'settings.invalid': { sqlstate: '23514', http: 422, description: 'Tenant settings break a hard limit or have a wrong format' },
  'membership.role_foreign_tenant': { sqlstate: '23514', http: 422, description: 'A membership can only use a system role or a role of its own tenant' },
  'invitation.class_foreign_tenant': { sqlstate: '23514', http: 422, description: 'An invitation can only scope classes of its own tenant' },
  'task.not_available': { sqlstate: '42501', http: 403, description: 'The task is not released or not assigned to you' },
  'task.date_outside_week': { sqlstate: '23514', http: 422, description: 'A task must fall Monday to Saturday of its challenge week (BR-01)' },
  'task.due_after_cutoff': { sqlstate: '23514', http: 422, description: 'A due time cannot be after the weekly cutoff (BR-05)' },
  'task.due_before_day': { sqlstate: '23514', http: 422, description: 'A due time cannot be before the task day' },
  'submission.graded_closed': { sqlstate: '42501', http: 409, description: 'Already graded: resubmission is closed (FR-D05)' },
  'submission.excused': { sqlstate: '42501', http: 409, description: 'The task was excused' },
  'submission.evidence_rule': { sqlstate: '22023', http: 422, description: 'The evidence does not meet the task rule (BR-04)' },
  'submission.self_mark_not_allowed': { sqlstate: '42501', http: 422, description: 'Self-marking is only allowed on self-study and vocabulary tasks (BR-04)' },
  'submission.invalid_transition': { sqlstate: '23514', http: 409, description: 'This status change is not allowed (BR-02)' },
  'submission.client_update_forbidden': { sqlstate: '42501', http: 403, description: 'Staff may only excuse or un-excuse a submission directly' },
  'grade.not_gradable': { sqlstate: '23514', http: 422, description: 'Only submitted Writing/Speaking work can be graded (FR-F02)' },
  'grade.criteria_invalid': { sqlstate: '23514', http: 422, description: 'Grades need all 4 IELTS criteria as bands and the matching overall, or neither (FR-F02)' },
  'guardian.limit_reached': { sqlstate: '23514', http: 422, description: 'A student can have at most 2 active guardians' },
  'report.immutable': { sqlstate: '42501', http: 409, description: 'A sent weekly report cannot change (BR-12)' },
  'report.consent_required': { sqlstate: '23514', http: 422, description: 'No consent on record for this guardian, or an adult student did not opt in (BR-09, SEC-03)' },
  'log.append_only': { sqlstate: '42501', http: 403, description: 'Audit and deletion logs are append-only (FR-K03)' },
  'file.path_outside_folder': { sqlstate: '42501', http: 403, description: 'A file path must sit inside the submission\'s own folder' },
  'homework.class_ids_required': { sqlstate: '22023', http: 422, description: 'Pick at least one class' },
  'homework.media_outside_tenant': { sqlstate: '42501', http: 403, description: 'A prompt image must be inside the tenant folder' },
  'homework.not_available': { sqlstate: '42501', http: 403, description: 'The homework is not released or not assigned to you' },
  'homework.no_questions': { sqlstate: '22023', http: 409, description: 'This homework has no questions yet' },
  'homework.attempts_exhausted': { sqlstate: 'P0001', http: 409, description: 'No attempts left' },
  'homework.closed': { sqlstate: '42501', http: 409, description: 'This homework is graded or excused' },
} as const satisfies Record<string, CatalogEntry>;

export type CatalogCode = keyof typeof ERROR_CATALOG;

/** Codes for database errors that are not catalogued business rules (constraint names go in `constraint`). */
export type GenericDbCode =
  | 'permission.denied' | 'db.unique_violation' | 'db.foreign_key_violation' | 'db.check_violation'
  | 'db.not_null_violation' | 'db.invalid_value' | 'db.not_found' | 'db.schema_error' | 'internal';

export interface PgLikeError { code?: string | null; message?: string | null; details?: string | null; hint?: string | null }

export interface MappedError {
  code: CatalogCode | GenericDbCode;
  status: number;
  /** True when the code came from public.error_catalog (a named business rule). */
  catalogued: boolean;
  message: string;
  /** Parsed DETAIL JSON from app.raise_error, when present. */
  detail?: unknown;
  pgCode?: string;
  constraint?: string;
}

export function isCatalogCode(s: unknown): s is CatalogCode {
  return typeof s === 'string' && Object.prototype.hasOwnProperty.call(ERROR_CATALOG, s);
}

function parseDetail(details: string | null | undefined): unknown {
  if (!details) return undefined;
  try { return JSON.parse(details); } catch { return details; }
}

/** `violates check constraint "tasks_day_mon_to_sat"` → tasks_day_mon_to_sat */
function constraintOf(message: string | null | undefined): string | undefined {
  return message?.match(/constraint "([^"]+)"/)?.[1];
}

export function fromPgError(e: PgLikeError): MappedError {
  const pgCode = e.code ?? undefined;
  const message = e.message ?? '';
  if (isCatalogCode(message)) {
    const c = ERROR_CATALOG[message];
    return { code: message, status: c.http, catalogued: true, message: c.description, detail: parseDetail(e.details), pgCode };
  }
  const constraint = constraintOf(message);
  const generic = (code: GenericDbCode, status: number): MappedError =>
    ({ code, status, catalogued: false, message, pgCode, ...(constraint ? { constraint } : {}) });
  switch (pgCode) {
    case '42501': return generic('permission.denied', 403);
    case '23505': return generic('db.unique_violation', 409);
    case '23503': return generic('db.foreign_key_violation', 409);
    case '23514': return generic('db.check_violation', 422);
    case '23502': return generic('db.not_null_violation', 422);
    case '22P02': case '22007': case '22008': case '22023': case '22003': return generic('db.invalid_value', 422);
    case 'PGRST116': return generic('db.not_found', 404);
  }
  if (pgCode?.startsWith('PGRST')) return generic('db.schema_error', 500);
  return generic('internal', 500);
}
