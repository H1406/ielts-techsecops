// Local demo of the routed API with in-memory data and a fake Zalo bot: no Supabase, no credentials.
//   deno task api:dev      → http://localhost:8787/api/docs  (Swagger UI)
// Demo bearer tokens: "demo-owner" (teacher), "demo-assistant" (TA) and "demo-student" (Nguyễn Minh, for /api/homework/{id}/quiz).
// Secrets: see memoryDeps().
// Demo link codes: GUARD-22222 (guardian of Nguyễn Minh), STUDY-22222 (student), GRPAA-22222 (class group).
import { createApp } from '../app.ts';
import { DEMO, memoryDeps, seedDemo } from './memory.ts';

const deps = memoryDeps();
await seedDemo(deps);
const port = Number(Deno.env.get('PORT') ?? 8787);
console.log(`Swagger UI: http://localhost:${port}/api/docs`);
console.log('Bearer tokens: demo-owner, demo-assistant, demo-student | x-scheduler-secret: scheduler-secret | x-ops-secret: ops-secret | X-Bot-Api-Secret-Token: zalo-webhook-secret');
console.log('Demo ids:', JSON.stringify(DEMO));
Deno.serve({ port }, createApp(deps).fetch);
