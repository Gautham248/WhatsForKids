# The web app (backend/, Next.js standalone). Build context: the repo root.
#   docker build -f docker/web.Dockerfile --build-arg APP_VERSION=$(git rev-parse --short HEAD) -t local/wfk-web:dev .

FROM node:24-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/demo/package.json apps/demo/
COPY backend/package.json backend/
COPY packages/core/package.json packages/core/
RUN npm ci --workspace backend --include-workspace-root --ignore-scripts
# backend/tsconfig.json extends it; next build fails without it.
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY backend backend
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm -w backend run build
# The model key must never reach a client bundle (plan 6.6).
RUN ! grep -rq "sk-ant" backend/.next/static 2>/dev/null

FROM node:24-alpine
ARG APP_VERSION=dev
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3100 HOSTNAME=0.0.0.0 APP_VERSION=$APP_VERSION
WORKDIR /app
COPY --from=build --chown=node:node /repo/backend/.next/standalone ./
COPY --from=build --chown=node:node /repo/backend/.next/static ./backend/.next/static
USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "backend/server.js"]
