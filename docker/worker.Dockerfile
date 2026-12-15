# The worker (pg-boss jobs) and the one-off commands: migrate, csv:import, csv:export, load-demo-data.
# Build context: the repo root.
#   docker build -f docker/worker.Dockerfile --build-arg APP_VERSION=$(git rev-parse --short HEAD) -t local/wfk-worker:dev .

FROM node:24-alpine
ARG APP_VERSION=dev
ENV NODE_ENV=production APP_VERSION=$APP_VERSION
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/demo/package.json apps/demo/
COPY backend/package.json backend/
COPY packages/core/package.json packages/core/
RUN npm ci --workspace backend --include-workspace-root --omit=dev --ignore-scripts && npm cache clean --force
# backend/tsconfig.json extends it; tsx needs it to resolve the @/ imports.
COPY tsconfig.base.json ./
COPY migrations migrations
COPY packages/core packages/core
COPY backend backend
RUN chown -R node:node /repo
USER node
WORKDIR /repo/backend
CMD ["node", "--import", "tsx", "worker/index.ts"]
