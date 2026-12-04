// Authorisation helpers for routes.
import type { Context } from 'hono';
import type { Deps, UserRepo } from '../deps.ts';
import { safeEqual } from './crypto.ts';
import { ApiError, forbidden, unauthenticated } from './errors.ts';

/** Caller-scoped repo for a signed-in user; 401 without a valid JWT. */
export async function requireUser(c: Context, deps: Deps): Promise<{ repo: UserRepo; userId: string }> {
  const repo = deps.asUser(c.req.header('authorization') ?? null);
  const userId = await repo.userId();
  if (!userId) throw unauthenticated();
  return { repo, userId };
}

export async function requirePerm(repo: UserRepo, tenantId: string, perm: string): Promise<void> {
  if (!(await repo.hasPerm(tenantId, perm))) throw forbidden();
}

/** Shared-secret header check (constant time). A missing server secret disables the route (503). */
export function requireSecret(c: Context, header: string, expected: string | null): void {
  if (!expected) throw new ApiError(503, 'not_configured', `${header} is not configured on the server`);
  if (!safeEqual(c.req.header(header), expected)) throw new ApiError(401, 'unauthorized', `Bad ${header}`);
}
