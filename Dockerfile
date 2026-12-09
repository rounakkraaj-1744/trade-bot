FROM oven/bun:1.2.17

WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile

WORKDIR /app/apps/backend
ENV NODE_ENV=production
CMD ["bun", "run", "index.ts", "paper"]
