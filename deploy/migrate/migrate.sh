#!/bin/sh
# DB_URL: postgres://postgres:<password>@<host>:5432/postgres
# SEED=true applies supabase/seed.sql once (the CLI records it and skips it while the file is unchanged).
set -eu
: "${DB_URL:?DB_URL is required}"
seed=""
[ "${SEED:-false}" = "true" ] && seed="--include-seed"
echo "migrate: applying supabase/migrations${seed:+ + seed}"
exec supabase db push --workdir /work --db-url "$DB_URL" --include-all $seed --yes
