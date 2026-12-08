FROM node:24-alpine3.23 AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@11.24.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/stargate-sdk ./packages/stargate-sdk
COPY apps/stargate ./apps/stargate
COPY apps/docs/package.json ./apps/docs/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter stargate build

FROM alpine:3.23
ENV NODE_ENV=production AUTH_HOST=0.0.0.0 AUTH_PORT=9528
RUN apk add --no-cache nodejs \
    && node -e 'if (process.versions.node.split(".")[0] !== "24") process.exit(1)' \
    && addgroup -g 1000 node \
    && adduser -u 1000 -G node -s /bin/sh -D node \
    && mkdir -p /app
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/stargate/package.json ./
COPY --from=build --chown=node:node /repo/apps/stargate/dist ./dist
USER node
EXPOSE 9528
CMD ["node", "dist/main.js"]
