FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY services/api/package.json ./services/api/

RUN pnpm install --frozen-lockfile=false

COPY packages/shared ./packages/shared
COPY services/api ./services/api

RUN pnpm --filter @mirro/shared build && pnpm --filter @mirro/api build

EXPOSE 4000
CMD ["node", "services/api/dist/index.js"]
