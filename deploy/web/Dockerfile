# Web PWA served by nginx (non-root). One image for every environment: the backend URL and anon key come from
# the container env at start (SUPABASE_URL, SUPABASE_ANON_KEY) and are served as /config.js.
FROM node:22.23.5-alpine3.24 AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY tsconfig*.json ./
COPY apps/web apps/web
COPY supabase/functions/_shared/domain supabase/functions/_shared/domain
RUN npm run build -w apps/web

FROM nginxinc/nginx-unprivileged:1.31.7-alpine
# Rendered by the image's envsubst entrypoint into /etc/nginx/conf.d/default.conf at start.
COPY deploy/web/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /src/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
