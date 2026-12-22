FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS http3
ARG TARGETOS TARGETARCH
WORKDIR /build
COPY http3/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -mod=readonly -trimpath -ldflags="-s -w" -o /osmium-http3 .

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=http3 /osmium-http3 /usr/local/bin/osmium-http3
ENV OSMIUM_HTTP3_BIN=/usr/local/bin/osmium-http3
COPY package*.json ./
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund
COPY src/node.mjs src/relay-updater.mjs src/relay-release.mjs ./src/
RUN install -d -m 0700 -o node -g node /app/data
USER node
ENV RELAY_DATA_DIR=/app/data
VOLUME ["/app/data"]
CMD ["node", "src/node.mjs"]
