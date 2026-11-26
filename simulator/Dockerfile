# Build context = repository root. The simulator reuses the seed's causal model (database/seed/lib|data|generators).
FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY backend/package.json backend/
COPY simulator/package.json simulator/
COPY frontend/package.json frontend/
RUN npm ci --workspace simulator --include-workspace-root
COPY simulator simulator
COPY database/seed/lib database/seed/lib
COPY database/seed/data database/seed/data
COPY database/seed/generators database/seed/generators
RUN npm run build -w simulator
ENV NODE_ENV=production
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 CMD wget -qO- http://localhost:4100/health || exit 1
CMD ["node", "simulator/dist/simulator/src/index.js"]
