# Build context = repository root (see docker-compose.yml). Also used by the one-shot `seed` service.
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=development
COPY package.json package-lock.json tsconfig.json ./
COPY backend/package.json backend/
COPY simulator/package.json simulator/
COPY frontend/package.json frontend/
RUN npm ci --workspace backend --include-workspace-root
COPY backend backend
COPY database database
RUN npm run build -w backend
ENV NODE_ENV=production
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 CMD wget -qO- http://localhost:4000/api/health || exit 1
CMD ["node", "backend/dist/server.js"]
