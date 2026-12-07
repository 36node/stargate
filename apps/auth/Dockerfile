FROM node:24-alpine AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@11.24.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/typescript-config ./packages/typescript-config
COPY packages/auth-sdk ./packages/auth-sdk
COPY apps/auth ./apps/auth
COPY apps/docs/package.json ./apps/docs/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @36node/stargate-client build && pnpm --filter auth build
RUN pnpm --filter auth deploy --legacy --prod /out
FROM node:24-alpine
ENV NODE_ENV=production AUTH_HOST=0.0.0.0 AUTH_PORT=9528
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 9528
CMD ["node", "dist/main.js"]
