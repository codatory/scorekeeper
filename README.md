# Scorekeeper

An offline-first, real-time scoreboard for a night of tabletop games. One Go
binary serves the API, the WebSocket hub, the frontend and its own database file.
No accounts, no external database, no build step on the host.

Everyone at the table opens the same URL on their own phone, scores from there,
and a television can display the same room read-only. Taps apply instantly and
sync over WebSocket; a dead network never blocks scoring, and everything
converges when the network comes back.

[![CI](https://github.com/codatory/scorekeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/codatory/scorekeeper/actions/workflows/ci.yml)

## Quick start

**Binary.** Grab the archive for your platform from the
[latest release](https://github.com/codatory/scorekeeper/releases), then:

```sh
./scorekeeper --listen :8080 --lan-qr
```

`--lan-qr` prints a scannable QR for the LAN address, which is the whole setup
for a game night on a travel router. Open the address, press **Create a room**,
and read the four-character code out loud.

**Container.**

```sh
mkdir -p data && sudo chown 65532 data
docker run -d --name scorekeeper -p 8080:8080 -v "$PWD/data:/data" \
  ghcr.io/codatory/scorekeeper:latest
```

The container runs as uid 65532, so the mounted directory has to be writable by
it. `/api/health` answers without authentication and is a fine container health
check.

**From source** — needs [mise](https://mise.jdx.dev) for the pinned Go toolchain,
plus bun:

```sh
make build && ./bin/scorekeeper --listen :8080
```

## What you get

Nineteen templates, each a composition of reusable game elements over six engine
kinds, so the setup form is rendered from data rather than a per-game screen:

| Template | Engine | |
| --- | --- | --- |
| Custom game | any of the four below | Build it from toggles: scoring mode, teams, dealer, elimination, house rules |
| Oh Hell! | bid & trick | Two-phase rounds, rotating dealer, the Hook rule, four scoring presets |
| Spades | bid & trick | Partnerships bid together; nil is a side bet and ten bags cost 100 |
| Round Ledger | round ledger | Players × rounds grid with running totals, a declared round count, win direction and target — Rummy, Scrabble, Golf |
| Team Ledger | round ledger | The same grid for partnerships: score the team, credit the players |
| Hearts | round ledger | Lowest total wins; one-tap shoot the moon; ends when anyone reaches the threshold |
| Euchre | round ledger | A march is 2, a loner 4, being euchred gives them 2; first to 10 |
| Yahtzee | round ledger | Thirteen named categories, +35 for 63 or more in the upper section |
| Commander | live counter | Life taps plus commander and poison counters |
| Life Counter | live counter | Any HP game: start value, quick-tap amounts, a floor and a death threshold |
| Boss Pool | live counter | One shared counter the whole table hits; everybody wins when it dies |
| Race to Target | live counter | Count up; the first seat to reach the target wins |
| Poker | bank | Buy-ins, blinds, pots. Side pots and the odd chip are derived; settlement ends the night |
| Board-game Bank | bank | Monopoly-style transfers, negative stacks allowed, no pot |
| Chess Clock | round ledger | Two seats, one running clock; a press passes the turn and adds the increment |
| Cribbage | live counter | The pegging board to 121, skunk and double-skunk lines, the crib rotating with the deal |
| Wingspan | category tally | End-of-game sheet: food, eggs, birds and one column per round bonus |
| 7 Wonders | category tally | Science, guilds, military, wonders, gold; per-age conflict entry |
| Freeform | freeform | A blank grid; name the rounds, tap in the numbers |

Across every game:

- **This phone's own settings.** Large targets, a haptic tick per tap and the
  clock buzzer, under **Table** in the room nav. They are per device, not per
  room: muting or enlarging your phone changes nobody else's table. Haptics stay
  off if the device asks for reduced motion. The TV and the table phone both hold
  a screen wake lock, re-taken when the tab comes back.
- **Tournaments over the night.** Single or double elimination, or swiss pairings
  that avoid a rematch where one can be avoided. The declaration and the results
  are events; the draw — seedings, byes, advancement, the losers bracket, the
  grand-final reset — is derived, so every phone shows the same tree.
- **Clocks that survive a restart.** A chess clock or a shared round timer is a
  canonical snapshot, not a ticking value, so a press made offline replays and
  every peer — including the television — renders the same turn. At zero the seat
  flashes and buzzes once, unless the phone is muted; reduced-motion switches the
  flash off. The first-player picker emits its result as an event, so nobody
  rolls locally and disagrees.
- **Settle up at the end of the night.** A bank game derives who pays whom from
  buy-ins against final stacks, on the table, on the television and in the recap.
  Side pots, the odd chip and the chip breakdown are derived too — no balance is
  ever stored as truth, so two offline phones converge on the same arithmetic.
- **Presets that belong to the room.** Save a configuration under a name and
  every phone at the table sees it; export the lot as JSON and import it into
  next week's room. A starter pack ships as data — Hearts, Golf, Rummy, Scrabble,
  Farkle, Phase 10, Skip-Bo, Uno, Mexican Train, Qwirkle, Wingspan, 7 Wonders —
  and Hearts and Wingspan score identically to the built-in templates.
- **An editable seat order.** The setup form numbers the seats and moves them;
  that order is the dealing order, and the dealer chip passes over a seat the
  game has already eliminated.
- **An evening ledger** that survives switching games — wins, losses, draws and
  games played carry over from Oh Hell into Commander. A team game credits the
  individuals who won, and the recap also lists the partnerships by who sat
  together, so rotating partners stays honest.
- **Undo** as a compensating event rather than a deleted one, 25 deep, so the log
  stays append-only and the correction wins.
- **Offline play.** Scores are applied optimistically, queued in an IndexedDB
  outbox and flushed when the socket returns, with coalescing so a burst of taps
  becomes one frame. A table can also be played with no server at all and
  promoted to a live room later.
- **A 10-foot view** at `/tv/CODE` with a standings ticker and a corner QR, plus a
  shareable **Night Recap** at `/CODE/recap`.
- **An installable PWA** that precaches the app shell, so the second and
  four-hundredth game night loads without a network.

Routes: `/` (create or join), `/:CODE` (the table), `/tv/:CODE` (read-only),
`/:CODE/recap`.

## Configuration

| Flag | Default | |
| --- | --- | --- |
| `--listen` | `:8080` | address to serve |
| `--db-path` | `./scorekeeper.db` | the single bbolt file |
| `--room-ttl` | `18h` | evict rooms idle longer than this |
| `--max-rooms` | `500` | evict least-recently-used rooms beyond this |
| `--max-peers` | `32` | live sockets per room |
| `--allow-origin` | loopback | extra WebSocket origin patterns, comma separated |
| `--lan-qr` | off | print a scannable LAN QR on startup |
| `--verbose` | off | debug logging |

HTTP surface: `POST /api/rooms` creates a room, `GET /ws?room=CODE` is the
WebSocket, `GET /api/health` reports liveness, and everything else falls through
to the SPA.

**There is no authentication.** Rooms are unlisted four-character codes and the
guardrails above bound memory and disk, but anyone who can reach the port can
join a room if they have the code. Put it behind Caddy or a reverse proxy for
public use, and keep it on the LAN if that is all you need.

The join gate adds one layer on its own: an address that keeps guessing at
rooms that do not exist must solve a hashcash challenge before the server
answers it at all, while a correct code always joins untouched. That is a tax
on enumeration, not an authentication boundary. `X-Forwarded-For` is trusted
only from loopback peers, and only its rightmost entry, so a reverse proxy on
the same host can pass the real client address through without letting LAN
clients spoof their own.

## How it works

```
cmd/scorekeeper      flags, lifecycle, graceful shutdown
internal/domain      canonical state + the reducer (Go)
internal/protocol    the JSON frames and their validation
internal/room        one room: state, sequence, tail, hub, guardrails
internal/store       bbolt: snapshot + uncompacted tail + meta
internal/server      HTTP, WebSocket, embedded SPA
web/src/domain       the same reducer (TypeScript) + room-scope selectors
web/src/elements     the game elements: config, derived rules, setup options
web/src/sync         offline client: IndexedDB, outbox, coalescing, backoff
web/src/components/elements
                     the widgets each element renders, phone and TV
web/src/{pages,components,templates}
```

State is an append-only log of events folded into a `RoomState`. The server
assigns canonical sequence numbers; clients stamp ULID event ids, which are also
the last-write-wins tie-breaker, so a tap flushed late from an offline outbox
cannot resurrect a value a newer tap already replaced.

A joining client sends its watermark and is answered with a snapshot plus the
event tail above it, then receives broadcasts as they happen. Rooms compact on a
lifecycle boundary, after 15 idle seconds, or every 50 events, so a fast joiner
gets one small snapshot instead of a replay of the night.

**The reducer exists twice** — `internal/domain/reduce.go` and
`web/src/domain/reduce.ts` — because the browser must fold the same events
optimistically while offline. Both are held to byte-identical output by the
shared fixture corpus in `testdata/fixtures`, which both test suites read. Any
behavioural change has to land in both files in the same commit.

Game-specific rules (running totals, round points, the Hook, standings,
elimination) are derived in TypeScript only and never stored, which is what keeps
the Go reducer small enough to trust. They live in `web/src/elements`, one module
per element, and a template is a composition of them: the setup form, the phone
board and the television are assembled from the same declared list, so the table
and the wall cannot disagree. The reducer still routes score writes by engine,
and a game whose template is not in this build's catalog falls back to its
engine's element set.

## Development

```sh
make test        # go test ./... and vitest
make test-go     # Go only
make test-web    # vitest only
make typecheck   # tsc --noEmit over the frontend
make vet         # gofmt check + go vet
make e2e         # build, then drive the binary with two phones, a TV and a restart
make run         # build and serve on :8080
```

`make e2e` is the interesting one: it starts the compiled binary, scores Oh Hell
across two phones and a television, enters taps with the server stopped,
restarts the process, walks the join gate with wrong room codes, and checks
every peer converges with nothing lost.

## Releases and CI

`ci.yml` runs the Go suite, the frontend suite, the typecheck and the e2e on
every push and pull request, and builds the image without pushing it.

Publishing is tag-driven:

```sh
git tag v0.1.0 && git push origin v0.1.0
```

That builds `linux/amd64` and `linux/arm64` binaries, attaches them with a
`checksums.txt` to a GitHub Release, and pushes a multi-architecture image to
`ghcr.io/codatory/scorekeeper` tagged with the version and `latest`.

The tag is also the stamp the app shows: the server writes it into the shell it
serves, so the front door names the build from the first paint, and
`/api/health` reports it as `version` for anything that would rather ask. A
build outside a git tree reports `dev`, and one built from uncommitted work
reports `-dirty`.

The two also reconcile each other. A service worker can answer with a shell
precached before a deploy, which is exactly when the number on screen is wrong,
so the front door compares its own stamp against the running server's and, when
they disagree, offers the reload that picks up the new build. It asks rather
than reloads: a phone at the table is not yanked mid-round.

## Explicit non-goals

No user accounts or login, no external database or CGO dependency, no WebRTC
peer-to-peer mesh, no protobuf codegen, no native apps, no long-term history
across separate nights.
