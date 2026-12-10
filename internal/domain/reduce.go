package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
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

func applyPlayerUpsert(s *RoomState, ev ScoreEvent) error {
	var p playerUpsertPayload
	if err := decodePayload(ev, &p); err != nil {
		return err
	}
	id := p.Player.ID
	if id == "" {
		return errors.New("domain: PLAYER_UPSERT missing player id")
	}
	pl, ok := s.Roster[id]
	if !ok {
		pl = &Player{ID: id, Active: true}
		s.Roster[id] = pl
		s.PlayerOrder = append(s.PlayerOrder, id)
	}
	if _, ok := s.EveningLedger[id]; !ok {
		s.EveningLedger[id] = &EveningStats{}
	}
	if p.Player.Name != nil && claimLWW(s, "player:"+id+":name", ev.EventID) {
		pl.Name = *p.Player.Name
	}
	if p.Player.Color != nil && claimLWW(s, "player:"+id+":color", ev.EventID) {
		pl.Color = *p.Player.Color
	}
	if p.Player.Active != nil && claimLWW(s, "player:"+id+":active", ev.EventID) {
		pl.Active = *p.Player.Active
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
	engine, err := engineOrDefault(p.Engine)
	if err != nil {
		return err
	}
	if finishedGame(s, p.GameID) {
		// A reconnect re-announcing a match that already finished is a no-op, not
		// an error: finishing it a second time would double-count the ledger.
		return nil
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
	round := g.CurrentRound
	if p.Round != nil {
		round = *p.Round
	}
	if round < 1 {
		return fmt.Errorf("domain: SCORE write round %d must be positive", round)
	}
	// scoreWritePayload flattens an omitted number to 0, so presence is probed
	// separately: a missing delta/value is malformed, not a deliberate zero.
	// shortcut: drop this probe once scoreWritePayload's Delta/Value are *float64.
	var present struct {
		Delta *float64 `json:"delta"`
		Value *float64 `json:"value"`
	}
	if err := decodePayload(ev, &present); err != nil {
		return err
	}
	amount := present.Delta
	if isDelta {
		if amount == nil {
			return errors.New("domain: SCORE_DELTA missing delta")
		}
	} else {
		amount = present.Value
		if amount == nil {
			return errors.New("domain: SCORE_SET missing value")
		}
	}
	track := "score"
	if p.Track != nil {
		track = *p.Track
	}

	// shortcut: SCORE_DELTA skips claimLWW on purpose. Deltas are a commutative
	// sum (testdata/fixtures/delta_commutativity.json), so ordering them by
	// event_id would drop a concurrent tap whose ULID sorts lower; exactly-once
	// delivery is the transport's job. Revisit only if the transport redelivers.
	switch g.Engine {
	case EngineLiveCounter:
		if !isDelta && !claimLWW(s, "num:"+g.GameID+":c:"+p.PlayerID+":"+track, ev.EventID) {
			return nil
		}
		bumpTrack(g.Counters, p.PlayerID, track, *amount, isDelta)
	case EngineCategoryTally:
		if !isDelta && !claimLWW(s, "num:"+g.GameID+":k:"+p.PlayerID+":"+track, ev.EventID) {
			return nil
		}
		bumpTrack(g.Categories, p.PlayerID, track, *amount, isDelta)
	default:
		cell := fmt.Sprintf("num:%s:r:%d:%s", g.GameID, round, p.PlayerID)
		if !isDelta && !claimLWW(s, cell, ev.EventID) {
			return nil
		}
		rd := ensureRound(g, round)
		if isDelta {
			rd.Scores[p.PlayerID] += *amount
		} else {
			rd.Scores[p.PlayerID] = *amount
		}
	}
	return nil
}

func bumpTrack(m map[string]map[string]float64, pid, track string, amount float64, isDelta bool) {
	inner := m[pid]
	if inner == nil {
		inner = map[string]float64{}
		m[pid] = inner
	}
	if isDelta {
		inner[track] += amount
	} else {
		inner[track] = amount
	}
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
		// Finish for a match that has already been replaced.
		return nil
	}
	if p.Winners == nil {
		// Absent or null winners is a truncated payload. Only an explicit [] books
		// a draw, and the finish slot cannot be rewritten to undo a wrong one.
		return errors.New("domain: GAME_FINISHED missing winners")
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
	s.CompletedGames = append(s.CompletedGames, &CompletedGame{
		GameID:      g.GameID,
		TemplateID:  g.TemplateID,
		Title:       g.Title,
		Winners:     winners,
		FinalScores: scores,
		FinishedAt:  p.FinishedAt,
	})

	isWinner := make(map[string]bool, len(winners))
	for _, w := range winners {
		isWinner[w] = true
	}
	for _, pid := range g.Participants {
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
	s.ActiveGame = nil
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
	case EngineRoundLedger, EngineBidAndTrick, EngineLiveCounter, EngineCategoryTally, EngineFreeform:
		return engine, nil
	}
	return "", fmt.Errorf("domain: GAME_STARTED unknown engine %q", engine)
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
