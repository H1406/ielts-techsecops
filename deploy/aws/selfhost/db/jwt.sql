-- From supabase/docker (self-hosting): JWT expiry setting. Runs once, on first init.
\set jwt_exp `echo "$JWT_EXP"`

ALTER DATABASE postgres SET "app.settings.jwt_exp" TO :'jwt_exp';
