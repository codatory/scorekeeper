# Project Specification: Ephemeral Game-Night Scoreboard

> **Instructions for AI Coding Agent:**
> You are tasked with building an offline-first, real-time game-night scoreboard web application backed by a single-binary Go server. Read this entire specification before writing code. Follow the architecture, wire protocol, and milestones strictly. Prioritize simplicity, determinism, resilience on flaky/high-latency networks (such as cruise ships and remote cabins), and zero-dependency operational simplicity.

## 1. Project Overview & Target Environments

This application allows groups of players to track scores across multiple tabletop, card, and board games over the course of an evening—maintaining a running evening Win/Loss ledger even when switching games—without requiring user accounts, external database servers, or permanent cloud storage.

### Key Target Environments

1. **Standard Internet / Home Wi-Fi:** Hosted on a single $4–$6/month VPS behind Caddy (automatic HTTPS).

2. **Cruise Ships & Remote Cabins (High-Latency / Unreliable Networks):**

   * Must function **100% offline** once the PWA is cached. All taps apply optimistically to the local UI immediately, queue in an IndexedDB outbox, and flush transparently over WebSocket when connectivity returns.

   * High RTT (500ms–2000ms) or brief Wi-Fi drops must never block score entry or trigger alarming error dialogs.

3. **Local-Only LAN Mode:** Running the exact same compiled binary on a laptop or Raspberry Pi connected to a travel router (`./scorekeeper --listen :8080 --lan-qr`) for zero-internet game nights with instant local WebSocket sync.

### Explicit Non-Goals

* No external database servers or CGO dependencies (uses embedded single-file `bbolt`).

* No WebRTC peer-to-peer meshes (plain WebSockets + IndexedDB outbox + `--lan-qr` cover all target environments with far less fragility).

* No Protobuf or binary schema codegen (UTF-8 JSON with WebSocket `permessage-deflate` compression provides compact frames without toolchain overhead).

* No user accounts, login flows, host PINs, or long-term historical persistence across different nights.

* No native mobile apps (delivered exclusively as an installable PWA).

## 2. Technology Stack & Repository Structure

### Backend (Single Binary)

* **Language:** Go 1.22+ (pure Go, `CGO_ENABLED=0`)

* **WebSockets:** `github.com/coder/websocket` (context-aware, minimal dependencies, with `permessage-deflate` enabled)

* **Static Assets:** Embedded directly into the Go binary via Go `embed.FS` (serves the built frontend `dist/` folder).

* **Storage:** Embedded single-file **`go.etcd.io/bbolt`** KV store (`--db-path`, defaulting to `./scorekeeper.db`).

### Frontend (Offline-First PWA)

* **Framework:** React 18+ with TypeScript and Vite

* **Styling:** Tailwind CSS (mobile-first, tactile tabletop/card-game aesthetic; see Section 8.1)

* **PWA / Offline:** `vite-plugin-pwa` (Workbox precaching all app shell assets and game templates)

* **Local Persistence:** IndexedDB (using `idb` or `idb-keyval`)

* **IDs:** ULID (`ulid`) for globally unique, time-ordered `event_id`s

* **QR Codes:** Lightweight client-side SVG QR generator (e.g., `qrcode`)

### Recommended Repository Layout

```
/
├── cmd/scorekeeper/main.go        # CLI flags, HTTP server, graceful shutdown, --lan-qr
├── internal/
│   ├── domain/                    # Canonical RoomState, ScoreEvent, and Go reducer
│   ├── store/                     # bbolt persistence (rooms, snapshots, events, compaction)
│   ├── room/                      # Room manager, WS hub, snapshot+compaction triggers, TTL sweeper
│   ├── server/                    # HTTP router, embed.FS SPA fallback, WS upgrade, rate limits
│   └── protocol/                  # JSON wire message structs and validation
├── web/
│   ├── src/
│   │   ├── domain/                # Types, canonical TS reducer, derived selectors (Oh Hell, totals)
│   │   ├── templates/             # Declarative JSON/TS game templates
│   │   ├── sync/                  # SyncClient (WebSocket + IndexedDB snapshot/outbox + coalescing)
│   │   ├── components/            # Scoreboard views (Round Ledger, Bid & Trick, Live Counter, Tally)
│   │   ├── pages/                 # Home/Join, Active Room, TV Display (/tv/:code), Night Recap
│   │   └── main.tsx
│   ├── public/
│   └── vite.config.ts
├── Makefile                       # Builds web/dist then compiles single Go binary
└── SPEC.md

```

## 3. System Architecture & Synchronization Model

### 3.1 Optimistic Local-First + Debounced WebSocket Hub

* **Client (0ms Optimistic UI + 200ms Outbox Coalescing):** Every user action generates a `ScoreEvent` with a client-generated ULID (`event_id`) and `seq: 0`, applying immediately to the local UI and saving to the IndexedDB outbox. To avoid WebSocket frame spam during rapid taps (e.g., `live_counter` `+1/-1` bursts or stepping through bids), `SyncClient` buffers unsent outbox events before transmitting:

  * **Debounce & Max-Wait:** Flush buffered events in a single `EVENTS` WebSocket frame after **`200ms` of inactivity**, with a **`500ms` max-wait cap** so sustained tapping still streams smoothly to the TV display.

  * **Event Coalescing (Before Send):** While events sit unsent in the outbox buffer:
    * Consecutive `SCORE_DELTA` events targeting the same `(game_id, player_id, round, track)` merge into one event by summing `delta` (if the summed `delta === 0`, drop the event entirely).
    * Consecutive `SCORE_SET` or `ROUND_FIELD_SET` events targeting the same cell collapse to the latest value.
    * Lifecycle/structural events (`GAME_STARTED`, `GAME_FINISHED`, `ROUND_STATE_SET`, `PLAYER_UPSERT`) act as coalescing barriers and trigger an immediate flush so ordering is strictly preserved.

* **Server:** Assigns each unseen `event_id` a canonical monotonic `seq`, persists it to `bbolt`, applies it to the room's in-memory canonical state, and broadcasts it to all connected clients in the room.

* **Deduplication:** When the originating client receives its own event echoed back with a canonical `seq`, it removes that `event_id` from its IndexedDB outbox and updates its local `last_seq` watermark without double-applying the mutation.

### 3.2 Server-Side Snapshots & Integrated Log Compaction

Because the server is the sole sync hub, **the server computes snapshots directly in Go**—clients never upload state snapshots back to the server.

To keep the Go reducer tiny (~100 lines) and avoid duplicating game-specific formulas across Go and TypeScript, state is split cleanly:

* **Canonical State (Reduced in both Go and TypeScript):** Pure raw data—roster, evening Win/Loss ledger, completed game summaries, active game metadata, raw round entries (`scores`, `bids`, `tricks`), live counters, and category values.

* **Derived View State (Computed in TypeScript only):** Running totals, *Oh Hell* calculated round points, Hook rule validation, and current leader.

**Snapshot & Compaction Triggers:**
Whenever a room has uncompacted events (`events_since_snap > 0`), the server compacts automatically on **any** of these triggers:

1. **Idle Debounce:** `15 seconds` after the last received event.

2. **Event Count Cap:** `50 events` since the last snapshot.

3. **Lifecycle Boundary:** Immediately upon ingesting `GAME_STARTED` or `GAME_FINISHED`.

**Compaction Flow:**

1. The server already maintains the up-to-date canonical `RoomState` in memory as events arrive (or folds uncompacted events onto the current snapshot).

2. In a single atomic `bbolt` write transaction, the server writes the updated `snapshot` at `snap_seq = current_seq`, updates `meta.snap_seq`, and **deletes all events with `seq <= snap_seq`** from both `bbolt` and RAM.

3. Any new phone or TV joining the room receives a single `SNAPSHOT` frame plus only the handful of trailing `EVENTS` (if any) since `snap_seq`.

### 3.3 `bbolt` Storage Layout

`bbolt` is enabled by default (`--db-path=./scorekeeper.db`). On server startup, all non-expired rooms are loaded into RAM and any expired room buckets are deleted. Server restarts and deploys are completely seamless for both phones and TVs.

```
rooms/                         # Top-level bucket
  └── <room_code>/             # Sub-bucket per active room
        ├── meta               # Key: JSON { room_code, created_at, last_activity_at, next_seq, snap_seq }
        ├── snapshot           # Key: JSON RoomState (latest compacted state)
        └── events/            # Sub-bucket: uncompacted tail events (seq > snap_seq)
              └── <uint64-be>  # Key: 8-byte big-endian seq -> Value: JSON ScoreEvent

```

## 4. Domain Model & Append-Only Event Log

### 4.1 Two-Tier Session Hierarchy

Every room manages two nested scopes so the evening Win/Loss record survives switching between different games:

1. **Session (The Evening):**

   * `room_code`: 4-character Crockford Base32 code (excludes `I, L, O, U` for readability).

   * `roster`: `Record<PlayerId, { id, name, color, active }>` (players can join late or sit out a game without losing their evening record).

   * `evening_ledger`: Per-player stats across completed games (`wins`, `losses`, `draws`, `games_played`).

   * `completed_games`: Array of compact summaries (`game_id`, `template_id`, `title`, `winners[]`, `final_scores`, `finished_at`).

2. **Active Game (Current Match):**

   * `game_id`: ULID for the current match.

   * `template`: Active game template configuration & selected rule options.

   * `participants`: Ordered array of `player_id`s (determines seating/turn/dealer order).

   * `dealer_index`: Index into `participants` for the current round's dealer.

   * `current_round`: 1-based round index.

   * `round_phase`: `"bidding" | "scoring"` (used by `bid_and_trick` games).

   * `rounds`: Structured per-round raw data (`scores`, `bids`, `tricks`, `notes`).

   * `counters`: Live numeric resource tracks per player (for counter-style games).

   * `categories`: Category score matrix per player (for end-of-game tally games).

### 4.2 Event Envelope

All state mutations are immutable events:

```typescript
export interface ScoreEvent {
  event_id: string;        // Client-generated ULID (deduplication key + LWW tie-breaker)
  room_code: string;
  seq: number;             // Canonical server sequence (0 while in local offline outbox)
  actor_id: string;        // Originating client_id
  type: EventType;
  payload: Record<string, unknown>;
}
```

### 4.3 Core Event Catalog

| Event Type | Scope | Conflict Strategy | Description |
| :--- | :--- | :--- | :--- |
| `PLAYER_UPSERT` | Session | LWW (`event_id`) | Adds/renames a player, updates color, or toggles `active`. |
| `GAME_STARTED` | Game | LWW (`event_id`) | Starts a new match with `game_id`, `template`, `participants[]`, `options`. |
| `SCORE_DELTA` | Game | **Commutative Sum** | Adds/subtracts `delta` on `(player_id, round, track)`. Safe for simultaneous taps. |
| `SCORE_SET` | Game | LWW (`event_id`) | Overwrites an explicit cell value (manual correction or category tally). |
| `ROUND_FIELD_SET` | Game | LWW (`event_id`) | Sets structured round fields (`field: "bid" | "tricks" | "note"`, `value`). |
| `ROUND_STATE_SET` | Game | LWW (`event_id`) | Advances `current_round`, transitions `round_phase`, or rotates `dealer_index`. |
| `GAME_FINISHED` | Session | LWW (`event_id`) | Archives active game, records `winners[]` and `final_scores`, updates `evening_ledger`. |

### 4.4 Undo via Compensating Events

To keep log compaction simple and avoid tombstone tracking in the reducer, **Undo** is handled locally on the client by maintaining a small in-memory undo stack of recent local actions and emitting a compensating event:

* Undoing a `SCORE_DELTA` (`+5`) emits a new `SCORE_DELTA` (`-5`).

* Undoing a `SCORE_SET` or `ROUND_FIELD_SET` emits a new `SCORE_SET` / `ROUND_FIELD_SET` restoring the previous value.

### 4.5 Deterministic Reducer Contract

* Implement `ApplyEvent(state, event)` identically in Go (`internal/domain`) and TypeScript (`web/src/domain`).

* Keep the canonical reducer strictly limited to raw state updates (numeric additions, field assignments, roster updates, and archiving completed games).

* Verify Go/TS parity with a shared JSON fixture test suite.

* For LWW fields (`SCORE_SET`, `ROUND_FIELD_SET`, `PLAYER_UPSERT`), track the last applied `event_id` per field or apply in canonical `seq` order (breaking ties on unsynced offline events by lexicographical ULID `event_id`).

## 5. Declarative Game Templates & "Oh Hell" Support

Do not hardcode separate screens for every game. Build **4 composable scoring engines** driven by declarative templates, plus a **Custom / Freeform** builder.

### 5.1 Scoring Engines

1. **`round_ledger`**: Players × Rounds grid with running totals, optional round-by-round delta entry, and configurable `win_condition` (`highest`, `lowest`, or `target_score`). Examples: *Rummy, Scrabble, Golf, Hearts, Yahtzee*.

2. **`bid_and_trick` (Wagering + Calculated Scoring)**: Structured multi-phase round engine built specifically for trick-taking/wagering games like **Oh Hell**, *Wizard*, and *Spades*.

3. **`live_counter`**: Oversized tap targets (`+1`, `-1`, `+5`, `-5`) with multiple named tracks per player. Examples: *Magic: The Gathering (Life / Commander / Poison), Star Realms, Munchkin*.

4. **`category_tally`**: End-of-game scoring sheet with named categories and automatic summation. Examples: *7 Wonders, Wingspan, Cascadia, Agricola*.

### 5.2 Detailed Specification: *Oh Hell!* (`bid_and_trick`)

The *Oh Hell* template must be a first-class built-in template supporting the following mechanics cleanly on mobile and TV:

* **Configurable Game Setup Options (at `GAME_STARTED`):**

  * **Round Progression:**

    * `pyramid_up_down`: Cards per round go `1 -> maxCards -> 1` (default `maxCards = Math.min(10, Math.floor(52 / playerCount))`, customizable by user).

    * `pyramid_down_up`: `maxCards -> 1 -> maxCards`.

    * `descending`: `maxCards -> 1`.

    * `custom`: Freeform manual card count per round.

  * **Scoring Formula Preset:**

    * `classic_10_plus_bid` (Default): If `tricks === bid`, score = `10 + bid`; else `0`.

    * `classic_10_plus_2x_bid`: If `tricks === bid`, score = `10 + (2 * bid)`; else `0`.

    * `squared_bid`: If `tricks === bid`, score = `10 + (bid * bid)`; else `0`.

    * `penalty_for_miss`: If `tricks === bid`, score = `10 + bid`; else `-Math.abs(bid - tricks)`.

    * `zero_bid_bonus`: Optional toggle (e.g., making a `0` bid awards `5` or `10` points).

  * **The Hook ("Screw the Dealer") Toggle:** Enabled by default.

* **Two-Phase Round UX:**

  1. **Phase 1 — Bidding / Wagering:**

     * Displays current round number, **cards dealt this round**, and highlights the current **Dealer** (auto-rotates each round).

     * Each player's bid is entered via quick numeric stepper/buttons (`0..cardsDealt`) emitting `ROUND_FIELD_SET { field: "bid", value }`.

     * Displays live **"Total Bids vs. Cards Dealt"** badge (e.g., `Bids: 5 / 7`).

     * **Hook Validation:** When only the dealer has not bid yet (or all bids are entered) and `sum(bids) === cardsDealt` with Hook enabled, highlight the dealer's forbidden bid number (e.g., *"Dealer cannot bid 2"*), while still allowing an override toggle if house rules waive it.

  2. **Phase 2 — Tricks Taken & Auto-Calculation:**

     * Players enter actual `tricks` won (`ROUND_FIELD_SET { field: "tricks", value }`).

     * Displays a live checksum badge verifying `sum(tricks) === cardsDealt` (warns if mismatched before advancing to the next round).

     * Automatically calculates and displays each player's round score in the frontend selector (with visual made/missed indicator, e.g., green check for exact bid, muted red `X` for miss) and updates the running game total.

     * On the TV view, show a compact table of `Player | Bid | Tricks | Round +/- | Total` for the active round, plus round history.

## 6. Wire Protocol Specification

Endpoint: `GET /ws?room=<CODE>` (upgrades to WebSocket).

* **Encoding & Compression:** All messages are UTF-8 JSON objects with an `"op"` discriminator. The server MUST enable WebSocket **`permessage-deflate`** compression (`websocket.CompressionNoContextTakeover` in `coder/websocket`, with a `CompressionThreshold` of ~512 bytes) so batched `EVENTS` and `SNAPSHOT` frames compress cleanly into minimal TCP packets without high per-connection memory overhead.

### Client -> Server Frames

```json
// 1. Handshake (sent immediately on WebSocket open)
{
  "op": "HELLO",
  "room_code": "K7M9",
  "client_id": "cli_01J...",
  "mode": "player",          // "player" | "tv"
  "last_seq": 142            // 0 if new joiner
}

// 2. Append one or more events (batched/coalesced live or flushed from offline outbox)
{ "op": "EVENTS", "events": [ /* ScoreEvent[] */ ] }
```

### Server -> Client Frames

```json
// 1. Connection accepted
{ "op": "WELCOME", "current_seq": 158 }

// 2. Fast-join snapshot hydration (sent if last_seq == 0 or last_seq < snap_seq)
{ "op": "SNAPSHOT", "snap_seq": 150, "state": { /* Canonical RoomState */ } }

// 3. Trailing catch-up or live broadcast events
{ "op": "EVENTS", "events": [ /* ScoreEvent[] */ ] }

// 4. Error notification
{ "op": "ERROR", "code": "ROOM_NOT_FOUND", "message": "Room does not exist." }
```

### Handshake Catch-Up Rules

* If `last_seq == 0` or `last_seq < room.snap_seq`: Server sends `WELCOME`, then `SNAPSHOT` (`snap_seq`), then `EVENTS` for `seq > snap_seq`.

* If `last_seq >= room.snap_seq`: Server skips `SNAPSHOT` and sends `WELCOME` followed only by `EVENTS` for `seq > last_seq`.

* If `mode == "tv"`: Server treats the connection as read-only and rejects any `EVENTS` frames from it.

### HTTP REST Endpoints (Minimal)

* `POST /api/rooms` -> Allocates a unique 4-character Crockford Base32 room code, initializes the room in `bbolt`, and returns `{ "room_code": "K7M9" }`.

* `GET /api/health` -> Returns `{ "status": "ok", "active_rooms": N }`.

* `GET /*` -> Serves embedded PWA static files with SPA fallback to `index.html`.

## 7. Server Guardrails & Ephemeral Lifecycle

Protect the single VPS from memory and disk exhaustion without requiring auth:

* **Idle Room TTL:** Evict rooms idle for `18 hours` (configurable via `--room-ttl=18h`), swept every 10 minutes. Eviction removes the room from RAM and deletes its bucket from `bbolt`.

* **Max Active Rooms:** `500` (evict least-recently-used from RAM and `bbolt` if exceeded).

* **Max Peers per Room:** `32`.

* **Max Frame Size:** `64 KB`.

* **Rate Limiting:** Per-IP token bucket limiting room creation (`POST /api/rooms`) to `10 / hour / IP`.

* **CLI Flags:**

  * `--listen` (default `:8080`)

  * `--room-ttl` (default `18h`)

  * `--db-path` (default `./scorekeeper.db`)

  * `--lan-qr` (detects local LAN IPv4 address and prints a scannable ASCII QR code to stdout on startup)

## 8. UI / UX Requirements

### 8.1 Visual Aesthetic & Design Language

Design the UI to feel like a **warm, tactile tabletop and card-game scorepad**, inspired by printed score sheets, linen playing cards, wooden game tables, and baize card-table felt.

* **Explicit Anti-Patterns (DO NOT USE):**
  * **No AI synthwave / cyberpunk / generic dark-SaaS styling:** Do not use neon purples, magentas, electric cyans, glowing drop shadows, multi-stop futuristic gradients, heavy glassmorphism (`backdrop-blur`), or pitch-black (`#000000`) backgrounds.

* **Two Built-In Tabletop Themes (with a simple toggle):**
  1. **Scorepad Light (Default for Mobile):** Warm cream/linen paper background (`#FBF8F1`), crisp ivory card surfaces (`#FFFFFF`), deep espresso/charcoal ink text (`#1E1B18`), muted warm stone rules/borders (`#DDD5C7`), classic card-table green (`#1F5E3B`) for primary actions and made bids, playing-card crimson (`#B83227`) for negative deltas/missed bids, and warm brass/ochre (`#B87D1E`) for dealer buttons and leader highlights.
  2. **Card Table Felt (Default for `/tv/:roomCode`, optional on Mobile):** Deep forest baize green (`#132A1E`) or warm walnut-charcoal (`#1D1A17`) background, matte elevated card surfaces (`#1C3B2B` / `#282420`), warm ivory typography (`#F7F3E9`), muted brass gold accents (`#E0A83B`), and subtle hairline borders (`#2D523E`).

* **Player Colors:** Use a curated palette of rich, print-friendly tabletop tokens (e.g., burgundy, navy, forest, ochre, terracotta, slate, plum, teal) that maintain strong contrast on both Scorepad Light and Card Table Felt—never neon.

* **Typography & Tactile Details:**
  * Use **`tabular-nums`** (`font-variant-numeric: tabular-nums`) on all scores, bids, round columns, and ledgers so numbers align vertically like a paper scorepad.
  * Pair a clean, legible sans-serif (for scores, buttons, and grids) with a classic editorial serif for game titles, headers, and the Night Recap card.
  * Use crisp 1px ruled lines for round ledgers, soft neutral card elevation (no colored glow), and tactile physical metaphors where helpful (e.g., a circular brass "D" dealer chip badge for *Oh Hell*, subtle suit accents `♠ ♥ ♦ ♣` in card-game headers).

### 8.2 Mobile-First Tabletop Ergonomics

* **Connection Status Pill:** Subtle, non-blocking pill in the header indicating sync state:

  * `Local Only` (solo/offline mode, with a "Share / Go Live" button to create a room and upload current state)

  * `Synced` (WebSocket connected and outbox empty)

  * `Reconnecting...` (backoff active)

  * `Offline (N queued)` (changes saved safely to IndexedDB; auto-flushes on reconnect)

* **Screen Wake Lock:** Request `navigator.wakeLock.request('screen')` while an active scoreboard is open (with graceful fallback if unsupported).

* **Oversized Touch Targets:** Minimum `44x44px` tap targets for `+1/-1`, bid selection, and round navigation.

* **Undo Bar:** Quick one-tap Undo button that emits a compensating event for the most recent local action.

* **Easy Join:** Share modal showing the 4-character Room Code, scannable QR code, and a one-tap copy link for both Player mode (`/:code`) and TV mode (`/tv/:code`).

### 8.3 Big-Screen TV Display (`/tv/:roomCode`)

* **Read-Only WebSocket View:** Connects with `mode: "tv"` for maximum compatibility with smart TV browsers and Chromecast.

* **10-Foot Layout:** Defaults to the **Card Table Felt** theme for comfortable viewing in a dim living room. Large, high-contrast typography, automatic font/column scaling for 2–12 players, subtle CSS highlight transitions when a score changes, active dealer/turn badge, and a compact corner QR code + room code.

* **Evening Standings Ticker:** Displays the running evening Win/Loss summary in a footer or sidebar without cluttering the active game.

* **Google Cast Readiness:** Structure `/tv/:roomCode` cleanly so it works standalone in any TV browser, via tab-casting/AirPlay, or wrapped inside a Google Cast Custom Web Receiver HTML shell.

### 8.4 End-of-Night Recap (Screenshot View)

* Dedicated **"Night Recap"** view accessible from the room menu.

* Styled like a crisp printed commemorative score card, sized to fit comfortably in a single native mobile screenshot:

  * Date & Room Name/Code

  * Final Evening Standings (Wins / Losses / Games Played, podium highlights)

  * Compact timeline of every game played that night with its winner and top score.

## 9. Implementation Milestones & Verification Plan

Implement the project in the following order, verifying each milestone before proceeding:

### Milestone 1: Canonical Domain Engine & Templates (`web/src/domain`, `internal/domain`, `web/src/templates`)

* Implement `RoomState`, `ScoreEvent`, and `ApplyEvent` identically in Go and TypeScript.

* Implement built-in templates and TypeScript derived selectors: **Oh Hell** (pyramid progression, Hook rule validator, scoring formula presets), **Generic Round Ledger**, **Live Counter (MTG)**, **Category Tally (7 Wonders / Wingspan)**, and **Freeform**.

* **Unit Tests (Vitest + `go test`):**

  * Shared JSON fixture parity test verifying Go and TypeScript reducers produce identical canonical `RoomState` output.

  * Commutative `SCORE_DELTA` convergence and ULID LWW tie-breaking.

  * *Oh Hell* scoring calculations across all presets, card-count pyramids, dealer rotation, and Hook rule enforcement.

  * Switching games mid-session preserves and increments `evening_ledger` accurately.

### Milestone 2: Single-Binary Go Server (`cmd/`, `internal/`)

* Implement `bbolt` store (`internal/store`), Room Manager, WebSocket hub (with `permessage-deflate` enabled), server-side snapshot + log compaction triggers (15s idle, 50 events, `GAME_STARTED`/`GAME_FINISHED`), rate limiter, and TTL sweeper.

* **Go Tests (`go test ./...`):**

  * Fast-join test: new client receives `SNAPSHOT` + only trailing uncompacted `EVENTS`.

  * Snapshot + compaction test: verify that after 50 events or `GAME_FINISHED`, `snapshot` is persisted to `bbolt` and events `<= snap_seq` are deleted from both RAM and `bbolt`.

  * Restart persistence test: write events + snapshot, close DB, open a new `RoomManager` against the same temp file, verify rooms/snapshots/events reload intact and expired rooms are purged on startup.

  * Read-only TV test: verify `mode: "tv"` clients receive updates but cannot append events.

### Milestone 3: Offline-First Sync Client (`web/src/sync`)

* Implement IndexedDB persistence (`snapshot`, `last_seq`, `outbox`).

* Implement `SyncClient`: WebSocket lifecycle with jittered exponential backoff (`500ms–15s`), optimistic local application, **200ms debounce / 500ms max-wait batching and event coalescing**, outbox flushing on reconnect, and `event_id` deduplication.

* **Unit Tests (Vitest):**

  * Verify 5 rapid `+1` `SCORE_DELTA` taps within 200ms coalesce into a single `+5` event frame (and `+1` followed by `-1` drops cleanly).

  * Verify `SCORE_SET` / `ROUND_FIELD_SET` edits on the same cell collapse to the latest value, while lifecycle events (`GAME_FINISHED`, `ROUND_STATE_SET`) flush immediately as barriers.

### Milestone 4: UI, TV Mode, Night Recap & Single-Binary Build

* Build mobile-first views for all 4 scoring engines (giving extra polish to *Oh Hell*'s Bid/Tricks two-phase flow), Player Roster management, `/tv/:roomCode` 10-foot display, and the Night Recap screenshot card, adhering strictly to the tabletop design language in Section 8.1.

* Configure `vite-plugin-pwa` for full offline precaching.

* Wire `Makefile` to build `web/dist` and compile the single self-contained Go binary (`CGO_ENABLED=0`) with `embed.FS`.

* **End-to-End Verification:**

  1. Start binary, open two browser windows (Player A, Player B) and a third in `/tv/:code`.

  2. Play a 3-round game of *Oh Hell*, finish it, verify evening Win/Loss updates and server compaction, then start a *Live Counter* game.

  3. Toggle browser DevTools to **Offline** on Player A, enter 3 scores, restart the Go server binary, bring Player A back online, and verify all clients and the TV converge seamlessly with zero data loss.