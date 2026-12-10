# Scorekeeper: one binary, no external services.
#
# Tools come from the project's .mise.toml via `mise exec`, so `make` works in a
# fresh clone without a global Go or bun install beyond mise itself.

GO     := mise exec -- go
BUN    := mise exec -- bun
BIN    := bin/scorekeeper

.PHONY: build web test test-go test-web typecheck vet run lan e2e clean tidy help

help:
	@grep -E '^## ' Makefile | sed 's/^## /  /'

## build: compile the single self-contained binary (CGO off, frontend embedded)
build: web
	CGO_ENABLED=0 $(GO) build -trimpath -ldflags "-s -w" -o $(BIN) ./cmd/scorekeeper

## web: install frontend dependencies and build web/dist
web: web/dist/index.html

# `build` depends on this, so without real prerequisites every `make run` and
# `make e2e` paid for a full frontend rebuild and a fresh dependency install.
web/dist/index.html: $(shell find web/src web/public -type f) web/index.html web/vite.config.ts web/package.json web/bun.lock
	cd web && $(BUN) install --frozen-lockfile && $(BUN) run build

## test: run both suites
test: test-go test-web

## test-go: go test ./...
test-go:
	$(GO) test ./...

## test-web: vitest
test-web:
	cd web && $(BUN) run test

## typecheck: tsc --noEmit over the frontend
typecheck:
	cd web && $(BUN) x tsc --noEmit

## vet: gofmt check plus go vet
vet:
	@unfmt=$$($(GO)fmt -l .); test -z "$$unfmt" || { echo "$$unfmt"; echo "run: mise exec -- gofmt -w ."; exit 1; }
	$(GO) vet ./...

## run: build and serve on :8080
run: build
	./$(BIN) --listen :8080

## lan: build and serve with a scannable LAN QR for travel-router nights
lan: build
	./$(BIN) --listen :8080 --lan-qr

## e2e: build the binary, then drive it with three simulated phones and a restart
e2e: build
	cd web && $(BUN) run scripts/e2e-m4.ts

## clean: remove build output, keeping the embed seed directory
clean:
	rm -rf bin
	rm -rf web/dist/* web/dist/.vite

## tidy: go mod tidy
tidy:
	$(GO) mod tidy
