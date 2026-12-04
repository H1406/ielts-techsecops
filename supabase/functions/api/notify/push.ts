// Web push sender (FR-G01, NFR-C02) using only Web Crypto + fetch, so it runs unchanged on Deno (Edge
// Functions) and Node (tests). Implements RFC 8291 (aes128gcm message encryption) and RFC 8292 (VAPID).
// Keys: VAPID_PUBLIC_KEY (65-byte uncompressed P-256 point) and VAPID_PRIVATE_KEY (32-byte scalar), both
// base64url, the format printed by `npx web-push generate-vapid-keys`.
import type { PushResult, PushSender, PushSubscriptionRow } from '../deps.ts';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
const enc = new TextEncoder();
const buf = (u: Uint8Array) => u as unknown as BufferSource;

export function b64urlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64urlDecode(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', buf(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, buf(data)));
}

/** RFC 8291 key schedule, shared by encryption and the test's decryption. */
export async function deriveKeys(authSecret: Uint8Array, ecdhSecret: Uint8Array, uaPublic: Uint8Array, asPublic: Uint8Array, salt: Uint8Array) {
  const prkKey = await hmac(authSecret, ecdhSecret);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  return { cek, nonce };
}

/** Encrypts one payload for one subscription (single record, no padding). */
export async function encryptPayload(sub: PushSubscriptionRow, plaintext: Uint8Array, salt = crypto.getRandomValues(new Uint8Array(16))): Promise<Uint8Array> {
  const uaPublic = b64urlDecode(sub.keys.p256dh);
  const authSecret = b64urlDecode(sub.keys.auth);
  const ua = await crypto.subtle.importKey('raw', buf(uaPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: ua } as EcdhKeyDeriveParams, as.privateKey, 256));
  const { cek, nonce } = await deriveKeys(authSecret, ecdh, uaPublic, asPublic, salt);
  const key = await crypto.subtle.importKey('raw', buf(cek), 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(nonce) }, key, buf(concat(plaintext, new Uint8Array([2])))));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/** RFC 8292 VAPID JWT (ES256), audience = push service origin. */
export async function vapidJwt(audience: string, subject: string, publicKey: string, privateKey: string, now: Date): Promise<string> {
  const pub = b64urlDecode(publicKey);
  const jwk: JsonWebKey = {
    kty: 'EC', crv: 'P-256', d: privateKey, x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), ext: true,
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(enc.encode(JSON.stringify({ aud: audience, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: subject })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, buf(enc.encode(`${header}.${claims}`))));
  return `${header}.${claims}.${b64urlEncode(sig)}`;
}

export interface WebPushOptions { publicKey: string; privateKey: string; subject: string; fetch?: FetchLike; now?: () => Date; ttlSeconds?: number }

export function createWebPush(opts: WebPushOptions): PushSender {
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => fetch(i, init));
  return {
    async send(sub, payload): Promise<PushResult> {
      let url: URL;
      try { url = new URL(sub.endpoint); } catch { return { ok: false, gone: true, error: 'bad_endpoint' }; }
      if (url.protocol !== 'https:') return { ok: false, gone: true, error: 'bad_endpoint' };
      const jwt = await vapidJwt(url.origin, opts.subject, opts.publicKey, opts.privateKey, opts.now?.() ?? new Date());
      const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
      let res: Response;
      try {
        res = await doFetch(sub.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `vapid t=${jwt}, k=${opts.publicKey}`,
            'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
            TTL: String(opts.ttlSeconds ?? 86_400), Urgency: 'normal',
          },
          body: buf(body) as BodyInit,
        });
      } catch (e) {
        return { ok: false, gone: false, error: e instanceof Error ? e.name : 'network_error' };
      }
      if (res.status >= 200 && res.status < 300) return { ok: true };
      // 404/410: the subscription expired or was removed; the caller deletes it.
      return { ok: false, gone: res.status === 404 || res.status === 410, error: `push ${res.status}` };
    },
  };
}
