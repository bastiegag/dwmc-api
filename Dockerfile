FROM node:24-bookworm-slim AS build

WORKDIR /app

RUN apt-get update \
    && apt-get install --no-install-recommends -y openssl \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY prisma.config.ts tsconfig.json ./
COPY prisma/schema.prisma ./prisma/schema.prisma
COPY src ./src

RUN DATABASE_URL=postgresql://localhost:5432/dwmc_build?schema=public \
    npm run db:generate \
    && ./node_modules/.bin/tsc \
    && find dist -type f ! -name '*.js' -delete

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts \
    && rm -rf /root/.npm

COPY --from=build --chown=node:node /app/dist ./dist

USER node

EXPOSE 3000

CMD ["node", "dist/server.js"]
