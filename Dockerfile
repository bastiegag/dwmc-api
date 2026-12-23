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

FROM node:24-bookworm-slim AS production-dependencies

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts \
    && npm ls --omit=dev --omit=optional --depth=0 \
    && npm audit --omit=dev --omit=optional \
    && node -e 'for (const name of ["effect", "prisma", "@prisma/config", "mysql2"]) { try { require.resolve(name); throw new Error(`${name} must not be installed`) } catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error } }' \
    && rm -rf /root/.npm

FROM gcr.io/distroless/nodejs24-debian13:nonroot AS runtime

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

COPY --from=production-dependencies --chown=nonroot:nonroot /app/node_modules ./node_modules
COPY --from=build --chown=nonroot:nonroot /app/dist ./dist
COPY --chown=nonroot:nonroot package.json ./package.json

USER nonroot

EXPOSE 3000

CMD ["dist/server.js"]
