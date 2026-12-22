FROM node:22-slim AS base
RUN npm install -g pnpm@9.15.4
WORKDIR /app

COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY services/sync/package.json ./services/sync/
COPY services/api/package.json ./services/api/
COPY services/ai-worker/package.json ./services/ai-worker/
COPY apps/web/package.json ./apps/web/

RUN pnpm install --filter @mirro/api... --frozen-lockfile=false

COPY packages/shared ./packages/shared
COPY services/ai-worker ./services/ai-worker
COPY services/api ./services/api

RUN pnpm --filter @mirro/shared build && pnpm --filter @mirro/ai-worker build && pnpm --filter @mirro/api build

EXPOSE 4000
CMD ["node", "services/api/dist/index.js"]
