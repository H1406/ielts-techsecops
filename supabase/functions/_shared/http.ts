// HTTP helpers for Edge Functions: CORS, JSON errors, structured logs with tenant_id + request_id (NFR-O01).

export const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('APP_BASE_URL') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

export function fail(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

export type Logger = (level: 'info' | 'warn' | 'error', msg: string, fields?: Record<string, unknown>) => void;

/** Structured JSON log line. Never pass tokens, phone numbers, emails or submission content. */
export function logger(fn: string, requestId: string): Logger {
  return (level, msg, fields = {}) =>
    console.log(JSON.stringify({ ts: new Date().toISOString(), level, fn, request_id: requestId, msg, ...fields }));
}

export function serve(fnName: string, handler: (req: Request, log: Logger) => Promise<Response>) {
  Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
    const log = logger(fnName, requestId);
    try {
      return await handler(req, log);
    } catch (e) {
      log('error', 'unhandled', { error: e instanceof Error ? e.message : String(e) });
      return fail(500, 'internal', 'Internal error');
    }
  });
}

/** SHA-256 of a token as a Postgres bytea hex literal (\x…), matching guardian_access_tokens.token_hash. */
export async function sha256Bytea(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return '\\x' + Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** ≥128-bit random token, URL-safe (FR-A03). */
export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
