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

# Pinned to the same patch go.mod requires: 1.27-alpine drifts to whatever the
# latest 1.27 patch is at build time, which is how an image can compile with a
# different toolchain than a fresh clone.
FROM golang:1.27.4-alpine AS build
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
# The stamp has to be handed in: .dockerignore keeps .git out of the context, so
# `git describe` cannot run here. release.yml passes the tag it is publishing;
# a plain `docker build` gets dev, which is the honest answer for a build that
# cannot know. The `:-dev` is not the same guard as the default: an explicit
# `--build-arg VERSION=` from a compose file with an unset host variable arrives
# as an empty string, and ARG only substitutes when the argument is absent.
ARG VERSION=dev
RUN CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} \
    go build -trimpath \
      -ldflags "-s -w -X github.com/codatory/scorekeeper/internal/build.Version=${VERSION:-dev}" \
      -o /out/scorekeeper ./cmd/scorekeeper
# distroless has no shell to mkdir in, so the db directory is made here and
# copied across with the nonroot uid the final stage runs as.
RUN mkdir -p /out/data

FROM gcr.io/distroless/static:nonroot

LABEL org.opencontainers.image.title="scorekeeper" \
      org.opencontainers.image.description="Offline-first game-night scoreboard: one Go binary, embedded frontend, bbolt storage" \
      org.opencontainers.image.source="https://github.com/codatory/scorekeeper"

COPY --from=build /out/scorekeeper /scorekeeper
COPY --from=build --chown=65532:65532 /out/data /data

# 65532 is distroless' nonroot. A bind-mounted --db-path directory has to be
# writable by that uid, or the store refuses to open at startup; without a bind
# mount the anonymous volume below is seeded from /data and is writable.
VOLUME ["/data"]
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/scorekeeper", "--listen", ":8080", "--db-path", "/data/scorekeeper.db"]
