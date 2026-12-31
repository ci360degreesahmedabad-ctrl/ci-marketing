FROM node:24-bookworm-slim
WORKDIR /srv/astra
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci
COPY apps apps
COPY packages packages
COPY database database
COPY tsconfig.json ./
RUN npm run build
USER node
EXPOSE 4180
CMD ["npm","start"]
