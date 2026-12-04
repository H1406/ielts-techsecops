# IELTS TeachSecOps

Mobile-first PWA that closes the weekly IELTS loop **assign → remind → submit → report** for a teacher,
their students and guardians. Vietnamese UI, Supabase backend.

- **Spec and conventions:** [CLAUDE.md](CLAUDE.md) (summarises the SRS v1.0 draft)
- **Console setup (Supabase + Google OAuth):** [docs/setup-supabase-oauth.md](docs/setup-supabase-oauth.md)

## Quick start (no backend needed)

```bash
npm install
npm run dev        # http://localhost:5173, demo data, pick "Giáo viên" or "Học viên"
```

Guardian report demo: <http://localhost:5173/r#demo>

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
| `supabase/functions/*` | Edge Functions: `guardian-report`, `accept-invite`, `scheduler` |
| `apps/web` | React + Vite + TypeScript PWA |
