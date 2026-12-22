FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY services/ai-worker/package.json ./services/ai-worker/

RUN pnpm install --frozen-lockfile=false

COPY packages/shared ./packages/shared
COPY services/ai-worker ./services/ai-worker

RUN pnpm --filter @mirro/shared build && pnpm --filter @mirro/ai-worker build

CMD ["node", "services/ai-worker/dist/index.js"]
