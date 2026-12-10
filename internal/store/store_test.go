package store

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/codatory/scorekeeper/internal/domain"
)

func openTempStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(filepath.Join(t.TempDir(), "scorekeeper.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return st
}

func deltaEvent(id string, seq uint64, delta float64) domain.ScoreEvent {
	payload, _ := json.Marshal(map[string]any{"player_id": "p_ana", "round": 1, "delta": delta})
	return domain.ScoreEvent{
		EventID:  id,
		RoomCode: "K7M9",
		Seq:      seq,
		ActorID:  "cli_test",
		Type:     domain.EvtScoreDelta,
		Payload:  payload,
	}
}

func baseMeta(at time.Time) Meta {
	return Meta{RoomCode: "K7M9", Name: "Cabin", CreatedAt: at, LastActivityAt: at}
}

func TestAppendEventsAfterAndLoad(t *testing.T) {
	st := openTempStore(t)
	now := time.Now().UTC().Truncate(time.Millisecond)
	if err := st.Create(baseMeta(now)); err != nil {
		t.Fatal(err)
	}

	var events []domain.ScoreEvent
	for i := uint64(1); i <= 5; i++ {
		events = append(events, deltaEvent(string(rune('a'+i)), i, float64(i)))
	}
	meta := baseMeta(now)
	meta.NextSeq = 5
	if err := st.AppendMany("K7M9", meta, events); err != nil {
		t.Fatal(err)
	}

	tail, err := st.EventsAfter("K7M9", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(tail) != 5 {
		t.Fatalf("expected 5 events, got %d", len(tail))
	}
	if tail[0].Seq != 1 || tail[4].Seq != 5 {
		t.Errorf("events came back out of order: %d..%d", tail[0].Seq, tail[4].Seq)
	}

	after3, err := st.EventsAfter("K7M9", 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(after3) != 2 || after3[0].Seq != 4 {
		t.Errorf("EventsAfter(3) = %d events starting at %v", len(after3), after3)
	}

	loaded, err := st.Load("K7M9")
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Meta.NextSeq != 5 {
		t.Errorf("NextSeq = %d, want 5", loaded.Meta.NextSeq)
	}
	if loaded.State != nil {
		t.Error("a room that was never compacted should have no snapshot")
	}
	if len(loaded.Events) != 5 {
		t.Errorf("Load returned %d events, want 5", len(loaded.Events))
	}
}

func TestCompactDropsEventsAtOrBelowSnapSeq(t *testing.T) {
	st := openTempStore(t)
	now := time.Now().UTC()
	if err := st.Create(baseMeta(now)); err != nil {
		t.Fatal(err)
	}
	var events []domain.ScoreEvent
	for i := uint64(1); i <= 5; i++ {
		events = append(events, deltaEvent(string(rune('a'+i)), i, 1))
	}
	meta := baseMeta(now)
	meta.NextSeq = 5
	if err := st.AppendMany("K7M9", meta, events); err != nil {
		t.Fatal(err)
	}

	snapshot := domain.NewRoomState("K7M9")
	snapshot.Name = "Folded"
	meta.SnapSeq = 3
	if err := st.Compact("K7M9", meta, snapshot, []string{"a", "b", "c"}); err != nil {
		t.Fatal(err)
	}

	kept, err := st.EventsAfter("K7M9", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(kept) != 2 || kept[0].Seq != 4 {
		t.Fatalf("events <= snap_seq survived: %+v", kept)
	}

	loaded, err := st.Load("K7M9")
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Meta.SnapSeq != 3 {
		t.Errorf("SnapSeq = %d, want 3", loaded.Meta.SnapSeq)
	}
	if loaded.State == nil || loaded.State.Name != "Folded" {
		t.Errorf("snapshot did not round-trip: %+v", loaded.State)
	}
	if len(loaded.Seen) != 3 || loaded.Seen[2] != "c" {
		t.Errorf("replay ring did not round-trip: %v", loaded.Seen)
	}
}

func TestCreateRejectsDuplicateAndMissingLookups(t *testing.T) {
	st := openTempStore(t)
	now := time.Now().UTC()
	if err := st.Create(baseMeta(now)); err != nil {
		t.Fatal(err)
	}
	if err := st.Create(baseMeta(now)); !errors.Is(err, ErrRoomExists) {
		t.Errorf("second Create = %v, want ErrRoomExists", err)
	}
	if _, err := st.Load("ZZZZ"); !errors.Is(err, ErrRoomNotFound) {
		t.Errorf("Load of unknown room = %v, want ErrRoomNotFound", err)
	}
	if ok, err := st.Exists("ZZZZ"); err != nil || ok {
		t.Errorf("Exists(ZZZZ) = %v, %v", ok, err)
	}
}

func TestDeleteOlderThanPurgesExpiredRooms(t *testing.T) {
	st := openTempStore(t)
	now := time.Now().UTC()
	fresh := baseMeta(now)
	fresh.RoomCode = "K7M9"
	stale := baseMeta(now.Add(-20 * time.Hour))
	stale.RoomCode = "Q4T2"
	if err := st.Create(fresh); err != nil {
		t.Fatal(err)
	}
	if err := st.Create(stale); err != nil {
		t.Fatal(err)
	}

	gone, err := st.DeleteOlderThan(now.Add(-18 * time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(gone) != 1 || gone[0] != "Q4T2" {
		t.Fatalf("DeleteOlderThan reported %v, want [Q4T2]", gone)
	}
	count, err := st.Count()
	if err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Errorf("Count = %d, want 1", count)
	}
}

func TestLoadAllReadsEveryRoom(t *testing.T) {
	st := openTempStore(t)
	now := time.Now().UTC()
	for _, code := range []string{"K7M9", "Q4T2", "TVWX"} {
		meta := baseMeta(now)
		meta.RoomCode = code
		if err := st.Create(meta); err != nil {
			t.Fatal(err)
		}
	}
	all, skipped, err := st.LoadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(skipped) > 0 {
		t.Fatalf("LoadAll skipped %v, want none", skipped)
	}
	if len(all) != 3 {
		t.Fatalf("LoadAll returned %d rooms, want 3", len(all))
	}
	if all["Q4T2"].Meta.RoomCode != "Q4T2" {
		t.Errorf("room keyed wrong: %+v", all["Q4T2"].Meta)
	}
}

// The durability path is the one place a silent corruption would be permanent:
// a replayed batch (or a stale meta) must not overwrite live events or roll
// NextSeq/SnapSeq back -- after which seq allocation reuses live numbers and
// the compact-time sanity checks still pass.
func TestAppendManyRefusesReplaysAndRegression(t *testing.T) {
	st := openTempStore(t)
	now := time.Now().UTC().Truncate(time.Millisecond)
	if err := st.Create(baseMeta(now)); err != nil {
		t.Fatal(err)
	}

	events := []domain.ScoreEvent{deltaEvent("aa", 1, 1), deltaEvent("ab", 2, 2)}
	meta := baseMeta(now)
	meta.NextSeq = 2
	if err := st.AppendMany("K7M9", meta, events); err != nil {
		t.Fatal(err)
	}

	// A replayed batch: the keys are taken, and overwriting them would hide the
	// fact that the original write landed.
	if err := st.AppendMany("K7M9", meta, events); err == nil {
		t.Fatal("a replayed batch was accepted")
	}

	// A stale meta must not roll the watermark back either.
	staleMeta := baseMeta(now)
	staleMeta.NextSeq = 1
	if err := st.AppendMany("K7M9", staleMeta, []domain.ScoreEvent{deltaEvent("ac", 3, 3)}); err == nil {
		t.Fatal("a regressed meta was accepted")
	}

	// The guard left the stored state intact.
	loaded, err := st.Load("K7M9")
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Meta.NextSeq != 2 || len(loaded.Events) != 2 {
		t.Errorf("after the refusals: next_seq=%d events=%d, want 2 and 2", loaded.Meta.NextSeq, len(loaded.Events))
	}
}
