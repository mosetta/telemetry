FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY bin ./bin
COPY src ./src
RUN pnpm run build

FROM scratch AS collector
COPY --from=build /app/dist/collector.mjs /collector.mjs

FROM node:24-alpine
WORKDIR /app
COPY --from=build /app/dist/ingest.mjs ./ingest.mjs
USER node
EXPOSE 9100
CMD ["node", "ingest.mjs"]
