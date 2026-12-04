// Email sender (FR-G01) through the Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email).
// Secrets: RESEND_API_KEY, EMAIL_FROM (a sender on a domain verified in Resend). Never log addresses or bodies.
import type { EmailSender } from '../deps.ts';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function createResendEmail(opts: { apiKey: string; from: string; fetch?: FetchLike; baseUrl?: string }): EmailSender {
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => fetch(i, init));
  const base = (opts.baseUrl ?? 'https://api.resend.com').replace(/\/+$/, '');
  return {
    async send(m) {
      const res = await doFetch(`${base}/emails`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: opts.from, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
      });
      if (!res.ok) throw new Error(`email ${res.status}`);
    },
  };
}
