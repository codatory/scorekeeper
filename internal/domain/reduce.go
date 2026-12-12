package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
)

// ErrUnknownEventType is returned for event types outside the catalog.
var ErrUnknownEventType = errors.New("domain: unknown event type")

// ApplyEvent folds a single event into state. It is a pure structural update:
// sums, assignments, roster growth and archiving -- never a scoring formula.
//
// Every branch validates its payload before it touches state, so a returned
// error means the event was not applied at all and no LWW slot was consumed.
// Atomicity across a batch is the caller's: Room.Ingest folds onto a clone.
//
// Deduplication is the transport layer's job (the server only assigns a seq to
// unseen event_ids; clients drop echoed ids from their outbox), so the reducer
// itself stays free of an ever-growing applied-id set.
func ApplyEvent(s *RoomState, ev ScoreEvent) error {
	switch ev.Type {
	case EvtPlayerUpsert:
		return applyPlayerUpsert(s, ev)
	case EvtGameStarted:
		return applyGameStarted(s, ev)
	case EvtScoreDelta:
		return applyScoreWrite(s, ev, true)
	case EvtScoreSet:
		return applyScoreWrite(s, ev, false)
	case EvtRoundFieldSet:
		return applyRoundFieldSet(s, ev)
	case EvtRoundStateSet:
		return applyRoundStateSet(s, ev)
	case EvtGameFinished:
		return applyGameFinished(s, ev)
	case EvtPresetUpsert:
		return applyPresetUpsert(s, ev)
	case EvtPresetDelete:
		return applyPresetDelete(s, ev)
	case EvtClockSet:
		return applyClockSet(s, ev)
	case EvtBracketSet:
		return applyBracketSet(s, ev)
	case EvtBracketResult:
		return applyBracketResult(s, ev)
	default:
		return fmt.Errorf("%w: %q", ErrUnknownEventType, ev.Type)
	}
}

// claimLWW reserves a field for eventID and reports whether the caller may write
// it. ULIDs sort by creation time, so the larger id is the later intent and a
// late-arriving older event can never resurrect a superseded value.
func claimLWW(s *RoomState, path, eventID string) bool {
	if prev, ok := s.LWW[path]; ok && prev >= eventID {
		return false
	}
	s.LWW[path] = eventID
	return true
}

// forbiddenKeys are the names that resolve to members of Object.prototype. The
// TypeScript mirror keys plain objects by these ids, where a lookup returns a
// truthy inherited member and a write lands on the prototype -- poisoning every
// object in the app. Go maps are immune, but both reducers must accept exactly
// the same events, so both sides refuse them.
var forbiddenKeys = map[string]bool{
	"__proto__":            true,
	"constructor":          true,
	"prototype":            true,
	"toString":             true,
	"valueOf":              true,
	"hasOwnProperty":       true,
	"isPrototypeOf":        true,
	"propertyIsEnumerable": true,
	"toLocaleString":       true,
}

func forbiddenKey(key string) bool {
	// ':' separates the components of every LWW key path below; an id carrying
	// one can make two different logical fields claim the same slot and silently
	// drop a legitimate write.
	return forbiddenKeys[key] || strings.Contains(key, ":")
}

// validEntityKey reports whether key is usable as a player id: non-empty and
// not the name of an Object.prototype member.
func validEntityKey(key string) bool { return key != "" && !forbiddenKeys[key] }

func applyPlayerUpsert(s *RoomState, ev ScoreEvent) error {
	var p playerUpsertPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	id := p.Player.ID
	if id == "" {
		return errors.New("domain: PLAYER_UPSERT missing player id")
	}
	if !validEntityKey(id) {
		return fmt.Errorf("domain: PLAYER_UPSERT forbidden player id %q", id)
	}
	pl, exists := s.Roster[id]
	if !exists {
		// Fold onto a temporary player first: a fully stale upsert -- every field
		// already owned by a newer event -- must not materialise a phantom roster
		// row or ledger entry.
		pl = &Player{ID: id, Active: true}
	}
	claimed := false
	if p.Player.Name != nil && claimLWW(s, "player:"+id+":name", ev.EventID) {
		pl.Name = *p.Player.Name
		claimed = true
	}
	if p.Player.Color != nil && claimLWW(s, "player:"+id+":color", ev.EventID) {
		pl.Color = *p.Player.Color
		claimed = true
	}
	if p.Player.Active != nil && claimLWW(s, "player:"+id+":active", ev.EventID) {
		pl.Active = *p.Player.Active
		claimed = true
	}
	if !claimed {
		return nil
	}
	if !exists {
		s.Roster[id] = pl
		s.PlayerOrder = append(s.PlayerOrder, id)
	}
	if _, ok := s.EveningLedger[id]; !ok {
		s.EveningLedger[id] = &EveningStats{}
	}
	return nil
}

func applyGameStarted(s *RoomState, ev ScoreEvent) error {
	var p gameStartedPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	if p.GameID == "" {
		return errors.New("domain: GAME_STARTED missing game_id")
	}
	if forbiddenKey(p.GameID) {
		return fmt.Errorf("domain: GAME_STARTED forbidden game_id %q", p.GameID)
	}
	engine, err := engineOrDefault(p.Engine)
	if err != nil {
		return err
	}
	// Validate before claiming the start slot: a rejected payload must not
	// consume it, or the corrected announcement that follows would be dropped.
	if p.Participants != nil {
		for _, part := range p.Participants {
			if !validEntityKey(part) {
				return fmt.Errorf("domain: GAME_STARTED invalid participant %q", part)
			}
		}
	}
	if p.DealerIndex != nil && (*p.DealerIndex < 0 || *p.DealerIndex > math.MaxInt32) {
		return fmt.Errorf("domain: GAME_STARTED dealer_index %d out of range", *p.DealerIndex)
	}
	if p.CurrentRound != nil && *p.CurrentRound < 1 {
		return fmt.Errorf("domain: GAME_STARTED current_round %d must be positive", *p.CurrentRound)
	}
	if p.RoundPhase != nil && *p.RoundPhase != PhaseBidding && *p.RoundPhase != PhaseScoring {
		return fmt.Errorf("domain: GAME_STARTED unknown round_phase %q", *p.RoundPhase)
	}
	if finishedGame(s, p.GameID) {
		// A reconnect re-announcing a match that already finished is a no-op, not
		// an error: finishing it a second time would double-count the ledger.
		return nil
	}
	// A stale announcement for a game that already lost the table must not
	// clobber the match that is actually running: an offline client flushing an
	// old outbox, or two devices announcing different matches, would otherwise
	// replace the active game and drop its in-flight rounds with no error. The
	// active game's own start claim is the reference, so no new state field.
	if g := s.ActiveGame; g != nil && g.GameID != p.GameID {
		if startID, ok := s.LWW["game:"+g.GameID+":start"]; ok && ev.EventID < startID {
			return nil
		}
	}
	if !claimLWW(s, "game:"+p.GameID+":start", ev.EventID) {
		return nil
	}
	// A match that is still active when a new one starts is dropped, not
	// archived: only GAME_FINISHED touches the evening ledger, so restarting a
	// half-played game can never double-count it.
	g := &ActiveGame{
		GameID:       p.GameID,
		TemplateID:   p.TemplateID,
		Engine:       engine,
		Title:        p.Title,
		Config:       map[string]any{},
		Participants: []string{},
		CurrentRound: 1,
		RoundPhase:   PhaseBidding,
		Rounds:       []*RoundData{},
		Counters:     map[string]map[string]float64{},
		Categories:   map[string]map[string]float64{},
		Clocks:       map[string]*Clock{},
		StartedAt:    p.StartedAt,
	}
	if p.Config != nil {
		g.Config = p.Config
	}
	if p.Participants != nil {
		g.Participants = append([]string{}, p.Participants...)
	}
	if p.DealerIndex != nil {
		g.DealerIndex = *p.DealerIndex
	}
	if p.CurrentRound != nil {
		g.CurrentRound = *p.CurrentRound
	}
	if p.RoundPhase != nil {
		g.RoundPhase = *p.RoundPhase
	}
	s.ActiveGame = g
	return nil
}

func applyScoreWrite(s *RoomState, ev ScoreEvent, isDelta bool) error {
	var p scoreWritePayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	g := s.ActiveGame
	if g == nil {
		return nil
	}
	if p.PlayerID == "" {
		return errors.New("domain: SCORE write missing player id")
	}
	if forbiddenKey(p.PlayerID) {
		return fmt.Errorf("domain: SCORE write forbidden player id %q", p.PlayerID)
	}
	round := g.CurrentRound
	if p.Round != nil {
		round = *p.Round
	}
	if round < 1 {
		return fmt.Errorf("domain: SCORE write round %d must be positive", round)
	}
	// Delta/Value are pointers, so absence and an explicit null both land here
	// as nil: a missing delta/value is malformed, not a deliberate zero. The
	// TypeScript mirror refuses the same shapes (a null fails its typeof check),
	// so both sides see exactly the same events.
	amount := p.Delta
	if isDelta {
		if amount == nil {
			return errors.New("domain: SCORE_DELTA missing delta")
		}
	} else {
		amount = p.Value
		if amount == nil {
			return errors.New("domain: SCORE_SET missing value")
		}
	}
	track := "score"
	if p.Track != nil {
		track = *p.Track
	}
	if forbiddenKey(track) {
		return fmt.Errorf("domain: SCORE write forbidden track %q", track)
	}

	// shortcut: SCORE_DELTA skips claimLWW on purpose. Deltas are a commutative
	// sum (testdata/fixtures/delta_commutativity.json), so ordering them by
	// event_id would drop a concurrent tap whose ULID sorts lower; exactly-once
	// delivery is the transport's job. Revisit only if the transport redelivers.

	// The resulting value is checked before the claim or any write: a rejected
	// event must consume no LWW slot, and an overflowed +Inf would poison every
	// later Clone of the room.
	switch g.Engine {
	case EngineLiveCounter, EngineBank:
		// The bank folds the same sums a live counter does: buy-ins, bets, awards
		// and transfers are named tracks. No mutable balance is stored as truth --
		// stacks, pots, side pots and settlement are derived in TypeScript.
		next, ok := trackNext(g.Counters, p.PlayerID, track, *amount, isDelta)
		if !ok {
			return fmt.Errorf("domain: score write for track %q overflowed to a non-finite value", track)
		}
		if !isDelta && !claimLWW(s, "num:"+g.GameID+":c:"+p.PlayerID+":"+track, ev.EventID) {
			return nil
		}
		setTrack(g.Counters, p.PlayerID, track, next)
	case EngineCategoryTally:
		next, ok := trackNext(g.Categories, p.PlayerID, track, *amount, isDelta)
		if !ok {
			return fmt.Errorf("domain: score write for track %q overflowed to a non-finite value", track)
		}
		if !isDelta && !claimLWW(s, "num:"+g.GameID+":k:"+p.PlayerID+":"+track, ev.EventID) {
			return nil
		}
		setTrack(g.Categories, p.PlayerID, track, next)
	default:
		current := 0.0
		for _, rd := range g.Rounds {
			if rd.Round == round {
				current = rd.Scores[p.PlayerID]
				break
			}
		}
		next, ok := finiteNext(current, *amount, isDelta)
		if !ok {
			return errors.New("domain: score write overflowed to a non-finite value")
		}
		cell := fmt.Sprintf("num:%s:r:%d:%s", g.GameID, round, p.PlayerID)
		if !isDelta && !claimLWW(s, cell, ev.EventID) {
			return nil
		}
		ensureRound(g, round).Scores[p.PlayerID] = next
	}
	return nil
}

// finiteNext computes the value a score write would produce without touching
// any map, so the check can run before the LWW claim.
func finiteNext(current, amount float64, isDelta bool) (float64, bool) {
	next := amount
	if isDelta {
		next = current + amount
	}
	return next, !math.IsNaN(next) && !math.IsInf(next, 0)
}

// trackNext reports the value a counter/category write would produce.
func trackNext(m map[string]map[string]float64, pid, track string, amount float64, isDelta bool) (float64, bool) {
	current := 0.0
	if inner := m[pid]; inner != nil {
		current = inner[track]
	}
	return finiteNext(current, amount, isDelta)
}

// setTrack stores an already-validated value.
func setTrack(m map[string]map[string]float64, pid, track string, value float64) {
	inner := m[pid]
	if inner == nil {
		inner = map[string]float64{}
		m[pid] = inner
	}
	inner[track] = value
}

func applyRoundFieldSet(s *RoomState, ev ScoreEvent) error {
	var p roundFieldSetPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	g := s.ActiveGame
	if g == nil {
		return nil
	}
	round := g.CurrentRound
	if p.Round != nil {
		round = *p.Round
	}

	// Validate before claiming the LWW slot: a rejected event must not consume
	// the field, or a later event for that cell would be silently ignored.
	if p.PlayerID == "" {
		return errors.New("domain: ROUND_FIELD_SET missing player id")
	}
	if forbiddenKey(p.PlayerID) {
		return fmt.Errorf("domain: ROUND_FIELD_SET forbidden player id %q", p.PlayerID)
	}
	if round < 1 {
		return fmt.Errorf("domain: ROUND_FIELD_SET round %d must be positive", round)
	}
	var number int
	var note string
	switch p.Field {
	case "bid", "tricks":
		if !isJSONNull(p.Value) {
			n, ok := jsonAsInt(p.Value)
			if !ok {
				return fmt.Errorf("domain: ROUND_FIELD_SET %s wants a number", p.Field)
			}
			number = n
		}
	case "note":
		if !isJSONNull(p.Value) {
			str, ok := jsonAsString(p.Value)
			if !ok {
				return errors.New("domain: ROUND_FIELD_SET note wants a string")
			}
			note = str
		}
	default:
		return fmt.Errorf("domain: ROUND_FIELD_SET unknown field %q", p.Field)
	}

	if !claimLWW(s, fmt.Sprintf("rf:%s:%d:%s:%s", g.GameID, round, p.PlayerID, p.Field), ev.EventID) {
		return nil
	}
	rd := ensureRound(g, round)
	switch p.Field {
	case "bid":
		if isJSONNull(p.Value) {
			delete(rd.Bids, p.PlayerID)
		} else {
			rd.Bids[p.PlayerID] = number
		}
	case "tricks":
		if isJSONNull(p.Value) {
			delete(rd.Tricks, p.PlayerID)
		} else {
			rd.Tricks[p.PlayerID] = number
		}
	default:
		if isJSONNull(p.Value) {
			delete(rd.Notes, p.PlayerID)
		} else {
			rd.Notes[p.PlayerID] = note
		}
	}
	return nil
}

func applyRoundStateSet(s *RoomState, ev ScoreEvent) error {
	var p roundStateSetPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	g := s.ActiveGame
	if g == nil {
		return nil
	}
	// Validate before claiming any slot: a rejected event must not consume one.
	cardsRound := 0
	if p.CurrentRound != nil && *p.CurrentRound < 1 {
		return fmt.Errorf("domain: ROUND_STATE_SET round %d must be positive", *p.CurrentRound)
	}
	if p.Cards != nil {
		cardsRound = g.CurrentRound
		if p.Round != nil {
			cardsRound = *p.Round
		}
		if cardsRound < 1 {
			return fmt.Errorf("domain: ROUND_STATE_SET round %d must be positive", cardsRound)
		}
	}
	if p.RoundPhase != nil && *p.RoundPhase != PhaseBidding && *p.RoundPhase != PhaseScoring {
		return fmt.Errorf("domain: ROUND_STATE_SET unknown round_phase %q", *p.RoundPhase)
	}
	if p.DealerIndex != nil && (*p.DealerIndex < 0 || *p.DealerIndex > math.MaxInt32) {
		return fmt.Errorf("domain: ROUND_STATE_SET dealer_index %d out of range", *p.DealerIndex)
	}
	if p.Cards != nil && (*p.Cards < 0 || *p.Cards > math.MaxInt32) {
		return fmt.Errorf("domain: ROUND_STATE_SET cards %d out of range", *p.Cards)
	}
	if p.CurrentRound != nil && claimLWW(s, "rs:"+g.GameID+":current_round", ev.EventID) {
		g.CurrentRound = *p.CurrentRound
	}
	if p.RoundPhase != nil && claimLWW(s, "rs:"+g.GameID+":round_phase", ev.EventID) {
		g.RoundPhase = *p.RoundPhase
	}
	if p.DealerIndex != nil && claimLWW(s, "rs:"+g.GameID+":dealer_index", ev.EventID) {
		g.DealerIndex = *p.DealerIndex
	}
	if p.Cards != nil {
		if claimLWW(s, fmt.Sprintf("rs:%s:round:%d:cards", g.GameID, cardsRound), ev.EventID) {
			cards := *p.Cards
			ensureRound(g, cardsRound).Cards = &cards
		}
	}
	return nil
}

func applyGameFinished(s *RoomState, ev ScoreEvent) error {
	var p gameFinishedPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	g := s.ActiveGame
	if g == nil {
		return nil
	}
	if p.GameID != "" && p.GameID != g.GameID {
		// Finish for a match that has already been replaced: a deliberate no-op
		// (testdata/fixtures/stale_and_noop.json pins it). A replaced game never
		// reaches the ledger, so the matching finish must not either.
		return nil
	}
	if p.Winners == nil {
		// Absent or null winners is a truncated payload. Only an explicit [] books
		// a draw, and the finish slot cannot be rewritten to undo a wrong one.
		return errors.New("domain: GAME_FINISHED missing winners")
	}
	for _, w := range p.Winners {
		if !validEntityKey(w) {
			return fmt.Errorf("domain: GAME_FINISHED invalid winner %q", w)
		}
	}
	for k := range p.FinalScores {
		if forbiddenKey(k) {
			return fmt.Errorf("domain: GAME_FINISHED forbidden final_scores key %q", k)
		}
	}
	if err := validateTeams(p.Teams); err != nil {
		return err
	}
	if !claimLWW(s, "finish:"+g.GameID, ev.EventID) {
		return nil
	}
	winners := append([]string{}, p.Winners...)
	scores := map[string]float64{}
	if p.FinalScores != nil {
		for k, v := range p.FinalScores {
			scores[k] = v
		}
	}
	teams := make([]Team, 0, len(p.Teams))
	for _, team := range p.Teams {
		teams = append(teams, Team{
			ID:      team.ID,
			Name:    team.Name,
			Color:   team.Color,
			Members: append([]string{}, team.Members...),
		})
	}
	s.CompletedGames = append(s.CompletedGames, &CompletedGame{
		GameID:      g.GameID,
		TemplateID:  g.TemplateID,
		Engine:      g.Engine,
		Title:       g.Title,
		Winners:     winners,
		FinalScores: scores,
		FinishedAt:  p.FinishedAt,
		Teams:       teams,
	})

	isWinner := make(map[string]bool, len(winners))
	for _, w := range winners {
		isWinner[w] = true
	}
	// The ledger books the union of participants and winners: a winner listed
	// outside participants (allowed -- GAME_STARTED does not require membership)
	// must still count, or the evening ledger silently under-counts and the
	// finish slot cannot be rewritten afterwards.
	booked := make(map[string]bool, len(g.Participants)+len(winners))
	book := func(pid string) {
		st, ok := s.EveningLedger[pid]
		if !ok {
			st = &EveningStats{}
			s.EveningLedger[pid] = st
		}
		st.GamesPlayed++
		switch {
		case len(winners) == 0:
			st.Draws++
		case isWinner[pid]:
			st.Wins++
		default:
			st.Losses++
		}
	}
	for _, pid := range g.Participants {
		if !booked[pid] {
			booked[pid] = true
			book(pid)
		}
	}
	for _, w := range winners {
		if !booked[w] {
			booked[w] = true
			book(w)
		}
	}
	s.ActiveGame = nil
	return nil
}

// Table-scale bounds on the archived composition. A partnership game has a
// handful of teams; an unbounded archive would grow every snapshot of the room.
const (
	maxArchivedTeams = 8
	maxTeamMembers   = 16
)

// validateTeams checks the archived composition before the finish slot is
// claimed, so a malformed archive cannot consume it and drop the corrected
// finish that follows. A team id becomes a score-cell key during play, so it is
// held to the same rule as a player id: non-empty, no prototype member, and no
// ':' (which separates the components of every LWW path).
func validateTeams(teams []Team) error {
	if len(teams) > maxArchivedTeams {
		return fmt.Errorf("domain: GAME_FINISHED accepts at most %d teams", maxArchivedTeams)
	}
	for _, team := range teams {
		if team.ID == "" || forbiddenKey(team.ID) {
			return fmt.Errorf("domain: GAME_FINISHED invalid team id %q", team.ID)
		}
		if len(team.Members) > maxTeamMembers {
			return fmt.Errorf("domain: GAME_FINISHED team %q accepts at most %d members", team.ID, maxTeamMembers)
		}
		for _, member := range team.Members {
			if member == "" || forbiddenKey(member) {
				return fmt.Errorf("domain: GAME_FINISHED invalid team member %q", member)
			}
		}
	}
	return nil
}

// maxPresets bounds a room's saved house rules. The list is a night's working
// set, not a library: presets evaporate with the room, and an unbounded map would
// grow every snapshot. The 51st save is refused explicitly rather than silently
// evicting somebody's rules.
const maxPresets = 50

func applyPresetUpsert(s *RoomState, ev ScoreEvent) error {
	var p presetUpsertPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	// A preset name is a map key and an LWW path component, so it is held to the
	// same rule as a player id.
	if p.Name == "" || forbiddenKey(p.Name) {
		return fmt.Errorf("domain: PRESET_UPSERT invalid preset name %q", p.Name)
	}
	engine, err := engineOrDefault(p.Engine)
	if err != nil {
		return err
	}
	if _, exists := s.Presets[p.Name]; !exists && len(s.Presets) >= maxPresets {
		return fmt.Errorf("domain: PRESET_UPSERT a room holds at most %d presets", maxPresets)
	}
	if !claimLWW(s, "preset:"+p.Name, ev.EventID) {
		return nil
	}
	config := map[string]any{}
	if p.Config != nil {
		config = p.Config
	}
	s.Presets[p.Name] = &GamePreset{Name: p.Name, Engine: engine, Config: config}
	return nil
}

func applyPresetDelete(s *RoomState, ev ScoreEvent) error {
	var p presetDeletePayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	if p.Name == "" || forbiddenKey(p.Name) {
		return fmt.Errorf("domain: PRESET_DELETE invalid preset name %q", p.Name)
	}
	// The delete claims the same slot an upsert does, so a stale save flushed
	// afterwards cannot resurrect the preset. A genuinely newer save can.
	if !claimLWW(s, "preset:"+p.Name, ev.EventID) {
		return nil
	}
	delete(s.Presets, p.Name)
	return nil
}

// Table-scale bounds on a clock: a day of remaining time, an hour of increment,
// and a wall-clock timestamp before 2100. A press writes the whole snapshot, so
// the three fields are required together -- a partial write could leave a clock
// running against a stale remainder.
const (
	maxClockRemainingMS = 86_400_000
	maxClockIncrementMS = 3_600_000
	maxClockStartedAt   = 4_102_444_800_000
)

func applyClockSet(s *RoomState, ev ScoreEvent) error {
	g := s.ActiveGame
	if g == nil {
		return nil
	}
	var p clockSetPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	if p.PlayerID == "" || forbiddenKey(p.PlayerID) {
		return fmt.Errorf("domain: CLOCK_SET invalid player_id %q", p.PlayerID)
	}
	if p.RemainingMS == nil || p.StartedAt == nil || p.IncrementMS == nil {
		return errors.New("domain: CLOCK_SET requires remaining_ms, started_at and increment_ms")
	}
	if *p.RemainingMS < 0 || *p.RemainingMS > maxClockRemainingMS {
		return fmt.Errorf("domain: CLOCK_SET remaining_ms %d out of range", *p.RemainingMS)
	}
	if *p.IncrementMS < 0 || *p.IncrementMS > maxClockIncrementMS {
		return fmt.Errorf("domain: CLOCK_SET increment_ms %d out of range", *p.IncrementMS)
	}
	if *p.StartedAt < 0 || *p.StartedAt > maxClockStartedAt {
		return fmt.Errorf("domain: CLOCK_SET started_at %d out of range", *p.StartedAt)
	}
	if !claimLWW(s, "clock:"+g.GameID+":"+p.PlayerID, ev.EventID) {
		return nil
	}
	g.Clocks[p.PlayerID] = &Clock{
		RemainingMS: *p.RemainingMS,
		StartedAt:   *p.StartedAt,
		IncrementMS: *p.IncrementMS,
	}
	return nil
}

// Table-scale bounds on a tournament: a draw of at most 32, at most 16 swiss
// rounds, and at most 256 recorded results. The pairings are derived, so the
// reducer only has to keep the declaration and the results honest.
const (
	maxBracketPlayers = 32
	maxBracketRounds  = 16
	maxBracketResults = 256
)

func bracketFormatOK(format string) bool {
	return format == "single" || format == "double" || format == "swiss"
}

func applyBracketSet(s *RoomState, ev ScoreEvent) error {
	var p bracketSetPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	if !bracketFormatOK(p.Format) {
		return fmt.Errorf("domain: BRACKET_SET unknown format %q", p.Format)
	}
	if len(p.Players) < 2 || len(p.Players) > maxBracketPlayers {
		return fmt.Errorf("domain: BRACKET_SET needs 2 to %d players", maxBracketPlayers)
	}
	seen := map[string]bool{}
	for _, id := range p.Players {
		if id == "" || forbiddenKey(id) {
			return fmt.Errorf("domain: BRACKET_SET invalid player id %q", id)
		}
		if seen[id] {
			return fmt.Errorf("domain: BRACKET_SET player %q appears twice", id)
		}
		seen[id] = true
	}
	rounds := 0
	if p.Rounds != nil {
		rounds = *p.Rounds
	}
	if p.Format == "swiss" {
		if rounds < 1 || rounds > maxBracketRounds {
			return fmt.Errorf("domain: BRACKET_SET swiss needs 1 to %d rounds", maxBracketRounds)
		}
	} else if rounds != 0 {
		return errors.New("domain: BRACKET_SET an elimination bracket declares no round count")
	}
	if !claimLWW(s, "bracket", ev.EventID) {
		return nil
	}
	// A new declaration is a new tournament: the results of the old one do not
	// carry over into a different draw.
	s.Bracket = &Bracket{
		Format:  p.Format,
		Players: append([]string{}, p.Players...),
		Rounds:  rounds,
		Results: map[string]string{},
	}
	// Match ids are deterministic, so the next draw reuses the same claim paths.
	// Leaving the old claims would silently drop a genuinely new result whose
	// ULID is lower -- reachable with a phone whose clock runs behind.
	for path := range s.LWW {
		if strings.HasPrefix(path, "bracketresult:") {
			delete(s.LWW, path)
		}
	}
	return nil
}

func applyBracketResult(s *RoomState, ev ScoreEvent) error {
	b := s.Bracket
	if b == nil {
		return nil
	}
	var p bracketResultPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	if p.MatchID == "" || forbiddenKey(p.MatchID) {
		return fmt.Errorf("domain: BRACKET_RESULT invalid match_id %q", p.MatchID)
	}
	if p.Winner == "" || forbiddenKey(p.Winner) {
		return fmt.Errorf("domain: BRACKET_RESULT invalid winner %q", p.Winner)
	}
	inDraw := false
	for _, id := range b.Players {
		if id == p.Winner {
			inDraw = true
			break
		}
	}
	if !inDraw {
		return fmt.Errorf("domain: BRACKET_RESULT winner %q is not in the draw", p.Winner)
	}
	if _, exists := b.Results[p.MatchID]; !exists && len(b.Results) >= maxBracketResults {
		return fmt.Errorf("domain: BRACKET_RESULT a bracket holds at most %d results", maxBracketResults)
	}
	if !claimLWW(s, "bracketresult:"+p.MatchID, ev.EventID) {
		return nil
	}
	b.Results[p.MatchID] = p.Winner
	return nil
}

// ensureRound returns the round entry, creating it if absent. Maps are
// normalised because state arriving from bbolt or a hand-written fixture may
// carry nulls where the constructors always wrote {}.
func ensureRound(g *ActiveGame, n int) *RoundData {
	for _, rd := range g.Rounds {
		if rd.Round == n {
			normalizeRound(rd)
			return rd
		}
	}
	rd := newRoundData(n)
	g.Rounds = append(g.Rounds, rd)
	return rd
}

func normalizeRound(rd *RoundData) {
	if rd.Scores == nil {
		rd.Scores = map[string]float64{}
	}
	if rd.Bids == nil {
		rd.Bids = map[string]int{}
	}
	if rd.Tricks == nil {
		rd.Tricks = map[string]int{}
	}
	if rd.Notes == nil {
		rd.Notes = map[string]string{}
	}
}

// engineOrDefault maps an omitted engine to the default and rejects anything
// outside the catalog, so a typo cannot silently fall through to round-ledger
// scoring in the switch inside applyScoreWrite.
func engineOrDefault(engine string) (string, error) {
	switch engine {
	case "":
		return EngineRoundLedger, nil
	case EngineRoundLedger, EngineBidAndTrick, EngineLiveCounter, EngineCategoryTally, EngineFreeform, EngineBank:
		return engine, nil
	}
	return "", fmt.Errorf("domain: unknown engine %q", engine)
}

// finishedGame reports whether a match is already archived, which is what stops a
// re-announced GAME_STARTED from resurrecting it and counting the night twice.
func finishedGame(s *RoomState, gameID string) bool {
	for _, cg := range s.CompletedGames {
		if cg.GameID == gameID {
			return true
		}
	}
	return false
}

func isJSONNull(raw json.RawMessage) bool {
	return len(raw) == 0 || string(raw) == "null"
}

// jsonAsInt accepts only a non-negative integer that both a Go int and a JS
// number hold exactly, so a bid/trick correction is never silently narrowed.
// shortcut: the ceiling is a representability bound, not a game rule -- a
// template's real trick limit lives in its config and is not enforced here.
func jsonAsInt(raw json.RawMessage) (int, bool) {
	var f float64
	if err := json.Unmarshal(raw, &f); err != nil {
		return 0, false
	}
	if f < 0 || f > math.MaxInt32 || f != math.Trunc(f) {
		return 0, false
	}
	return int(f), true
}

func jsonAsString(raw json.RawMessage) (string, bool) {
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return "", false
	}
	return s, true
}
