FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY services/sync/package.json ./services/sync/

RUN pnpm install --frozen-lockfile=false

COPY packages/shared ./packages/shared
COPY services/sync ./services/sync

RUN pnpm --filter @mirro/shared build && pnpm --filter @mirro/sync build

EXPOSE 4001
CMD ["node", "services/sync/dist/index.js"]
