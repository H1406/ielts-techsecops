// API error type → JSON `{ error: { code, message } }` with the right status (CLAUDE.md §9).
export class ApiError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 405 | 409 | 422 | 429 | 500 | 502 | 503, readonly code: string, message: string) {
    super(message);
  }
}

export const forbidden = () => new ApiError(403, 'forbidden', 'You do not have permission for this action');
export const unauthenticated = () => new ApiError(401, 'unauthenticated', 'Sign in first');
