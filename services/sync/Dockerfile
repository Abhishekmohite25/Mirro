FROM node:22-slim AS base
RUN npm install -g pnpm@9.15.4
WORKDIR /app

COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY services/sync/package.json ./services/sync/
COPY services/api/package.json ./services/api/
COPY services/ai-worker/package.json ./services/ai-worker/
COPY apps/web/package.json ./apps/web/

RUN pnpm install --filter @mirro/sync... --frozen-lockfile=false

COPY packages/shared ./packages/shared
COPY services/sync ./services/sync

RUN pnpm --filter @mirro/shared build && pnpm --filter @mirro/sync build

EXPOSE 4001
CMD ["node", "services/sync/dist/index.js"]
