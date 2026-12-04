import { describe, expect, it } from 'vitest';
import { b64urlDecode, b64urlEncode, createWebPush, deriveKeys, encryptPayload, vapidJwt } from './push.ts';
import { createResendEmail } from './email.ts';

const buf = (u: Uint8Array) => u as unknown as BufferSource;

async function receiver() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { kp, pub, auth, sub: { endpoint: 'https://push.example.test/send/abc', keys: { p256dh: b64urlEncode(pub), auth: b64urlEncode(auth) } } };
}

async function decrypt(body: Uint8Array, r: Awaited<ReturnType<typeof receiver>>): Promise<string> {
  const salt = body.slice(0, 16);
  expect(new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0)).toBe(4096);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const as = await crypto.subtle.importKey('raw', buf(asPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: as } as EcdhKeyDeriveParams, r.kp.privateKey, 256));
  const { cek, nonce } = await deriveKeys(r.auth, ecdh, r.pub, asPublic, salt);
  const key = await crypto.subtle.importKey('raw', buf(cek), 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(nonce) }, key, buf(body.slice(21 + idlen))));
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  return new TextDecoder().decode(plain.slice(0, -1));
}

async function vapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  return { publicKey: b64urlEncode(pub), privateKey: jwk.d!, verifyKey: kp.publicKey };
}

describe('web push (RFC 8291 / 8292)', () => {
  it('base64url round-trips', () => {
    const bytes = Uint8Array.from({ length: 70 }, (_, i) => (i * 53) % 256);
    expect(b64urlDecode(b64urlEncode(bytes))).toEqual(bytes);
    expect(b64urlEncode(bytes)).not.toMatch(/[+/=]/);
  });

  it('encrypts a payload the subscriber can decrypt', async () => {
    const r = await receiver();
    const body = await encryptPayload(r.sub, new TextEncoder().encode('{"title":"Xin chào"}'));
    expect(await decrypt(body, r)).toBe('{"title":"Xin chào"}');
  });

  it('signs a verifiable VAPID JWT for the push service origin', async () => {
    const k = await vapidKeys();
    const jwt = await vapidJwt('https://push.example.test', 'mailto:ops@example.test', k.publicKey, k.privateKey, new Date('2026-12-10T00:00:00Z'));
    const [h, c, s] = jwt.split('.');
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(c)));
    expect(claims).toEqual({ aud: 'https://push.example.test', exp: Date.parse('2026-12-10T12:00:00Z') / 1000, sub: 'mailto:ops@example.test' });
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k.verifyKey, buf(b64urlDecode(s)), buf(new TextEncoder().encode(`${h}.${c}`)));
    expect(ok).toBe(true);
  });

  it('posts to the endpoint with VAPID + aes128gcm headers; 410 means gone', async () => {
    const k = await vapidKeys();
    const r = await receiver();
    const calls: { url: string; init: RequestInit }[] = [];
    let status = 201;
    const push = createWebPush({ ...k, subject: 'mailto:ops@example.test', fetch: async (url, init) => { calls.push({ url, init: init! }); return new Response(null, { status }); } });
    const payload = { title: 'T', body: 'B', url: 'https://app/x', tag: 'g' };
    expect(await push.send(r.sub, payload)).toEqual({ ok: true });
    const h = calls[0].init.headers as Record<string, string>;
    expect(calls[0].url).toBe(r.sub.endpoint);
    expect(h['Content-Encoding']).toBe('aes128gcm');
    expect(h.Authorization).toMatch(new RegExp(`^vapid t=[^.]+\\.[^.]+\\.[^.]+, k=${k.publicKey}$`));
    expect(JSON.parse(await decrypt(calls[0].init.body as unknown as Uint8Array, r))).toEqual(payload);
    status = 410;
    expect(await push.send(r.sub, payload)).toEqual({ ok: false, gone: true, error: 'push 410' });
    status = 500;
    expect(await push.send(r.sub, payload)).toEqual({ ok: false, gone: false, error: 'push 500' });
    expect(await push.send({ ...r.sub, endpoint: 'http://insecure.test/x' }, payload)).toMatchObject({ ok: false, gone: true });
    expect(await push.send({ ...r.sub, endpoint: 'not a url' }, payload)).toMatchObject({ ok: false, gone: true });
    const broken = createWebPush({ ...k, subject: 's', fetch: async () => { throw new TypeError('offline'); } });
    expect(await broken.send(r.sub, payload)).toEqual({ ok: false, gone: false, error: 'TypeError' });
  });
});

describe('Resend email', () => {
  it('posts the message and throws on failure', async () => {
    const calls: { url: string; body: unknown; auth: string }[] = [];
    let ok = true;
    const email = createResendEmail({
      apiKey: 'k', from: 'IELTS <no-reply@example.test>',
      fetch: async (url, init) => {
        calls.push({ url, body: JSON.parse(String(init!.body)), auth: (init!.headers as Record<string, string>).Authorization });
        return new Response('{}', { status: ok ? 200 : 422 });
      },
    });
    await email.send({ to: 'a@example.test', subject: 'S', text: 'T', html: '<p>T</p>' });
    expect(calls[0]).toEqual({ url: 'https://api.resend.com/emails', auth: 'Bearer k', body: { from: 'IELTS <no-reply@example.test>', to: ['a@example.test'], subject: 'S', text: 'T', html: '<p>T</p>' } });
    ok = false;
    await expect(email.send({ to: 'a@example.test', subject: 'S', text: 'T', html: '' })).rejects.toThrow('email 422');
  });
});
