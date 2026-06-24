FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci

FROM deps AS verify
COPY tsconfig.json ./
COPY architecture ./architecture
RUN npm run typecheck
RUN npm test

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY architecture ./architecture
COPY config ./config
EXPOSE 8731
CMD ["node", "--import", "tsx", "architecture/scripts/hermes/hermes-v2-server.ts"]
