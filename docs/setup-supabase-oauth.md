# Manual setup: Supabase project + Google OAuth

These steps happen in web consoles and cannot be scripted from this repo. Do them once per environment
(staging, production). Total time: about 20 minutes.

You will end up with:
- a Supabase project (Singapore region) with the schema, RLS and storage buckets from `supabase/migrations`
- Google sign-in for teachers, email OTP for everyone (FR-A01)
- the `api` Edge Function deployed and the scheduler running every 5 minutes

---

## 1. Create the Supabase project

1. Go to <https://supabase.com/dashboard> → **New project**.
2. Name: `ielts-teachsecops-prod` (or `-staging`). Region: **Southeast Asia (Singapore)** (closest to Vietnam;
   note the cross-border transfer in the privacy notice, Law 91/2025/QH15).
3. Save the database password in a password manager.
4. When the project is ready, open **Project Settings → API** (or **API Keys**) and copy:
   - Project URL → `https://<project-ref>.supabase.co`
   - `anon` / publishable key → for the web app
   - `service_role` / secret key → **never** put this in the web app or in git.

## 2. Create the Google OAuth client (Google Cloud Console)

1. Open <https://console.cloud.google.com/> and create (or pick) a project, e.g. `ielts-teachsecops`.
2. Go to **Google Auth Platform** (formerly "OAuth consent screen"):
   - **Branding**: App name `IELTS TeachSecOps`, support email, logo optional.
     Authorized domains: add `supabase.co` and your app's domain (e.g. `teachsecops.vn`) once you have one.
   - **Audience**: User type **External**. While the app is in *Testing*, add the teacher's Google account under
     **Test users**. Publish the app before real students sign in with Google.
   - **Data access**: keep only the default scopes `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`
     (no sensitive scopes → no Google verification needed).
3. Go to **Google Auth Platform → Clients → Create client**:
   - Application type: **Web application**, name `Supabase`.
   - **Authorized JavaScript origins**:
     - `http://localhost:5173`
     - your production web URL, e.g. `https://app.teachsecops.vn`
   - **Authorized redirect URIs** (this is Supabase's callback, not the web app's):
     - `https://<project-ref>.supabase.co/auth/v1/callback`
     - `http://127.0.0.1:54321/auth/v1/callback` (local Supabase via `npx supabase start`)
4. Click **Create** and copy the **Client ID** and **Client secret**.

## 3. Turn on Google in Supabase

1. Supabase dashboard → **Authentication → Sign In / Providers → Google** → enable.
2. Paste the Client ID and Client secret from step 2. Leave "Skip nonce checks" off. Save.
3. **Authentication → URL Configuration**:
   - Site URL: your production web URL (or `http://localhost:5173` for a dev project).
   - Redirect URLs: add `http://localhost:5173/auth/callback` and `https://<your-domain>/auth/callback`.
4. **Authentication → Sign In / Providers → Email**: enabled; set **Email OTP expiration** to `300` seconds
   (FR-A01: OTP expires after 5 minutes). Optional: set up custom SMTP (Authentication → Emails → SMTP)
   before launch; the built-in sender is rate-limited and meant for testing only.
5. Phone OTP stays off until an SMS provider and its cost are decided (Q9).

## 4. Apply the schema and deploy functions (from your machine)

```bash
npm install
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db push                      # applies supabase/migrations (tables, RLS, storage buckets)
npx supabase functions deploy api --no-verify-jwt   # one routed function; Swagger UI at /functions/v1/api/docs
npx supabase secrets set APP_BASE_URL=https://<your-domain> SCHEDULER_SECRET=$(openssl rand -hex 32) OPS_SECRET=$(openssl rand -hex 32)
# Zalo bot secrets: see docs/setup-zalo-bot.md

# Optional: web push notifications (graded work, teacher digest, review reminder)
npx web-push generate-vapid-keys          # prints a public and a private key
npx supabase secrets set VAPID_PUBLIC_KEY=<public> VAPID_PRIVATE_KEY=<private> VAPID_SUBJECT=mailto:<your-email>

# Optional: email fallback through Resend (https://resend.com, verify your sending domain first)
npx supabase secrets set RESEND_API_KEY=<key> EMAIL_FROM='IELTS <no-reply@your-domain>'
```

Each notification channel stays off until its secrets are set; the scheduler skips channels that are not configured.

Do **not** run `supabase/seed.sql` against production (it is demo data for local dev).

## 5. Schedule the job runner (pg_cron)

1. Dashboard → **Database → Extensions**: enable `pg_cron` and `pg_net`.
2. Dashboard → **SQL Editor**, run (replace the two values; use the same secret as `SCHEDULER_SECRET`):

```sql
select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
select vault.create_secret('<the SCHEDULER_SECRET value>', 'scheduler_secret');

select cron.schedule('teachsecops-scheduler', '*/5 * * * *', $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/api/scheduler/tick',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-scheduler-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scheduler_secret')),
    body    := '{}'::jsonb
  );
$$);
```

Jobs are idempotent (`job_runs`), so a missed or duplicated tick is harmless (NFR-R02).

## 6. Connect the web app

```bash
cp apps/web/.env.example apps/web/.env.local
# VITE_SUPABASE_URL=https://<project-ref>.supabase.co
# VITE_SUPABASE_ANON_KEY=<anon / publishable key>
npm run dev
```

Open <http://localhost:5173>, click **Tiếp tục với Google**, and on first sign-in create your teaching space
(this calls `public.create_tenant` and makes you the tenant owner).

## 7. Local Supabase (optional, needs Docker)

```bash
cat > supabase/.env <<'ENV'
SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID=<client id>
SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET=<client secret>
ENV
npx supabase start          # prints local URL + anon key
npx supabase db reset       # migrations + seed.sql demo data
```

Then in the local Studio SQL editor, sign in once through the app and run
`select public.dev_claim_demo_tenant();` as your user, or insert a `memberships` row for your user id.

## Production checklist

- [ ] Google app published (not in Testing) and branding verified
- [ ] Custom SMTP configured; sender domain has SPF/DKIM
- [ ] Point-in-time recovery enabled (Pro plan) for RPO ≤ 1 h (NFR-R04)
- [ ] `service_role` key only in Edge Function secrets
- [ ] Privacy notice + guardian consent text published (Law 91/2025/QH15, Decree 356/2025/NĐ-CP)
