package domain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// fixture is the shared contract: testdata/fixtures/*.json is consumed by this
// test and by web/src/domain/__tests__/parity.test.ts, so a reducer change that
// only lands on one side fails here.
type fixture struct {
	Name          string          `json:"name"`
	Description   string          `json:"description"`
	InitialState  *RoomState      `json:"initial_state"`
	Events        []ScoreEvent    `json:"events"`
	ExpectedState json.RawMessage `json:"expected_state"`

	// Rejects are folded one at a time onto a fresh copy of InitialState. Each must
	// fail with the state byte-identical to before, so a malformed event provably
	// cannot consume an LWW slot or write a phantom cell.
	Rejects []ScoreEvent `json:"rejects"`
}

func loadFixtures(t *testing.T) []fixture {
	t.Helper()
	dir, err := filepath.Abs(filepath.Join("..", "..", "testdata", "fixtures"))
	if err != nil {
		t.Fatal(err)
	}
	files, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(files) == 0 {
		t.Fatalf("no fixtures found in %s", dir)
	}
	out := make([]fixture, 0, len(files))
	for _, path := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		var fx fixture
		if err := json.Unmarshal(raw, &fx); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		if fx.Name == "" {
			t.Fatalf("%s: fixture is missing a name", path)
		}
		out = append(out, fx)
	}
	return out
}

// foldFixture reproduces the fast-join path: a compacted snapshot (when the
// fixture has one) plus the trailing events on top of it.
func foldFixture(t *testing.T, fx fixture) *RoomState {
	t.Helper()
	var state *RoomState
	if fx.InitialState != nil {
		state = Normalize(fx.InitialState)
	} else {
		if len(fx.Events) == 0 {
			t.Fatalf("%s: fixture has neither an initial state nor events", fx.Name)
		}
		state = NewRoomState(fx.Events[0].RoomCode)
	}
	got, err := Fold(state, fx.Events)
	if err != nil {
		t.Fatalf("%s: fold: %v", fx.Name, err)
	}
	return got
}

func pretty(raw json.RawMessage) string {
	var buf bytes.Buffer
	if err := json.Indent(&buf, raw, "", "  "); err != nil {
		return string(raw)
	}
	return buf.String()
}

func TestFixtureParity(t *testing.T) {
	for _, fx := range loadFixtures(t) {
		fx := fx
		t.Run(fx.Name, func(t *testing.T) {
			got := foldFixture(t, fx)
			gotJSON, err := json.Marshal(got)
			if err != nil {
				t.Fatal(err)
			}
			// Compare as generic JSON values: both sides then agree on number
			// typing and neither cares about object key order.
			var actual, want any
			if err := json.Unmarshal(gotJSON, &actual); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(fx.ExpectedState, &want); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(actual, want) {
				t.Errorf("reducer output diverged from fixture\n--- got ---\n%s\n--- want ---\n%s",
					pretty(gotJSON), pretty(fx.ExpectedState))
			}
		})
	}
}

// TestFixtureRejections pins the malformed-input half of the shared contract: the
// TypeScript harness reads the same `rejects` lists, so a validation rule that
// only lands on one side fails here.
func TestFixtureRejections(t *testing.T) {
	for _, fx := range loadFixtures(t) {
		fx := fx
		if len(fx.Rejects) == 0 {
			continue
		}
		if fx.InitialState == nil {
			t.Errorf("%s: a fixture with rejects must carry an initial_state", fx.Name)
			continue
		}
		base := Normalize(fx.InitialState)
		before, err := json.Marshal(base)
		if err != nil {
			t.Fatal(err)
		}
		for i, ev := range fx.Rejects {
			i, ev := i, ev
			t.Run(fmt.Sprintf("%s/%d_%s", fx.Name, i, ev.Type), func(t *testing.T) {
				after := base.Clone()
				if err := ApplyEvent(after, ev); err == nil {
					t.Fatalf("%s: reject #%d (%s) was accepted", fx.Name, i, ev.Type)
				}
				got, err := json.Marshal(after)
				if err != nil {
					t.Fatal(err)
				}
				if !bytes.Equal(before, got) {
					t.Errorf("%s: reject #%d (%s) changed the state\n--- before ---\n%s\n--- after ---\n%s",
						fx.Name, i, ev.Type, pretty(before), pretty(got))
				}
			})
		}
	}
}

// TestFixturesCoverEveryEventType keeps the corpus honest: a fixture set that
// quietly stops exercising one event type would otherwise pass forever.
func TestFixturesCoverEveryEventType(t *testing.T) {
	seen := map[string]int{}
	for _, fx := range loadFixtures(t) {
		for _, ev := range fx.Events {
			seen[ev.Type]++
		}
	}
	for _, typ := range []string{
		EvtPlayerUpsert, EvtGameStarted, EvtScoreDelta, EvtScoreSet,
		EvtRoundFieldSet, EvtRoundStateSet, EvtGameFinished,
		EvtPresetUpsert, EvtPresetDelete, EvtClockSet, EvtBracketSet, EvtBracketResult,
	} {
		if seen[typ] == 0 {
			t.Errorf("no fixture exercises %s", typ)
		}
	}
}

// TestCloneRoundTripFidelity guards the snapshot path: compaction stores a
// marshalled snapshot and later folds the tail onto the copy that comes back, so
// Clone must be byte-identical or the compacted state would drift.
func TestCloneRoundTripFidelity(t *testing.T) {
	for _, fx := range loadFixtures(t) {
		fx := fx
		t.Run(fx.Name, func(t *testing.T) {
			state := foldFixture(t, fx)
			original, err := json.Marshal(state)
			if err != nil {
				t.Fatal(err)
			}
			cloned, err := json.Marshal(state.Clone())
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(original, cloned) {
				t.Errorf("Clone drifted from the original state\n--- original ---\n%s\n--- clone ---\n%s",
					pretty(original), pretty(cloned))
			}
		})
	}
}
