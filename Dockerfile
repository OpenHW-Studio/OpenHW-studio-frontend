# Stage 1: Build Frontend
FROM node:20 AS frontend-builder
WORKDIR /app/frontend

# Copy frontend package files
COPY OpenHW-studio-frontend/package*.json ./

# 1. Copy the emulator into src/emulator first
COPY openhw-studio-emulator ./src/emulator
RUN rm -rf ./src/emulator/node_modules ./src/emulator/dist

# 2. Update package.json to point to the new local path
RUN sed -i 's|"@openhw/emulator": "file:../openhw-studio-emulator"|"@openhw/emulator": "file:./src/emulator"|' package.json

# 3. Install dependencies and native binaries for Linux
RUN npm install --legacy-peer-deps --no-audit --no-fund && \
    npm install --no-save @rollup/rollup-linux-x64-gnu lightningcss-linux-x64-gnu @tailwindcss/oxide-linux-x64-gnu

# Copy frontend source code
COPY OpenHW-studio-frontend/ .

# Build-time environment variables
ARG VITE_API_BASE_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL

ARG VITE_EXAMPLES_BASE_URL
ENV VITE_EXAMPLES_BASE_URL=$VITE_EXAMPLES_BASE_URL

ARG VITE_GOOGLE_CLIENT_ID
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID

ARG VITE_ADMIN_EMAILS
ENV VITE_ADMIN_EMAILS=$VITE_ADMIN_EMAILS

ARG VITE_DOCS_URL
ENV VITE_DOCS_URL=$VITE_DOCS_URL

ARG VITE_PUBLIC_GATEWAY_URL=wss://openhw-studio.fossee.in/api/network-gateway
ENV VITE_PUBLIC_GATEWAY_URL=$VITE_PUBLIC_GATEWAY_URL

ARG VITE_COMPILE_ASSET_BASE=
ENV VITE_COMPILE_ASSET_BASE=$VITE_COMPILE_ASSET_BASE

# Build the frontend app
RUN NODE_OPTIONS="--max-old-space-size=4096" npm run build

# Stage 2: Build Documentation (Runs concurrently in parallel with Stage 1)
FROM node:20 AS docs-builder
WORKDIR /app/docs

# Copy docs package files
COPY openhw-studio-docs/package*.json ./
RUN npm ci --prefer-offline --no-audit --no-fund --legacy-peer-deps || npm install --legacy-peer-deps --no-audit --no-fund

# Copy docs source code and build
COPY openhw-studio-docs/ .
RUN npm run docs:build

# Stage 3: Bundle in-browser compiler assets (if wasm-compiler is in build context)
FROM node:20 AS compile-assets-builder
WORKDIR /app/assets
COPY OpenHW-studio-frontend/scripts/bundle-compile-assets.mjs ./bundle-compile-assets.mjs
COPY wasm-compiler /tmp/build-ctx/wasm-compiler
RUN ALLOW_MISSING_WASM_COMPILER=1 node ./bundle-compile-assets.mjs /tmp/build-ctx/wasm-compiler /app/assets/compile-assets && rm -rf /tmp/build-ctx

# Stage 4: Production Nginx
FROM nginx:stable-alpine
COPY --from=frontend-builder /app/frontend/dist /usr/share/nginx/html
COPY --from=docs-builder /app/docs/.vitepress/dist /usr/share/nginx/html/docs
COPY --from=compile-assets-builder /app/assets/compile-assets /usr/share/nginx/html/compile-assets

# Custom nginx config to handle SPA routing and Reverse Proxy
COPY OpenHW-studio-frontend/nginx-main.conf /etc/nginx/nginx.conf
COPY OpenHW-studio-frontend/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
