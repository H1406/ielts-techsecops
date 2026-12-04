// Invitation tokens are carried in the URL fragment (/invite#<token>) and parked in sessionStorage while the
// user signs in, so the OAuth/OTP round trip doesn't lose them. Never logged, never sent in a query string.
const KEY = 'teachsecops.pendingInvite';

export function pendingInvite(): string | null {
  try { return sessionStorage.getItem(KEY); } catch { return null; }
}
export function setPendingInvite(token: string | null) {
  try { if (token) sessionStorage.setItem(KEY, token); else sessionStorage.removeItem(KEY); } catch { /* private mode */ }
}
