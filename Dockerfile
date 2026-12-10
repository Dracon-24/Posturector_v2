FROM node:26-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN npm ci --prefix web --include=dev && npm run build --prefix web \
 && npm ci --prefix backend --include=dev && npm run build --prefix backend \
 && npm prune --prefix backend --omit=dev

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/node_modules ./backend/node_modules
COPY --from=build /app/backend/scripts/start-web.cjs ./backend/scripts/start-web.cjs
CMD ["node", "backend/scripts/start-web.cjs", "--hosted"]
