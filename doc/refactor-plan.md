# Refactor: templates as compositions of game elements

Companion to `doc/scorekeeper-roadmap.md`. The roadmap sequences new engines;
this records the structural refactor that makes those phases cheap, and the
rules that were implemented along the way.

## What changed and why

Engine knowledge used to be spread across seven places: the canonical types file
held Commander's lethality constants, `domain/derive.ts` held generic views with
Commander-specific defaults inside them, `domain/ohhell.ts` held both Oh Hell's
rules and the generic leader picker, `state/actions.ts` switched on engine to
decide winners and dealer rotation, and the phone boards and television views
were two parallel sets of four screens that each recomputed life, poison and
round points.

Now an **element** is one unit of game behaviour, and a **template** is a
composition of elements. The setup form, the phone board and the television are
all assembled from the same declared list.

The Go reducer, the canonical state shape, the event catalog and all 16 parity
fixtures are **untouched**. Every rule below is derived in TypeScript from the
opaque `config` the reducer already stores.

## The element contract

`web/src/elements/index.ts`:

```ts
interface Element {
  id: string
  options?: readonly TemplateOption[]        // setup form contribution
  defaultsFor?(playerCount): Record<string, unknown>
  minPlayers?: number
  initialPhase?: RoundPhase
  preview?(config, playerCount): string | null
  scores?(game): Record<string, number>      // scoring elements only
}

interface ElementUse {
  id: string
  options?: readonly TemplateOption[]        // omit = the element's own; [] = rule only
  defaults?: Record<string, unknown>         // pinned values, validated like defaultsFor
}
```

Each element module also exports its own config parser, derived selectors and
widgets. The registry holds the setup face; the rule face is imported directly by
its consumers, so nothing is typed as `unknown`.

**Dependency direction is fixed:** `templates → elements → domain`, and
`components → elements`. An element never imports the catalog or the action
builders at runtime. `state/actions.ts` remains the only place an intent becomes
a `ScoreEvent`; elements own rules, actions own events. That is what keeps the
graph acyclic.

**Resolution.** `elementsFor(game)` returns the template's composition, falling
back to `ENGINE_DEFAULTS[game.engine]` when the `template_id` is not in this
build's catalog — an older precached shell joining a newer room, or a snapshot
written by a newer build. Canonical state alone is always enough to interpret a
game. `ENGINE_SCORING` maps each engine to the element that owns its score
writes; a template cannot redirect where a number lands, because the reducer
routes by engine in both languages.

## The registry

| Element | Config keys it owns | Module |
| --- | --- | --- |
| `rounds` | `round_count`, `round_labels`, `delta_entry` | `elements/rounds.ts` |
| `tracks` | `starting_life`, `commander_damage`, `poison`, `tracks`, `initial`, `quick_deltas`, `floor`, `ceiling`, `boss_pool`, `boss_name` | `elements/tracks.ts` |
| `categories` | `categories`, `ages` | `elements/categories.ts` |
| `wagering` | two-phase rounds, bids/tricks, checksums, team standings and bags | `elements/wagering.ts` |
| `progression` | `round_progression`, `max_cards`, `card_counts`, `fixed_rounds` | `elements/progression.ts` |
| `formula` | `scoring_preset` (four Oh Hell presets, plus Spades for partnerships) | `elements/formula.ts` |
| `zero_bid` | `zero_bid_bonus` | `elements/formula.ts` |
| `hook` | `hook` | `elements/hook.ts` |
| `dealer` | interprets canonical `dealer_index` | `elements/dealer.ts` |
| `teams` | `teams` (id, name, colour, members) | `elements/teams.ts` |
| `bank` | `bank_mode`, blinds, ante, `denominations`, `allow_negative`, `starting_stack` | `elements/bank.ts` |
| `timer` | `chess_clock`, `turn_seconds`, `increment_seconds`, `round_seconds` | `elements/timer.ts` |
| `cribbage` | `target`, `skunk`, `double_skunk`, `entry_mode` | `elements/cribbage.ts` |
| `euchre` | `euchre_scoring` | `elements/euchre.ts` |
| `win` | `win_condition`, `target_score`, `game_over_at` | `elements/win.ts` |
| `elimination` | `all_eliminated`, `death_threshold`, `death_direction`, `thresholds`, `eliminate_at`, `eliminate_direction` | `elements/elimination.ts` |
| `moon` | `queen_of_spades`, `shoot_the_moon` | `elements/moon.ts` |
| `upper_bonus` | `bonus_above_63` | `elements/upperBonus.ts` |

`formula` and `zero_bid` are separate because they are independent house rules
and the form offers them on either side of the Hook toggle. `rounds` is composed
into Wingspan (a tally) purely to parameterize its per-round bonus columns —
round structure is not the exclusive property of one engine.

Room-scope selectors (`eveningStandings`, `nightRecap`) stay in
`domain/derive.ts`: they outlive any match and read no game config.

## The compositions

| Template | Engine | Elements |
| --- | --- | --- |
| Custom game | any of the four | derived from its config by `genericUses` |
| Oh Hell! | `bid_and_trick` | wagering, progression, formula, hook, zero_bid, dealer, win |
| Spades | `bid_and_trick` | wagering, progression, formula, teams, dealer, win |
| Round Ledger | `round_ledger` | win, rounds |
| Team Ledger | `round_ledger` | teams, win, rounds |
| Hearts | `round_ledger` | moon, win, rounds |
| Euchre | `round_ledger` | teams, euchre, win, rounds, dealer |
| Yahtzee | `round_ledger` | rounds, upper_bonus, win |
| Commander | `live_counter` | tracks, elimination, win |
| Life Counter | `live_counter` | tracks, elimination, win |
| Boss Pool | `live_counter` | tracks, elimination, win |
| Race to Target | `live_counter` | tracks, elimination, win |
| Poker | `bank` | bank, dealer, win |
| Board-game Bank | `bank` | bank, win |
| Chess Clock | `round_ledger` | timer, win, rounds |
| Cribbage | `live_counter` | tracks, cribbage, dealer, win |
| Wingspan | `category_tally` | categories, rounds, win |
| 7 Wonders | `category_tally` | categories, win |
| Freeform | `freeform` | rounds, win |

`{ id: 'win', options: [] }` composes the ranking rule without showing a win
condition the game has no choice about.

## The widget layer

`web/src/components/elements/` holds one widget module per element, each with a
phone and a TV skin over the same derived view:

- `ScoreTable.tsx` — players × columns × total, both skins (ledger phone/TV,
  category TV). Replaces the old `TvScoreTable` and the ledger's own table.
- `Rounds.tsx` — ledger columns/rows and `LedgerTv`.
- `Categories.tsx` — `CategorySheet` (phone, categories down the side) and
  `CategoryTv` (players down the side).
- `Tracks.tsx` — `TrackTile` and `TracksTv`; "out" comes from the elimination
  element, not recomputed per view.
- `Wagering.tsx` — `useWageringView`, `DealerBadge`, `PhaseTabs`,
  `ChecksumBadge`, `HookNotice`, `BidTrickRound` (owns the sheet and the armed
  Hook warning), `RoundNav`, `StandingsPanel`, `RoundHistory`, `BidTrickTable`,
  `WageringTv`.
- `Win.tsx` — `WinHint`, `LeaderChip`, `GameOverBanner`.
- `UpperBonus.tsx` — who earned the +35, or why it is not running.

`components/tv.tsx` holds the TV primitives (`TvPlayer`, `Flash`, `sizeFor`,
`columnsFor`); `components/roster.ts` holds `rosterName`/`rosterColor`. The four
boards in `components/engines/` are now 56–84 line shells (from 116–414), and
`pages/Tv.tsx` is a 138 line page shell (from 421). `EngineView` and `TvBoard`
keep their engine switch — the engine is canonical — but hold no rules.

`OhHellBoard` became `WageringBoard`, and `OhHellTv` became `WageringTv`: the
machinery is the wagering engine's, not one game's.

## Rules implemented in this pass

Seven setup options were declared, rendered and stored but read by nothing.
Each is now consumed by the element that owns it. All are derived or config-level:
no new event types, no canonical state change, no fixture migration.

- **`round_count`** — a declared count shows the whole sheet from the start
  (Yahtzee's 13 columns). Rounds outside it are still listed: a score already
  entered is never hidden by a config. `Add round` stops at the count. 0 means
  play it by ear, as before.
- **`round_labels`** — comma-separated column labels, blank falls back to the
  round number. The canonical column key stays the round number; labels are
  display only. Yahtzee names its thirteen categories by default.
- **`game_over_at`** — derived threshold detection raises a banner naming who
  reached it. **No event is emitted automatically**: finishing stays an explicit
  tap, so two offline phones can never race to credit the evening ledger twice.
  Reaching the threshold ends play; it does not pick the winner (in Hearts the
  player who crossed it is the one who lost).
- **`queen_of_spades` / `shoot_the_moon`** — the queen joins the round entry's
  quick jumps, and a made moon is one tap writing `−(13 + queen_of_spades)` for
  the shooter, everybody else untouched. This is the convention the template
  blurb already documented. The write goes through the existing `setCell` /
  `bumpCell` path, so undo is the normal compensating event.
- **`bonus_above_63`** — rounds 1–6 are the upper section; at 63 or more the
  derived total adds 35 and a chip names who earned it. Off unless the template
  explicitly turned it on, so no other ledger inherits a bonus. When the sheet
  declares fewer than six rounds it reports the reason in plain language instead
  of silently computing nothing.
- **`ages`** — the military category's entry sheet offers one conflict token per
  age (`+(2i−1)`, rendered both ways, so ±1/±3/±5 for three ages). The cell still
  holds the net military sum.
- **Wingspan's `round_count`** — expands `end_round` into `end_round_1…N` in the
  derived category list. The stored config and canonical state are unchanged, and
  a bonus recorded under the old single `end_round` key still shows.

**Hearts bug fixed.** Hearts declared no `win_condition`, so `roundLedgerView`
fell back to `'highest'` and crowned the *highest* total, contradicting its own
blurb and the README. The composition now pins `win_condition: 'lowest'` and
exposes the select. This changes Hearts' leader, its `gameResult` winners and the
evening ledger it credits.

### Deliberate golden changes

`web/src/domain/__tests__/characterization.golden.json` was captured from the
pre-refactor implementation (8 templates × 3 seat counts, driven through the real
reducer with a fixed event script). Steps 1–4 reproduced it byte-for-byte. Step 5
regenerated it, and the diff was inspected: Oh Hell, Commander and 7 Wonders are
**unchanged**; Round Ledger and Freeform gain only the new `bonus`/`bonus_note`
view fields (zero/null); Hearts, Yahtzee and Wingspan change exactly as described
above. The category script now taps the categories the derived sheet shows, which
is what the UI writes.

## The Phase 0/1 pass (counter parameters and seat order)

Still no canonical change: `git diff --stat internal/ testdata/` is empty, and the
golden gained 1091 lines and lost none — the eight original templates reproduce
byte-for-byte.

- **Seat order** is the `participants` array a game starts with. The setup form
  numbers the seats and moves them; only explicit moves are stored, so a player
  added while the form is open takes the next free seat rather than being dropped.
- **`nextDealerIndex(game, skipped)`** passes over eliminated seats and still
  advances when every seat is out (a table with nobody left to deal must not
  spin). `state/actions.ts` supplies the set: `outSeats` for a life game,
  `eliminatedByScore` for a scoring game, and nothing for a composition that never
  asked for elimination.
- **Counter parameters** — `quick_deltas` (bounded to 12 taps of at most 999),
  `floor`/`ceiling`, `death_threshold`/`death_direction`, and `thresholds`
  (`poison>=10, stamina<=0`) for named sub-counters. Bounds are enforced in
  `CounterBoard`, where a tap becomes an event: the reducer keeps summing deltas
  so concurrent offline taps still commute, and a peer's out-of-bounds write
  still folds safely.
- **Poison lethality now requires a declaration** (`poison: true`, or an explicit
  `thresholds` entry). Previously any row carrying a poison track was badged at
  10. No template or fixture declares a poison track without the flag, so nothing
  observable moved; a house rule can now move poison to 15 without forking the
  element.
- **A race is the same threshold read inverted.** `death_direction: 'at_or_above'`
  means reaching the target wins, the badge reads "reached" in brass instead of
  "out" in crimson, and the finish credits whoever got there first.
- **A boss pool seats one table-owned counter** (`table_boss`, named by
  `boss_name`). It is not a competitor: it carries no final score, the whole table
  is credited when it dies, and nobody is while it lives.
- **`eliminate_at` is required** for score-based elimination, never inferred from
  the win condition — the Phase 3 guardrail ("elimination requires a threshold")
  already holds in the derived layer.

Coverage note: no catalog template composes `dealer` and `elimination` together
yet, so the skip policy is unit-tested directly (`hp.test.ts`); the combined
dealer + elimination + teams game the roadmap asks for arrives with the Generic
screen in Phase 3.

## The Phase 2 pass (teams as first-class)

The first canonical change since the refactor, and the only one: **the archived
composition**. `CompletedGame.Teams` (`[]Team{ID,Name,Color,Members}`) is written
by `GAME_FINISHED` and validated before the finish slot is claimed, in both
reducers. Bounds are table-scale — 8 teams, 16 members — and a team id is held to
the same rule as a player id (non-empty, no prototype member, no `:`), because
during play it *is* a score-cell key.

**Fixture migration.** Every archived game in the corpus gained `"teams": []`
(8 entries across 5 files), since the field is always present like `winners`.
Three fixtures are new: `team_finish_books_members`, `archived_team_composition`
and `malformed_team_payload_rejected`. No event type was added, so the protocol
allow-list and the coverage list are unchanged.

**What stayed out of canonical state.** Membership, names and colours live in the
opaque `config`, like every other rule. A team id is the entity key in the
existing `SCORE_DELTA`/`SCORE_SET` maps — the reducer already accepts non-roster
keys — so there is no `team_id` payload field and no new routing.

**Winners are always player ids.** `gameResult` expands the winning partnership
to its members (seating order, plus any member outside the participants, which
the ledger books too) and writes each member their team's total. That is what
keeps `FinishSheet`, `nightRecap` and the television working unchanged: they all
read final scores by player id. The team totals stay on the board.

**`ENGINE_SCORING` stays engine-keyed.** A first attempt resolved the scoring
element from the composition (last element declaring `scores()`), which silently
picked `rounds` over `categories` for Wingspan — the actions suite caught it.
Team aggregation belongs *inside* the engine's scoring element (`rounds` and
`categories` seat `entityIds(game)`; `wageringStandings` returns team rows), not
in a template-level override. Write routing and score derivation both stay keyed
by the canonical engine.

**Spades** is a formula preset (`spades_nil`) plus a team fold, not a new engine:
`roundPoints` takes the partnership's combined bid and tricks, so one member can
carry another; a nil stays an individual ±100 side bet. Bags accumulate across
rounds, so `teamRoundResults` is one ordered fold that both the running totals and
the round history read — a round recomputed in isolation would miss the penalty it
triggered. The deal is a new `fixed` progression (a full hand every round, and
play continues past the declared length).

**Euchre** is a round ledger with partnerships: the `euchre` element owns the
point values a hand can be worth and the quick jumps the entry sheet offers.
Being euchred is the defenders' 2 on their own cell, so one list of values covers
both sides.

**Team play is scoped to the scoring grids and bid & trick.** A live counter has
no team semantics yet — two-headed giant needs a shared life total, a different
track shape — so the setup form does not offer it rather than scoring one
member's taps for both.

## The Phase 3 pass (the configurable game and presets)

**Two functions own the generic config.** `genericConfig(raw)` sanitizes what the
form produced into what gets stored: a key that does not apply is *absent*, not
false, because the derived rules read presence. A stray `game_over_at` would end a
game nobody asked to end; a stray `teams` array would turn a solo grid into
partnerships. `genericUses(config)` reads that config back into an `ElementUse[]`,
and `elementsFor` calls it for `template_id === 'generic'` — so an older precached
shell joining a newer room still interprets the game from canonical state alone.
Sanitizing is idempotent, which `generic.test.ts` pins for every starter preset.

**The guardrail reads the raw form, not the sanitized config.** Sanitizing drops a
rule that does not apply to the chosen mode, so a host who toggles "shoot the moon"
on a category tally would otherwise watch it silently do nothing. `genericProblem`
explains the combination and disables Start; nothing is coerced. Team life totals
are refused with a reason (a shared life pool needs its own track shape).

**Presets are canonical room state.** `RoomState.Presets` plus `PRESET_UPSERT` and
`PRESET_DELETE`, in both reducers, the protocol allow-list, the fixture coverage
list and the outbox's barrier set. A delete claims the same LWW slot an upsert
does, so a stale save flushed afterwards cannot resurrect a preset; a genuinely
newer save can. Bounds: a usable name (non-empty, no prototype member, no `:`), a
catalog engine, an object config, and at most 50 presets — the 51st is refused
explicitly, while updating an existing preset at the cap is still allowed. The
config itself is bounded by the 64 KiB frame limit, exactly as `GAME_STARTED`'s is;
a second size rule would be a second place for the two reducers to disagree.

**Fixture migration.** Every state in the corpus gained `"presets": {}` (26 states
across 19 files). Three fixtures are new: `preset_upsert_lww`,
`preset_delete_stale_upsert`, `preset_limits_rejected`.

**The starter pack is data, not state.** `templates/presets.ts` ships twelve games
as generic configs. Hearts and Wingspan are pinned to score *identically* to the
code templates on the same event script, through the real reducer, in one room so
the player ids match. Oh Hell, Yahtzee and Spades stay code templates: two-phase
rounds, the fixed thirteen-category sheet and the partnership bag fold are real
engine logic, not toggles.

**Export/import** (`lib/presetFile.ts`) is a versioned JSON file. Import validates
the whole file before dispatching any of it — a half-applied import would leave the
table arguing about which rules are in — and its name rule mirrors the reducer's
(`Object.hasOwn(Object.prototype, name)` is exactly the forbidden set).

The e2e gained a leg: save a preset on one phone, see it on the other and the TV,
export it, create a fresh room, import it, start it and score a cell.

## The Phase 4 pass (the bank engine)

**No new event type.** A buy-in, a bet, a fold, an award, a transfer and a cash-out
are all existing `SCORE_DELTA`/`SCORE_SET` writes on named tracks (`buy_in`,
`bet_<hand>`, `fold_<hand>`, `won_<hand>`, `xfer_in`, `xfer_out`, `cash_out`). The
new canonical `bank` engine routes them into `counters`, exactly as `live_counter`
does. Undo, offline coalescing and the outbox therefore work unchanged: a burst of
bet taps still merges into one delta, and a compensating event still unwinds it.

**What compaction costs, and why it is enough.** The log is discarded at
compaction, so the ordered bet *sequence* is not retained and street-by-street
history is gone. Side pots do not need it: the classic algorithm runs on each
player's total contribution to the hand plus who folded, which the per-hand tracks
preserve. A slice nobody live can win is dead money and stays with the pot below;
adjacent slices with the same eligible players are one pot.

**Stacks are derived, never stored.** `stackOf` sums what came in minus what went
out, so the table conserves chips by construction and a compensating undo puts
them back. `net = stack + cash_out − buy_in` is what the night settles on, and nets
sum to zero per game — which is why the recap can add them across games.

**Settlement** is greedy largest-debtor against largest-creditor. The exact minimum
transfer set is NP-hard in general (it contains subset-sum) and unnecessary at table
scale: greedy zeroes everyone out in at most n−1 transfers. The odd chip goes to
the first live seat left of the dealer, read from canonical `dealer_index` and seat
order, so no peer rolls anything locally.

**Documented choices.** A rebuy while chips are in the middle is refused *at the
table* with a plain-language reason; the reducer still folds a buy-in safely
whenever one arrives, so a peer that disagrees cannot corrupt the stacks. A transfer
is two events appended together — they flush in order and the outbox persists each,
so a crash between them replays both. Denominations are display only.

**The archive gained `engine`.** `CompletedGame.Engine` is what lets the recap derive
a settlement after the game has left the table, including for a generic bank game
whose config is not archived. Fixture migration: every archived game in the corpus
gained its engine (11 entries across 7 files). `bank_engine_counters` is new and
pins the routing, the ignored `round` on a track write, and the finish.

**Betting is a generic scoring mode**, not a separate toggle: a toggle that the
chosen mode silently ignores is exactly the inert control the element pass removed.
Partnerships at a bank table are refused with a reason.

The e2e gained a leg: a six-player hand with a main pot and two side pots, played
with the server down, awarded offline, converged on the other phone after a restart,
then finished and settled to zero.

## The Phase 5 pass (clocks and turn tools)

**A clock is a snapshot, not a ticking value.** `ActiveGame.Clocks` maps a seat to
`{remaining_ms, started_at, increment_ms}`, written by one `CLOCK_SET` event under
LWW `clock:<game>:<seat>`. `started_at > 0` means running; the live remainder is
`remaining_ms − (now − started_at)`, derived locally on every peer. Nothing ticks
on the wire, so a restart mid-game replays the snapshot and the clock is exactly
where it was.

**Skew, documented rather than hidden.** Wall-clock is the one thing the reducer
cannot own. A press computes the remainder from the *pressing* phone's clock —
the only clock that knows when the tap happened — so two phones with different
system clocks read slightly different remainders for the same running clock. The
press that lands last wins the snapshot, so the table converges on one number
rather than averaging two. The drift is bounded by the difference between the
phones' system clocks, not by the network. Offline start is allowed: the event
carries the local timestamp and queues, and on reconnect the sequence wins.

**A press is two writes** — freeze mine with the increment, start theirs —
appended together so the turn passes as one outbox batch. `CLOCK_SET` is a
coalescing barrier: two presses must never merge into one. The undo restores the
previous snapshot; arming a clock that did not exist has no undo, because there is
no "absent" write to send back.

**Bounds** are table-scale and validated before the slot is claimed: a day of
remaining time, an hour of increment, a timestamp before 2100. The three fields
are required together — a partial write could leave a clock running against a
stale remainder.

**The first-player picker is an event.** `pickFirstPlayer` rolls on the picking
peer and emits `ROUND_STATE_SET` with the chosen `dealer_index`, reusing Phase 0's
canonical pointer. Nobody rolls locally and disagrees.

**At zero**: the seat takes the existing `.flash` animation, which the
`prefers-reduced-motion` media query already switches off, and buzzes once through
a lazily created WebAudio context. Mute is a per-device preference
(`scorekeeper:sound`), not a room setting — silencing your phone does not silence
the table.

**Fixture migration.** Every active game in the corpus gained `"clocks": {}`
(17 blocks across 13 files). New fixtures: `chess_clock_press` (including a stale
press that must not rewind a newer one) and `clock_malformed_rejected`.

The e2e gained a leg: arm a chess clock, start it, stop the server, press offline,
restart, and verify both phones and the wall converge on the same snapshot with
the turn on the other seat.

## The Phase 6 pass (cribbage)

**No new engine, no new event type.** Cribbage is the live counter counting up:
canonical state is `SCORE_DELTA` on the primary track, so undo, coalescing and the
outbox work exactly as they do for life. The board, the lines, the crib marker and
the margin are all derived.

**The primary track became config.** `primary_track` names the counter a game
scores and counts down — life for Commander, `points` for cribbage — and
`elimination.deathThresholdOf` reads the same name, so the badge and the finish
rule cannot disagree about which track matters. The view leads with the primary
track *when the game has one at all*: a game that declared no tracks still shows
none, which is what `rules.test.ts` pins.

**`ElementUse.pins`** is the small contract extension this needed: structural
config that is not a form field. `defaults` keeps its strict typo guard (a pin for
an undeclared option key is still refused); `pins` is deliberate plumbing, applied
after the overrides. Cribbage pins `primary_track: 'points'` and `starting_life: 0`.

**The margin is reported, never enforced.** Reaching the target raises the win
element's banner; finishing stays an explicit tap. Skunk and double-skunk describe
how far behind the loser was (< 91 and < 61 of 121), and the lines are clamped below
the target so a house game that shortens the race cannot put a line past the post.

**The crib marker is the dealer pointer**, so it rotates with Phase 0's explicit
`dealer_index` event rather than being derived from a round count.

Golden: the four live-counter templates gained the view's `primary` field and
nothing else; cribbage's three entries are new, captured with a full game to 121
and a skunk (the loser on 70).

## The Phase 7 pass (brackets)

**Only the declaration and the results are canonical.** `RoomState.Bracket` holds
`{format, players, rounds, results}`, written by `BRACKET_SET` and
`BRACKET_RESULT`. The reducer never computes a draw: seedings, byes, advancement,
the losers-bracket routing, the grand-final reset and the swiss pairings are all
derived in `elements/bracket.ts`, so an older precached shell draws the same tree
from the same state, and two phones that recorded results offline converge once
the events land.

**Match ids are deterministic** (`W2-1`, `L3-0`, `S4-2`, `GF-0`), so a result
recorded on one phone fills the same slot on every other. `BRACKET_RESULT` claims
one LWW slot per match; `BRACKET_SET` claims the room's single bracket slot and
clears the results, because a new declaration is a new tournament.

**Bounds** are validated before any slot is claimed: a known format, 2–32 usable
player ids with no duplicates, 1–16 swiss rounds (and none for elimination), a
winner who is actually in the draw, and at most 256 results.

**Single elimination** seeds so that 1 and 2 can only meet in the final
(`(1,8),(4,5),(2,7),(3,6)` for eight), pads to a power of two, and advances a bye
without a game. **Double elimination** alternates minor and major losers rounds,
crossing the major round so an immediate rematch is avoided, and plays the bracket
reset only when the losers side wins the first final — falling back to GF-0 there
would crown the wrong side.

**Swiss** draws a round only once the previous one is complete, pairs from the top
of the standings, and gives the bye to the bottom seat. Pairing is a *bounded
backtracking search for a complete no-rematch matching*, not a greedy pass: greedy
alone painted itself into a corner in the eight-player four-round case, forcing a
repeat where a clean schedule existed. The greedy fallback still runs when no
clean matching exists — a repeat beats no game.

**Fixture migration.** Every state in the corpus gained `"bracket": null` (34
states across 25 files). New fixtures: `bracket_single_elim` (including a stale
correction that must not rewind a newer result) and `bracket_malformed_rejected`.

The e2e gained a leg: an eight-player single elimination recorded on one phone,
converged on the other, with both deriving the identical tree and the same
champion.

## Platform polish

- **Wake lock** — already present from the M4 hardening passes (`lib/wakeLock.ts`,
  used by both `TvPage` and `RoomPage`): best-effort, re-taken on
  `visibilitychange`, releases a stale sentinel when two flips race, and never
  drops a live lock on a rejected request. Nothing to add.
- **Large-target mode** — a per-device preference (`scorekeeper:targets`) applied
  as `data-targets` on the document root. The rules are **unlayered**, which is
  load-bearing: the score cells and the number pad size themselves with Tailwind
  height utilities, and a utilities-layer rule outranks anything in `components`
  no matter its specificity. Only tap minimums scale, so the layout does not
  reflow; `min-height` clamps a fixed `height`, which is what grows the `h-11`
  cells. Verified in a real browser: 44px → 56px on the cells, buttons, segmented
  controls, fields and chips.
- **Haptics** — opt-in (`scorekeeper:haptics`), fired from the one place every
  board dispatches through (`useRoom.dispatch`, plus `undo`), so no widget has to
  remember to buzz. A finish gets a double pulse. Gated on the preference *and*
  `prefers-reduced-motion`: a vibration is motion, so the same preference that
  switches off the flash switches this off.
- **Sound** — the existing mute preference moved into the same store, so the
  timer's button and the settings panel agree and a change in another tab reaches
  both.
- The three preferences share one external store (`state/useTablePrefs.ts`, the
  `useTheme` shape) with cross-tab `storage` sync. They are deliberately not room
  state: a personal accessibility setting must not resize or silence somebody
  else's table.

Still open, and explicitly deferred: CSV/print recap export and recent games on
the create screen.

## The review pass (open-code-review over all eight commits)

Two native OCR runs: the first covered 32 of 63 files (31 timed out at the default
deadline, including both reducers), so a resumed run with a longer deadline
covered all 63. 109 findings in total; every high and medium was verified against
the code and fixed, plus the low ones that were cheap and clearly right.

The ones worth recording:

- **A press on a stopped chess clock started the *opponent's* clock.** The first
  tap of a game burned the other player's time. `pressClock` now branches on
  `clockRunning`: a stopped clock starts its own seat, a running one passes.
- **A pot could be awarded twice**, minting chips: `sidePots` is built from
  contributions and an award only adds to `won_<hand>`, so the slices re-derived
  identically and the button stayed live. The board now awards every slice at
  once and `potAwards` returns nothing once the pot is empty. A dead pot (everyone
  folded) goes to a seat the table names, which also fixes the stuck-chips case.
- **`postBlinds` double-posted** on a second tap, and heads-up blinds were
  backwards (the dealer took the big blind). Both fixed; the action is idempotent
  per hand and the button disables on the same condition.
- **A re-draw left the old per-match LWW claims in place.** Match ids are
  deterministic, so a second tournament reuses the same claim paths and a phone
  whose clock runs behind would have its genuinely-new result silently dropped.
  `BRACKET_SET` now clears `bracketresult:*` in **both** reducers
  (`bracket_redraw_claims.json` pins it with a lower ULID that must still land).
- **Double elimination stalled on a non-power-of-two field**: a first-round bye
  has no loser, so the losers matches got an empty seat that could never be
  decided. Refused at setup with a reason rather than drawing a broken bracket.
- **`normalizeState` did not backfill the new string fields** (`engine` on an
  archive, `name`/`engine` on a preset), so a pre-change snapshot drifted from
  Go's always-emitted `""`. Backfilled, with a test.
- **The entry sheets kept their typed value across seats** — React reuses a
  mounted `NumberSheet` at a fixed tree position. Keyed per seat in cribbage, the
  counter and the bank.
- **Large-target mode scaled static badges and *lowered* the preset textarea.**
  Unlayered rules outrank utilities in both directions. Scoped to interactive
  elements and `:not(textarea)`; re-verified in a browser (targets 44→56, badge
  stays 24, textarea stays 160).
- **The import cap counted the file, not the room**, so importing into a room
  that already had presets half-applied. Now capacity-aware before dispatch.
- **`presetFileProblem` approximated the reducer's forbidden set** with
  `Object.hasOwn(Object.prototype, …)`, which differs in both directions
  (`prototype` vs `__defineGetter__`). It now imports the reducer's own
  `forbiddenKey`, exported as the single definition.

**One finding disputed, not changed:** OCR flagged Spades bags accruing when both
partners bid nil (combined bid 0, so every trick is an overtrick). That is the
standard rule — a nil bidder's tricks count against the team, and with no contract
every trick taken is a bag. Changing it would alter scoring, so it stands, and the
`made` counter for a no-contract round is a display nuance rather than a wrong
total.

## Two readings of "out"

`isOut(row)` (the board badge) only badges a track the game actually tracks.
`isAlive(row)` (the finish rule) reads a missing track as zero, which is how a
life game has always credited an all-out table. They differ only for a
`live_counter` game whose rows have no life track at all — unreachable through
the setup form, which always declares `starting_life`. Both are preserved
exactly rather than unified, and the distinction is named in
`elements/elimination.ts` so it is visible instead of hidden.

## Verification

- `make test` — 315 vitest cases (225 before), all Go packages ok.
- `make typecheck`, `make vet` — clean.
- `make e2e` — ALL PASS: two phones, a TV, offline taps with the server stopped,
  a restart, the join gate, and an offline table promoted to a live room.
- `git diff --stat internal/ testdata/ cmd/ embed.go go.mod go.sum Makefile
  Dockerfile .github/` — empty. The Go side and the shared fixtures did not move.
- New tests: `elements/__tests__/registry.test.ts` (composition, form order,
  fallbacks, override validation), `rules.test.ts` (each newly-live option),
  `win.test.ts`, `rounds/tracks/categories/wagering.test.ts` (relocated),
  `lib/__tests__/colors.test.ts`, and render cases for the Hearts banner, the
  named Yahtzee sheet, the Wingspan columns, the moon action, the TV track labels
  and the ledger cell's accessible name.

The e2e was not extended: these rules add no event types and reuse the existing
write paths, which the offline/restart sections already cover.

## Adversarial review pass

An `open-code-review` run over the workspace returned 45 findings. Each was
checked against the code; the substantive ones were reproduced before fixing.
Coverage gap: the review-planning request for the group holding
`domain/derive.ts`, `domain/types.ts`, `state/actions.ts` and
`templates/index.ts` timed out, so those four files got main review but no
risk-analysis phase.

**Reproduced and fixed:**

- *Client-side DoS (high).* The reducer bounds a recorded `ROUND_STATE_SET`
  `cards` only by representability (0..2^31−1), and the bid sheet built one
  button per value — `Array.from({length: cards + 1})`. A peer event could hang
  the tab. The grid now comes from `sheetChoices`, capped at `MAX_SHEET_BUTTONS`
  (52, a deck); a larger recorded deal falls back to exact numeric entry, so no
  legal bid becomes unenterable.
- *`closestToTarget` threw on a non-finite total* (`winners[0].total` on an empty
  filter). It now carries the same finite guard as `pickLeader`.
- *The upper-bonus chip advertised a switched-off rule.* `upperBonusReport`
  returns `note: null` when disabled, which the chip read as "running, nobody
  has earned it yet". `LedgerView` now carries `bonus_active` and the chip
  renders nothing when the rule is off.
- *Hearts offered `target_score` with no target field*, so picking it silently
  fell back to highest-wins. Hearts now offers direction only (`WIN_DIRECTIONS`).
- *The ledger sheet title said "round 4" on a labelled sheet* where the grid
  says "Fours". It now names the column the player tapped.
- *A zero queen-of-spades penalty rendered "+0"/"−0" no-op jumps.* Non-positive
  jumps are filtered.
- *A fractional custom card count truncated to a round dealing nothing*
  (`[3, 0.5]` → `[3, 0]`). Truncation now precedes the positivity check, and both
  the list length (99) and each entry (52) are bounded.
- *A blank `initial` track stored a deliberate 0*, the exact failure the
  neighbouring `starting_life` comment warns about. Both go through `numberOf`.
- *The TV counter skin diverged from the phone*: raw track keys instead of
  labels, and "out" decided from life alone so a poison-out player was not
  badged. Both now use `trackLabel` and `isOut`.

**Structural fixes:** `domain/derive.ts` no longer imports from `elements` (the
object guards moved to the leaf `lib/own.ts`); `roundLedgerView` and the
wagering board both rank through `leaderFor`, so the on-board leader cannot
disagree with the winners written to the ledger; `nextRound` reads the opening
phase from `initialPhaseFor` rather than a hardcoded id; `LedgerTv` reuses the
phone's column/row mapping; the category cell fallback has one definition;
`TvPlayer` and the evening ticker use the shared roster helpers; `rosterName`
does an own-property lookup; `defineTemplate` throws on an unknown element id
instead of silently dropping its options; the preset allow-list is derived from
the labelled choices; the dead `step` option field is gone.

**Deliberately not changed, with the reason recorded in the code:**

- Commander damage at 21 is *not* a lethality check. The rule is per-source
  (each opponent's commander separately), which the single `commander` track
  cannot express. `elements/elimination.ts` now says so explicitly instead of
  implying the rule is enforced.
- `zero_bid_bonus` parses to a ceiling of 25 while the form offers 0/5/10. The
  parser is deliberately wider so a house rule synced from another build is
  honoured rather than rewritten; the comment now says that.
- `hookReport`'s `waived` parameter is not used by the board (which overrides by
  arm-then-confirm). The comment no longer claims it is the UI's mechanism.
- The bidding checksum can read green while the Hook notice reads crimson. That
  is pre-existing and arguably correct: the table's bids tying the deal is a
  valid count, and the Hook violation is a separate fact about the dealer's bid.
  Left as-is pending a design call.

The `.qwen/` tool config the review also flagged is local agent state, unrelated
to this change, and is deliberately not part of the commit.

## Where the roadmap lands next

The seams the roadmap's phases need now exist, and none of them is stubbed:

- **Phase 0 (primitives)** — landed. `dealer`, `win` and `elimination` are
  extracted; seat order is the `participants` array, edited in the setup form
  before the deal; the dealer move stays an explicit `ROUND_STATE_SET` (the
  roadmap's `dealer.advanced`), and `nextDealerIndex(game, skipped)` passes over
  eliminated seats. The skip policy lives in `state/actions.ts`, so `dealer.ts`
  stays pure pointer arithmetic. Target-score end detection lives in `win.ts`.
- **Phase 1 (HP)** — landed. `tracks` reads `tracks`, `initial`, `quick_deltas`,
  `floor`/`ceiling`, `boss_pool`/`boss_name`; `elimination` reads
  `death_threshold`, `death_direction`, `thresholds`, `eliminate_at` and
  `eliminate_direction`. Three presets compose them: Life Counter, Boss Pool and
  Race to Target. Commander declares nothing new and is byte-identical.
- **Phase 2 (teams)** — landed. A `teams` element owns the config; a team id is
  the entity key in the existing score maps, so no new score-write shape was
  needed. The one canonical addition is the archived composition on
  `CompletedGame` (see below). Spades, Euchre and Team Ledger compose it.
- **Phase 3 (Generic)** — landed. `elements/generic.ts` derives the composition
  from the config, `elementsFor` recovers it on any peer, and presets are
  canonical room state (`PRESET_UPSERT`/`PRESET_DELETE`). See below.
- **Phase 4 (bank)** — landed. A `bank` element over a new canonical `bank`
  engine that routes to the same counters map a live counter uses, so there is no
  new event type. Side pots, the odd chip and settlement are derived. See below.
- **Phase 5 (timers)** — landed. A `timer` element over a canonical `Clocks` map
  and one `CLOCK_SET` event; no new engine. The first-player picker reuses
  `ROUND_STATE_SET`. See below.
- **Phase 6 (cribbage)** — landed. A `cribbage` element over the live counter with
  a configurable primary track; no new engine and no new event type. See below.
- **Phase 7 (brackets)** — landed. A canonical declaration plus recorded results;
  the whole draw is derived in `elements/bracket.ts`. See below.

All seven roadmap phases are now implemented.

Per the roadmap's own rule, no UI is stubbed for an unbuilt engine.

## Conventions for future elements

1. Own your config keys. Parse them defensively through `elements/config.ts` —
   an absent or blank value is "not set", never a deliberate zero.
2. Gate a rule on the config key being present (or explicitly `true`), so
   composing an element never leaks its rule into a game that did not ask.
3. Export pure selectors; let `state/actions.ts` build the events.
4. Ship one widget module with a phone and a TV skin over the same view.
5. Add the element to `ELEMENTS`, compose it into a template, and pin its form
   in `registry.test.ts`. An element nobody composes is dead code.
6. Reducer behaviour changes still go into both languages in the same commit,
   with shared fixtures first.
