# syntax=docker/dockerfile:1

# Three stages, and only the last one ships: bun builds the frontend, Go embeds
# it, distroless runs it. The binary is CGO-free, so the final image needs no
# libc at all.

FROM oven/bun:1 AS web
WORKDIR /web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web/ ./
RUN bun run build

FROM golang:1.27-alpine AS build
WORKDIR /src
# embed.go's `all:web/dist` has to match at compile time, so the built frontend
# lands before the build rather than being copied in after it.
COPY go.mod go.sum embed.go ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
COPY --from=web /web/dist ./web/dist

ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} \
    go build -trimpath -ldflags "-s -w" -o /out/scorekeeper ./cmd/scorekeeper

FROM gcr.io/distroless/static:nonroot

LABEL org.opencontainers.image.title="scorekeeper" \
      org.opencontainers.image.description="Offline-first game-night scoreboard: one Go binary, embedded frontend, bbolt storage" \
      org.opencontainers.image.source="https://github.com/codatory/scorekeeper"

COPY --from=build /out/scorekeeper /scorekeeper

# 65532 is distroless' nonroot. A bind-mounted --db-path directory has to be
# writable by that uid, or the store refuses to open at startup.
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/scorekeeper", "--listen", ":8080", "--db-path", "/data/scorekeeper.db"]
