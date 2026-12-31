# Multi-stage Dockerfile optimized for low-memory hosts (e.g. Back4app 256 MB RAM)
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --legacy-peer-deps

COPY . .
RUN npm run build
RUN npx esbuild server.ts --bundle --platform=node --format=esm --target=node22 --outfile=server.mjs --packages=external

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data

COPY package.json package-lock.json* ./
RUN npm install --omit=dev --legacy-peer-deps && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.mjs ./server.mjs

RUN mkdir -p /app/data

EXPOSE 3000

CMD ["node", "server.mjs"]
