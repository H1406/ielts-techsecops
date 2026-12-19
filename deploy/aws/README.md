# EC2 deployment (AWS, ap-southeast-1)

The backend is **Supabase Cloud** (`ielts-teachsecops-prod`): database, auth, storage, the `api` Edge Function and
the 5-minute scheduler (pg_cron). The EC2 instance only serves the web PWA behind Caddy, which handles HTTPS.

```
Browser ──443──▶ EC2: Caddy ─▶ web (nginx, PWA + /config.js)
   │
   └──────────▶ Supabase Cloud: /auth/v1  /rest/v1  /storage/v1  /functions/v1/api   ◀── pg_cron every 5 min
```

## First start

```bash
cd /opt/ielts-techsecops/deploy/aws
cp .env.example .env
nano .env                    # DOMAIN, SUPABASE_ANON_KEY
docker compose up -d --build
docker compose ps
docker compose logs -f gateway
```

`DOMAIN` must resolve to the Elastic IP before Caddy can get a certificate.

## Supabase settings that must name the domain

- **Auth → URL Configuration**: Site URL `https://<DOMAIN>`; redirect URLs `https://<DOMAIN>/auth/callback`
  and `https://<DOMAIN>/**`.
- **Edge Function secrets**: `APP_BASE_URL=https://<DOMAIN>` (guardian report and invite links point there):
  `npx supabase secrets set APP_BASE_URL=https://<DOMAIN> --project-ref qyybvaahurqvtnawumhm`
- Google OAuth keeps Supabase's callback, `https://qyybvaahurqvtnawumhm.supabase.co/auth/v1/callback`
  (docs/setup-supabase-oauth.md).

## Updating

```bash
cd /opt/ielts-techsecops && git pull
cd deploy/aws && docker compose up -d --build
```

Backend changes are deployed to Supabase, not to this instance: `npx supabase db push` (migrations) and
`npx supabase functions deploy api --no-verify-jwt`.

## Self-hosted alternative

`selfhost/` runs the whole backend on the instance instead (Postgres, GoTrue, PostgREST, Storage, `api`, a
scheduler loop, Caddy routing `/auth/v1`, `/rest/v1`, `/storage/v1`, `/functions/v1`). See the header of
`selfhost/docker-compose.yml`; generate its secrets with `selfhost/gen-keys.sh`. It keeps data in Docker volumes,
so backups are your job (`pg_dump` + the storage volume, or EBS snapshots).
