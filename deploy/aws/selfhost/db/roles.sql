-- From supabase/docker (self-hosting): give the service roles the POSTGRES_PASSWORD. Runs once, on first init.
-- supabase_functions_admin is left out: it is created by supabase's webhooks.sql, which this stack does not use.
\set pgpass `echo "$POSTGRES_PASSWORD"`

ALTER USER authenticator WITH PASSWORD :'pgpass';
ALTER USER pgbouncer WITH PASSWORD :'pgpass';
ALTER USER supabase_auth_admin WITH PASSWORD :'pgpass';
ALTER USER supabase_storage_admin WITH PASSWORD :'pgpass';
