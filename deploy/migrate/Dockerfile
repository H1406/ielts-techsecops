# Applies supabase/migrations (and the demo seed for staging/previews) to a self-hosted Postgres.
# Same Supabase CLI version as local development; the download is checked against the release digest.
# The CLI binary links against glibc, so a Debian base (not Alpine/musl).
FROM debian:trixie-20261104-slim
ARG CLI_VERSION=3.5.0
ARG CLI_SHA256=bde26c74b368a8f564e931fd2094c1549405ed62e047e42238eb8e38a9fa869c
ADD --checksum=sha256:${CLI_SHA256} \
  https://github.com/supabase/cli/releases/download/v${CLI_VERSION}/supabase_${CLI_VERSION}_linux_amd64.tar.gz /tmp/cli.tgz
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
 && tar -xzf /tmp/cli.tgz -C /usr/local/bin supabase && rm /tmp/cli.tgz && useradd -u 10001 -M migrate
WORKDIR /work
COPY supabase/config.toml supabase/config.toml
COPY supabase/migrations supabase/migrations
COPY supabase/seed.sql supabase/seed.sql
COPY deploy/migrate/migrate.sh /usr/local/bin/migrate.sh
RUN chown -R migrate /work
USER 10001
# The CLI keeps state under $HOME; /tmp is writable (an emptyDir in Kubernetes).
ENV HOME=/tmp
ENTRYPOINT ["/usr/local/bin/migrate.sh"]
