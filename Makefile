# Scorekeeper: one binary, no external services.
#
# Tools come from the project's .mise.toml via `mise exec`, so `make` works in a
# fresh clone without a global Go or bun install beyond mise itself.

GO     := mise exec -- go
# Its own variable: $(GO)fmt only works while GO happens to end in "go", and a
# fmt that silently breaks is worse than no fmt.
GOFMT  := mise exec -- gofmt
BUN    := mise exec -- bun
BIN    := bin/scorekeeper

# The build identity stamped into the binary, reported by /api/health and shown
# in the app footer. `git describe` is the honest answer: the tag on a release
# tree, the tag plus the commits since it in between, and -dirty when built from
# uncommitted work. A tree with no git at all -- a source export -- reports dev,
# which is the truth.
#
# The name is project-scoped on purpose. `VERSION` is a name CI wrappers and
# release scripts export, and `?=` hands a stamp to whichever one happens to be
# in the environment without a word. Override deliberately:
# `make build SCOREKEEPER_VERSION=v9.9.9`.
SCOREKEEPER_VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
# An explicitly empty override is a mistake, not a request for a blank stamp.
STAMP    = $(if $(SCOREKEEPER_VERSION),$(SCOREKEEPER_VERSION),dev)
# Recursive, so `make test` does not pay for a git describe it never uses.
LDFLAGS  = -s -w -X github.com/codatory/scorekeeper/internal/build.Version=$(STAMP)

.PHONY: build web test test-go test-web typecheck vet run lan e2e clean tidy help

help:
	@grep -E '^## ' Makefile | sed 's/^## /  /'

## build: compile the single self-contained binary (CGO off, frontend embedded)
build: web
	@echo "scorekeeper $(STAMP)"
	CGO_ENABLED=0 $(GO) build -trimpath -ldflags "$(LDFLAGS)" -o $(BIN) ./cmd/scorekeeper

## web: install frontend dependencies and build web/dist
web: web/dist/index.html

# Dependencies install once per lockfile change, so test-web and typecheck work
# on a fresh clone without each target re-running install -- and without any
# target assuming node_modules already exists.
web/node_modules/.scorekeeper-deps: web/package.json web/bun.lock
	cd web && $(BUN) install --frozen-lockfile
	touch $@

# `build` depends on this, so without real prerequisites every `make run` and
# `make e2e` paid for a full frontend rebuild. tsconfig is a prerequisite too:
# a type-only change still has to invalidate the embedded bundle.
web/dist/index.html: $(shell find web/src web/public -type f 2>/dev/null) web/index.html web/vite.config.ts web/tsconfig.json web/package.json web/bun.lock web/node_modules/.scorekeeper-deps
	cd web && $(BUN) run build

## test: run both suites
test: test-go test-web

## test-go: go test ./...
test-go:
	$(GO) test ./...

## test-web: vitest
test-web: web/node_modules/.scorekeeper-deps
	cd web && $(BUN) run test

## typecheck: tsc --noEmit over the frontend
typecheck: web/node_modules/.scorekeeper-deps
	cd web && $(BUN) x tsc --noEmit

## vet: gofmt check plus go vet
vet:
	@unfmt=$$($(GOFMT) -l .); test -z "$$unfmt" || { echo "$$unfmt"; echo "run: mise exec -- gofmt -w ."; exit 1; }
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
