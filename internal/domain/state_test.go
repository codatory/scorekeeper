package domain

import (
	"encoding/json"
	"math"
	"testing"
)

// A snapshot read back from bbolt is arbitrary JSON, so a null where the
// constructors always wrote a value is reachable. Normalize advertises that the
// reducer never meets a nil, which means the nulls one level down have to be
// repaired too -- otherwise room load panics instead of degrading.
func TestNormalizeRepairsNestedNulls(t *testing.T) {
	var state RoomState
	raw := `{"room_code":"ABCD","roster":{"p_ana":null},"evening_ledger":{"p_ana":null},
		"completed_games":[null],"active_game":{"engine":"round_ledger",
		"rounds":[null],"counters":{"p_ana":null},"categories":{"p_ana":null}}}`
	if err := json.Unmarshal([]byte(raw), &state); err != nil {
		t.Fatal(err)
	}

	got := Normalize(&state)

	if pl := got.Roster["p_ana"]; pl == nil {
		t.Error("roster value is still nil; applyPlayerUpsert would panic on it")
	} else if pl.ID != "p_ana" {
		t.Errorf("roster value ID = %q, want the key it is filed under", pl.ID)
	}
	if got.EveningLedger["p_ana"] == nil {
		t.Error("evening ledger value is still nil")
	}
	if len(got.CompletedGames) != 1 || got.CompletedGames[0] == nil {
		t.Fatalf("completed_games = %+v, want one non-nil entry", got.CompletedGames)
	}
	if got.CompletedGames[0].Winners == nil || got.CompletedGames[0].FinalScores == nil {
		t.Error("the repaired completed game still carries nil maps")
	}
	g := got.ActiveGame
	if g == nil {
		t.Fatal("active game vanished")
	}
	if len(g.Rounds) != 1 || g.Rounds[0] == nil {
		t.Fatalf("rounds = %+v, want one non-nil round", g.Rounds)
	}
	if g.Rounds[0].Scores == nil || g.Rounds[0].Bids == nil || g.Rounds[0].Tricks == nil || g.Rounds[0].Notes == nil {
		t.Error("the repaired round still carries nil maps")
	}
	if g.Counters["p_ana"] == nil {
		t.Error("counters value is still nil; a write to it panics")
	}
	if g.Categories["p_ana"] == nil {
		t.Error("categories value is still nil; a write to it panics")
	}
}

// The repaired state must also survive the fold that a room load runs on top of
// it, which is where a nil round element used to panic.
func TestNormalizedStateFolds(t *testing.T) {
	var state RoomState
	raw := `{"room_code":"ABCD","active_game":{"game_id":"g_1","engine":"round_ledger",
		"participants":["p_ana"],"rounds":[null]}}`
	if err := json.Unmarshal([]byte(raw), &state); err != nil {
		t.Fatal(err)
	}
	ev := ScoreEvent{
		EventID:  "01JFOLD000000000000000000",
		RoomCode: "ABCD",
		Type:     EvtScoreDelta,
		Payload:  json.RawMessage(`{"round":1,"player_id":"p_ana","delta":2}`),
	}
	if _, err := Fold(Normalize(&state), []ScoreEvent{ev}); err != nil {
		t.Fatalf("fold after Normalize: %v", err)
	}
}

// encoding/json refuses NaN and ±Inf, and accumulated deltas can overflow to one
// (1e308 twice is +Inf). A state that cannot be marshalled used to panic every
// read and every compaction of the room.
func TestCloneSurvivesNonFiniteScores(t *testing.T) {
	state := NewRoomState("ABCD")
	state.ActiveGame = &ActiveGame{
		GameID:   "g_1",
		Engine:   EngineRoundLedger,
		Rounds:   []*RoundData{{Round: 1, Scores: map[string]float64{"p_ana": math.Inf(1)}}},
		Counters: map[string]map[string]float64{"p_ana": {"life": math.NaN()}},
		Config:   map[string]any{"drift": math.Inf(-1)},
	}
	if _, err := json.Marshal(state); err == nil {
		t.Fatal("the fixture is not actually unmarshalable, so it proves nothing")
	}

	clone := state.Clone()

	if got := clone.ActiveGame.Rounds[0].Scores["p_ana"]; math.IsInf(got, 0) || math.IsNaN(got) {
		t.Errorf("cloned score = %v, want a finite stand-in", got)
	}
	if got := clone.ActiveGame.Counters["p_ana"]["life"]; math.IsNaN(got) {
		t.Error("cloned counter is still NaN")
	}
	if got, ok := clone.ActiveGame.Config["drift"].(float64); ok && math.IsInf(got, 0) {
		t.Error("cloned config value is still -Inf")
	}

	// Asking for a copy must never rewrite the live state: the receiver keeps
	// its (unusable) values and only the clone comes back repaired.
	if got := state.ActiveGame.Rounds[0].Scores["p_ana"]; !math.IsInf(got, 1) {
		t.Errorf("receiver score = %v, want the original +Inf left untouched", got)
	}
	if got := state.ActiveGame.Counters["p_ana"]["life"]; !math.IsNaN(got) {
		t.Errorf("receiver counter = %v, want the original NaN left untouched", got)
	}
	if got, ok := state.ActiveGame.Config["drift"].(float64); !ok || !math.IsInf(got, 0) {
		t.Error("receiver config value was rewritten; Clone must not touch the receiver")
	}
}

// Fold documents that the state it returns on error is partially applied. The
// events before the offender really did mutate it, so a caller that keeps the
// result is publishing a half-applied room.
func TestFoldLeavesEarlierEventsAppliedOnError(t *testing.T) {
	state := NewRoomState("ABCD")
	// The ids decide the fold order, so the good one has to sort first.
	bad := ScoreEvent{
		EventID:  "01JZZZZZZZZZZZZZZZZZZZZZZZ",
		RoomCode: "ABCD",
		Type:     "NOT_A_REAL_EVENT",
	}
	good := ScoreEvent{
		EventID: "01JAAAAAAAAAAAAAAAAAAAAAAA", RoomCode: "ABCD", Type: EvtPlayerUpsert,
		Payload: json.RawMessage(`{"player":{"id":"p_ana","name":"Ana"}}`),
	}
	got, err := Fold(state, []ScoreEvent{good, bad})
	if err == nil {
		t.Fatal("the bad event folded")
	}
	if got.Roster["p_ana"] == nil {
		t.Error("Fold rolled back the earlier event; the documented contract is partial application")
	}
}
