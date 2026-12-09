package domain

import (
	"encoding/json"
	"strings"
	"testing"
)

func ev(t *testing.T, id string, seq uint64, typ string, payload string) ScoreEvent {
	t.Helper()
	return ScoreEvent{
		EventID:  id,
		RoomCode: "K7M9",
		Seq:      seq,
		ActorID:  "cli_test",
		Type:     typ,
		Payload:  json.RawMessage(payload),
	}
}

func TestSortEventsCanonicalOrder(t *testing.T) {
	events := []ScoreEvent{
		ev(t, "01J0M9VBVD5VP1TWHTF4QP2QD4", 2, EvtScoreDelta, `{}`),
		ev(t, "01J0HDTM57Z2FHNDC6H34A6GZF", 0, EvtScoreDelta, `{}`),
		ev(t, "01J0BFCP54QGG1Y6G6115HP2SJ", 0, EvtScoreDelta, `{}`),
		ev(t, "01J0QDH6RSWS898A334NE3D9ZK", 1, EvtScoreDelta, `{}`),
	}
	SortEvents(events)

	want := []string{
		"01J0BFCP54QGG1Y6G6115HP2SJ",
		"01J0HDTM57Z2FHNDC6H34A6GZF",
		"01J0QDH6RSWS898A334NE3D9ZK",
		"01J0M9VBVD5VP1TWHTF4QP2QD4",
	}
	for i := range want {
		if events[i].EventID != want[i] {
			t.Errorf("position %d: got %s want %s", i, events[i].EventID, want[i])
		}
	}
}

func TestFoldLeavesCallerSliceAlone(t *testing.T) {
	events := []ScoreEvent{
		ev(t, "01J000000000000000000000B", 5, EvtScoreDelta, `{}`),
		ev(t, "01J000000000000000000000A", 4, EvtScoreDelta, `{}`),
	}
	if _, err := Fold(NewRoomState("K7M9"), events); err != nil {
		t.Fatal(err)
	}
	if events[0].EventID != "01J000000000000000000000B" {
		t.Error("Fold sorted the caller's slice in place")
	}
}

func TestApplyEventUnknownType(t *testing.T) {
	err := ApplyEvent(NewRoomState("K7M9"), ev(t, "01J000000000000000000000A", 1, "TELEPORT", `{}`))
	if err == nil {
		t.Fatal("expected an error for an unknown event type")
	}
}

func TestEmptyPayloadIsTotal(t *testing.T) {
	// A frame that omits payload entirely must not panic the fold.
	state := NewRoomState("K7M9")
	if err := ApplyEvent(state, ScoreEvent{EventID: "01J000000000000000000000A", RoomCode: "K7M9", Seq: 1, Type: EvtRoundStateSet}); err != nil {
		t.Fatalf("empty payload: %v", err)
	}
}

func TestGenerateRoomCode(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 500; i++ {
		code, err := GenerateRoomCode()
		if err != nil {
			t.Fatal(err)
		}
		if !ValidRoomCode(code) {
			t.Fatalf("generated an invalid code %q", code)
		}
		if strings.ContainsAny(code, "ILOU") {
			t.Fatalf("code %q contains an ambiguous glyph", code)
		}
		seen[code] = true
	}
	// 32^4 is ~1M, so 500 draws colliding more than a handful of times would mean
	// a broken generator rather than bad luck.
	if len(seen) < 450 {
		t.Errorf("only %d distinct codes from 500 draws", len(seen))
	}
}

func TestValidRoomCodeRejects(t *testing.T) {
	for _, bad := range []string{"", "K7M", "K7M99", "K7M9 ", "ILOU", "k7m9"} {
		if ValidRoomCode(bad) {
			t.Errorf("accepted %q", bad)
		}
	}
	for _, good := range []string{"K7M9", "0000", "WXYZ"} {
		if !ValidRoomCode(good) {
			t.Errorf("rejected %q", good)
		}
	}
}
