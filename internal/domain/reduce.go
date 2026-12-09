package domain

import (
	"encoding/json"
	"errors"
	"fmt"
)

// ErrUnknownEventType is returned for event types outside the catalog.
var ErrUnknownEventType = errors.New("domain: unknown event type")

// ApplyEvent folds a single event into state. It is a pure structural update:
// sums, assignments, roster growth and archiving -- never a scoring formula.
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
	if !claimLWW(s, "game:"+p.GameID+":start", ev.EventID) {
		return nil
	}
	// A match that is still active when a new one starts is dropped, not
	// archived: only GAME_FINISHED touches the evening ledger, so restarting a
	// half-played game can never double-count it.
	g := &ActiveGame{
		GameID:       p.GameID,
		TemplateID:   p.TemplateID,
		Engine:       engineOrDefault(p.Engine),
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
	round := g.CurrentRound
	if p.Round != nil {
		round = *p.Round
	}
	track := "score"
	if p.Track != nil {
		track = *p.Track
	}

	switch g.Engine {
	case EngineLiveCounter:
		if !isDelta && !claimLWW(s, "num:"+g.GameID+":c:"+p.PlayerID+":"+track, ev.EventID) {
			return nil
		}
		bumpTrack(g.Counters, p.PlayerID, track, p.Delta, p.Value, isDelta)
	case EngineCategoryTally:
		if !isDelta && !claimLWW(s, "num:"+g.GameID+":k:"+p.PlayerID+":"+track, ev.EventID) {
			return nil
		}
		bumpTrack(g.Categories, p.PlayerID, track, p.Delta, p.Value, isDelta)
	default:
		cell := fmt.Sprintf("num:%s:r:%d:%s", g.GameID, round, p.PlayerID)
		if !isDelta && !claimLWW(s, cell, ev.EventID) {
			return nil
		}
		rd := ensureRound(g, round)
		if isDelta {
			rd.Scores[p.PlayerID] += p.Delta
		} else {
			rd.Scores[p.PlayerID] = p.Value
		}
	}
	return nil
}

func bumpTrack(m map[string]map[string]float64, pid, track string, delta, value float64, isDelta bool) {
	inner := m[pid]
	if inner == nil {
		inner = map[string]float64{}
		m[pid] = inner
	}
	if isDelta {
		inner[track] += delta
	} else {
		inner[track] = value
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
		round := g.CurrentRound
		if p.Round != nil {
			round = *p.Round
		}
		if claimLWW(s, fmt.Sprintf("rs:%s:round:%d:cards", g.GameID, round), ev.EventID) {
			cards := *p.Cards
			ensureRound(g, round).Cards = &cards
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
	if !claimLWW(s, "finish:"+g.GameID, ev.EventID) {
		return nil
	}
	winners := []string{}
	if p.Winners != nil {
		winners = append(winners, p.Winners...)
	}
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

func engineOrDefault(engine string) string {
	if engine == "" {
		return EngineRoundLedger
	}
	return engine
}

func isJSONNull(raw json.RawMessage) bool {
	return len(raw) == 0 || string(raw) == "null"
}

func jsonAsInt(raw json.RawMessage) (int, bool) {
	var f float64
	if err := json.Unmarshal(raw, &f); err != nil {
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
