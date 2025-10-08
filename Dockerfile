# Node 22 on Alpine
FROM node:22-alpine

# System deps
RUN apk add --no-cache bash curl tini

WORKDIR /app

# Install deps first (better layer caching)
COPY package.json package-lock.json* ./
RUN npm install

# Copy source
COPY tsconfig.json ./
COPY src ./src

# Build
RUN npm run build

# Optionally slim: prune dev deps after build
RUN npm prune --omit=dev

ENV PORT=3000
EXPOSE 3000

# Use tini for proper signal handling
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
