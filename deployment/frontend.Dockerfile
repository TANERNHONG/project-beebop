FROM node:22-bookworm-slim AS build
WORKDIR /frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend .
ARG BEEBOP_PUBLIC_ORIGIN
ENV VITE_API_BASE=/api \
    VITE_OIDC_ISSUER=${BEEBOP_PUBLIC_ORIGIN}/auth/realms/beebop \
    VITE_OIDC_CLIENT_ID=beebop \
    VITE_OIDC_ACR_VALUES=2 \
    VITE_KEYCLOAK_URL=${BEEBOP_PUBLIC_ORIGIN}/auth \
    VITE_KEYCLOAK_REALM=beebop
RUN npm run build

FROM nginx:1.28-alpine
COPY deployment/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /frontend/dist /usr/share/nginx/html
