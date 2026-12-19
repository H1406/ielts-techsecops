#!/bin/sh
# Prints fresh secrets for deploy/aws/.env: JWT_SECRET, ANON_KEY, SERVICE_ROLE_KEY (HS256 JWTs signed with
# JWT_SECRET, valid 10 years), POSTGRES_PASSWORD, SCHEDULER_SECRET, OPS_SECRET. Writes nothing.
# Usage: ./gen-keys.sh            (paste the output into .env)
#        JWT_SECRET=... ./gen-keys.sh   (re-sign keys for an existing secret)
set -eu

rand() { openssl rand -hex "$1"; }
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

jwt() { # $1 = role
  now=$(date +%s); exp=$((now + 10 * 365 * 24 * 3600))
  header=$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)
  payload=$(printf '{"role":"%s","iss":"supabase","iat":%s,"exp":%s}' "$1" "$now" "$exp" | b64url)
  sig=$(printf '%s.%s' "$header" "$payload" | openssl dgst -sha256 -hmac "$JWT_SECRET" -binary | b64url)
  printf '%s.%s.%s' "$header" "$payload" "$sig"
}

: "${JWT_SECRET:=$(rand 32)}"
echo "POSTGRES_PASSWORD=$(rand 24)"
echo "JWT_SECRET=$JWT_SECRET"
echo "ANON_KEY=$(jwt anon)"
echo "SERVICE_ROLE_KEY=$(jwt service_role)"
echo "SCHEDULER_SECRET=$(rand 32)"
echo "OPS_SECRET=$(rand 32)"
