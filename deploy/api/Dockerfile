# Edge Function `api` on Supabase edge-runtime. The function and all its npm/jsr dependencies are bundled
# into one eszip at build time, so the container needs no network access to start.
FROM public.ecr.aws/supabase/edge-runtime:v1.80.0 AS bundle
WORKDIR /src
COPY supabase/functions /src/functions
RUN ["edge-runtime", "bundle", "--entrypoint", "/src/functions/api/index.ts", "--output", "/src/api.eszip"]

FROM public.ecr.aws/supabase/edge-runtime:v1.80.0
COPY --from=bundle /src/api.eszip /home/deno/api.eszip
EXPOSE 9000
# Routes verify JWTs themselves (deploy with verify_jwt = false), so the bundle is the main service.
CMD ["start", "--main-service", "/home/deno/api.eszip", "--port", "9000"]
