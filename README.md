# IELTS TeachSecOps

Mobile-first PWA that closes the weekly IELTS loop **assign → remind → submit → report** for a teacher,
their students and guardians. Vietnamese UI, Supabase backend.

- **Spec and conventions:** [CLAUDE.md](CLAUDE.md) (summarises the SRS v1.0 draft)
- **Console setup (Supabase + Google OAuth):** [docs/setup-supabase-oauth.md](docs/setup-supabase-oauth.md)
- **Zalo bot (parent reports in groups and 1:1):** [docs/setup-zalo-bot.md](docs/setup-zalo-bot.md)
- **Data model and data flows (ERD + DFD, incl. web homework):** [docs/erd-dfd.md](docs/erd-dfd.md)

## Quick start (no backend needed)

```bash
npm install
npm run dev        # http://localhost:5173, demo data, pick "Giáo viên" or "Học viên"
```

Guardian report demo: <http://localhost:5173/r#demo>

API with Swagger UI, in-memory data and a fake Zalo bot (needs [Deno](https://deno.com)):

```bash
cd supabase/functions && deno task api:dev   # http://localhost:8787/api/docs
```

## Checks

```bash
npm test           # domain rules + web tests
npm run coverage   # ≥ 80% gate on business rules (NFR-M01)
npm run typecheck && npm run lint && npm run build
npm run test:db    # migrations + RLS tests on a throwaway Postgres (needs local Postgres binaries)
```

## Layout

| Path | What |
|---|---|
| `supabase/migrations` | Schema, permission matrix, RLS, storage, job API |
| `supabase/tests` | SQL tests for RLS and business-rule constraints |
| `supabase/functions/_shared/domain` | Pure TypeScript business rules (BR-01…BR-12), shared with the web app |
| `supabase/functions/api` | The routed API (one Edge Function, Hono + OpenAPI): guardian report, invites, scheduler, Zalo bot |
| `apps/web` | React + Vite + TypeScript PWA |
