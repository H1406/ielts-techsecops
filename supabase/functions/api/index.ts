// Supabase Edge Function entry: one function, many routes (see app.ts). Deploy with verify_jwt = false:
// the Zalo webhook and Swagger UI carry no Supabase JWT; user routes verify the JWT themselves.
import { createClient } from '@supabase/supabase-js';
import { createApp } from './app.ts';
import type { Deps } from './deps.ts';
import { supabaseAdminRepo, supabaseUserRepo } from './repo/supabase.ts';
import { createResendEmail } from './notify/email.ts';
import { createWebPush } from './notify/push.ts';
import { createZaloBotClient } from './zalo/client.ts';
import { createDeepSeekClient } from './agent/deepseek.ts';

const env = (k: string) => Deno.env.get(k)?.trim() || null;
const url = env('SUPABASE_URL')!;
const anonKey = env('SUPABASE_ANON_KEY')!;
const zaloToken = env('ZALO_BOT_TOKEN');
const vapidPublic = env('VAPID_PUBLIC_KEY');
const vapidPrivate = env('VAPID_PRIVATE_KEY');
const resendKey = env('RESEND_API_KEY');
const emailFrom = env('EMAIL_FROM');
const deepseekKey = env('DEEPSEEK_API_KEY');

const deps: Deps = {
  admin: supabaseAdminRepo(createClient(url, env('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })),
  asUser: (authorization) => supabaseUserRepo(url, anonKey, authorization),
  // Each channel is off until its secrets are set; the dispatcher then skips it.
  push: vapidPublic && vapidPrivate
    ? createWebPush({ publicKey: vapidPublic, privateKey: vapidPrivate, subject: env('VAPID_SUBJECT') ?? 'mailto:admin@example.com' })
    : null,
  email: resendKey && emailFrom ? createResendEmail({ apiKey: resendKey, from: emailFrom }) : null,
  // DA agent for the personalization analysis: off until DEEPSEEK_API_KEY is set.
  llm: deepseekKey
    ? createDeepSeekClient({ apiKey: deepseekKey, model: env('DEEPSEEK_MODEL') ?? undefined, baseUrl: env('DEEPSEEK_API_BASE') ?? undefined })
    : null,
  bot: zaloToken ? createZaloBotClient({ token: zaloToken, baseUrl: env('ZALO_BOT_API_BASE') ?? undefined }) : null,
  config: {
    appBaseUrl: (env('APP_BASE_URL') ?? 'http://localhost:5173').replace(/\/+$/, ''),
    publicApiUrl: env('PUBLIC_API_URL') ?? `${url.replace(/\/+$/, '')}/functions/v1`,
    schedulerSecret: env('SCHEDULER_SECRET'),
    opsSecret: env('OPS_SECRET'),
    zaloWebhookSecret: env('ZALO_WEBHOOK_SECRET'),
    zaloGroupsEnabled: env('ZALO_GROUPS_ENABLED') !== 'false',
    vapidPublicKey: vapidPublic && vapidPrivate ? vapidPublic : null,
  },
  now: () => new Date(),
  randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  // NFR-O01: structured JSON logs. Never pass tokens, phone numbers, Zalo ids or message bodies.
  log: (level, msg, fields = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), level, fn: 'api', msg, ...fields })),
};

Deno.serve(createApp(deps).fetch);
