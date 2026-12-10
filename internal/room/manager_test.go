package room

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/codatory/scorekeeper/internal/domain"
	"github.com/codatory/scorekeeper/internal/protocol"
	"github.com/codatory/scorekeeper/internal/store"
)

// quiet keeps room lifecycle chatter out of `go test` output.
var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

// --- helpers --------------------------------------------------------------

// fakeSub is an in-memory Subscriber: the room logic never needs a socket.
type fakeSub struct {
	id       string
	readOnly bool
	mu       sync.Mutex
	frames   []protocol.ServerFrame
}

func (f *fakeSub) ID() string     { return f.id }
func (f *fakeSub) ReadOnly() bool { return f.readOnly }
func (f *fakeSub) Send(fr protocol.ServerFrame) {
	f.mu.Lock()
	f.frames = append(f.frames, fr)
	f.mu.Unlock()
}

func (f *fakeSub) sent() []protocol.ServerFrame {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]protocol.ServerFrame(nil), f.frames...)
}

func (f *fakeSub) eventCount() int {
	n := 0
	for _, fr := range f.sent() {
		if fr.Op == protocol.OpEvents {
			n += len(fr.Events)
		}
	}
	return n
}

// id builds a 26-character ULID-shaped id so ordering matches production.
func id(n int) string { return fmt.Sprintf("01JSCOREKEEPERTEST%010d", n) }

func playerEvent(n int, pid, name string) domain.ScoreEvent {
	payload, _ := json.Marshal(map[string]any{"player": map[string]any{"id": pid, "name": name}})
	return domain.ScoreEvent{EventID: id(n), RoomCode: "K7M9", ActorID: "cli_a", Type: domain.EvtPlayerUpsert, Payload: payload}
}

func startEvent(n int, gameID string) domain.ScoreEvent {
	payload, _ := json.Marshal(map[string]any{
		"game_id":      gameID,
		"template_id":  "oh_hell",
		"engine":       "round_ledger",
		"title":        "Oh Hell",
		"participants": []string{"p_ana", "p_bram"},
	})
	return domain.ScoreEvent{EventID: id(n), RoomCode: "K7M9", ActorID: "cli_a", Type: domain.EvtGameStarted, Payload: payload}
}

func deltaEvent(n int, pid string, delta float64) domain.ScoreEvent {
	payload, _ := json.Marshal(map[string]any{"player_id": pid, "delta": delta})
	return domain.ScoreEvent{EventID: id(n), RoomCode: "K7M9", ActorID: "cli_a", Type: domain.EvtScoreDelta, Payload: payload}
}

func finishEvent(n int, gameID string) domain.ScoreEvent {
	payload, _ := json.Marshal(map[string]any{"game_id": gameID, "winners": []string{"p_ana"}})
	return domain.ScoreEvent{EventID: id(n), RoomCode: "K7M9", ActorID: "cli_a", Type: domain.EvtGameFinished, Payload: payload}
}

// testStore opens a throwaway database that is closed with the test.
func testStore(t *testing.T) (*store.Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "scorekeeper.db")
	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return st, path
}

func testManager(t *testing.T, st *store.Store, tweak func(*Config)) *Manager {
	t.Helper()
	cfg := DefaultConfig()
	// Idle compaction off by default: tests that care about it opt back in, so a
	// stray timer cannot compact a tail mid-assertion.
	cfg.IdleCompaction = 0
	if tweak != nil {
		tweak(&cfg)
	}
	m, err := NewManager(st, cfg, quiet)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func mustCreate(t *testing.T, m *Manager) *Room {
	t.Helper()
	r, err := m.Create("Game night")
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func ingest(t *testing.T, r *Room, events ...domain.ScoreEvent) []domain.ScoreEvent {
	t.Helper()
	applied, err := r.Ingest(events)
	if err != nil {
		t.Fatal(err)
	}
	return applied
}

func anaScore(r *Room) float64 {
	st := r.State()
	if st.ActiveGame == nil || len(st.ActiveGame.Rounds) == 0 {
		return 0
	}
	return st.ActiveGame.Rounds[0].Scores["p_ana"]
}

// --- ingest, sequence and broadcast ---------------------------------------

func TestIngestAssignsSeqAndBroadcasts(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	r := mustCreate(t, m)

	sub := &fakeSub{id: "cli_tv"}
	if err := r.Join(sub); err != nil {
		t.Fatal(err)
	}

	// Append is the path a socket takes: ingest on the room, broadcast on the hub.
	applied, err := m.Append(r.Code(), []domain.ScoreEvent{deltaEvent(1, "p_ana", 3), deltaEvent(2, "p_ana", 4)})
	if err != nil {
		t.Fatal(err)
	}
	if len(applied) != 2 {
		t.Fatalf("applied %d events, want 2", len(applied))
	}
	if applied[0].Seq != 1 || applied[1].Seq != 2 {
		t.Errorf("seqs = %d,%d, want 1,2", applied[0].Seq, applied[1].Seq)
	}
	if got := r.Meta().NextSeq; got != 2 {
		t.Errorf("NextSeq = %d, want 2", got)
	}
	if sub.eventCount() != 2 {
		t.Errorf("subscriber received %d events, want 2", sub.eventCount())
	}
}

func TestResendOfKnownEventIDIsDropped(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	r := mustCreate(t, m)

	ingest(t, r, startEvent(1, "g_1"), deltaEvent(2, "p_ana", 5))
	// A client whose ACK was lost resends the same batch.
	repeat := ingest(t, r, startEvent(1, "g_1"), deltaEvent(2, "p_ana", 5))
	if len(repeat) != 0 {
		t.Fatalf("resend applied %d events, want 0", len(repeat))
	}
	if got := r.Meta().NextSeq; got != 2 {
		t.Errorf("NextSeq = %d after resend, want 2", got)
	}
	if got := anaScore(r); got != 5 {
		t.Errorf("p_ana = %v, want 5 (the commutative delta must not double)", got)
	}
}

func TestRejectedEventLeavesRoomUntouched(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	r := mustCreate(t, m)
	before := string(mustJSON(t, r.State()))

	bad := domain.ScoreEvent{EventID: id(9), RoomCode: "K7M9", ActorID: "cli_a", Type: "NOT_A_REAL_EVENT"}
	if _, err := r.Ingest([]domain.ScoreEvent{bad}); err == nil {
		t.Fatal("expected an unknown event type to be rejected")
	}
	if got := r.Meta().NextSeq; got != 0 {
		t.Errorf("NextSeq = %d after rejection, want 0", got)
	}
	if len(r.tail) != 0 {
		t.Errorf("tail kept a rejected event: %d entries", len(r.tail))
	}
	if after := string(mustJSON(t, r.State())); after != before {
		t.Errorf("state changed on rejection:\nbefore: %s\nafter:  %s", before, after)
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// --- compaction triggers --------------------------------------------------

func TestLifecycleBoundaryCompactsImmediately(t *testing.T) {
	st := mustStore(t)
	m := testManager(t, st, nil)
	r := mustCreate(t, m)

	ingest(t, r, startEvent(1, "g_1"))

	meta := r.Meta()
	if meta.SnapSeq != meta.NextSeq || meta.SnapSeq != 1 {
		t.Errorf("GAME_STARTED did not compact: snap_seq=%d next_seq=%d", meta.SnapSeq, meta.NextSeq)
	}
	if r.uncompacted != 0 {
		t.Errorf("uncompacted = %d, want 0", r.uncompacted)
	}
	if len(r.tail) != 0 {
		t.Errorf("compacted events survived in RAM: %d", len(r.tail))
	}
	tail, err := st.EventsAfter(r.Code(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(tail) != 0 {
		t.Errorf("compacted events survived in bbolt: %d", len(tail))
	}
}

func TestEventCountCompaction(t *testing.T) {
	st := mustStore(t)
	m := testManager(t, st, func(c *Config) { c.EventCompaction = 3 })
	r := mustCreate(t, m)

	ingest(t, r, startEvent(1, "g_1")) // lifecycle boundary compacts
	ingest(t, r, deltaEvent(2, "p_ana", 1), deltaEvent(3, "p_ana", 1))
	if r.uncompacted != 2 {
		t.Fatalf("uncompacted = %d, want 2", r.uncompacted)
	}
	ingest(t, r, deltaEvent(4, "p_ana", 1))
	if r.uncompacted != 0 {
		t.Errorf("the %d-event trigger did not fire: uncompacted=%d", 3, r.uncompacted)
	}
	tail, err := st.EventsAfter(r.Code(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(tail) != 0 {
		t.Errorf("bbolt tail after count-triggered compaction: %d events", len(tail))
	}
	if got := anaScore(r); got != 3 {
		t.Errorf("p_ana = %v, want 3", got)
	}
}

func TestIdleCompactionFiresAfterQuiet(t *testing.T) {
	st := mustStore(t)
	m := testManager(t, st, func(c *Config) { c.IdleCompaction = 25 * time.Millisecond })
	r := mustCreate(t, m)

	ingest(t, r, startEvent(1, "g_1"), deltaEvent(2, "p_ana", 2))
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if r.Meta().SnapSeq == r.Meta().NextSeq {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	meta := r.Meta()
	if meta.SnapSeq != meta.NextSeq {
		t.Fatalf("idle compaction did not run: snap_seq=%d next_seq=%d", meta.SnapSeq, meta.NextSeq)
	}
	tail, err := st.EventsAfter(r.Code(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(tail) != 0 {
		t.Errorf("idle compaction left %d events in bbolt", len(tail))
	}
}

func TestGameFinishedCompactsAndArchives(t *testing.T) {
	st := mustStore(t)
	m := testManager(t, st, nil)
	r := mustCreate(t, m)

	ingest(t, r, playerEvent(1, "p_ana", "Ana"), startEvent(2, "g_1"), deltaEvent(3, "p_ana", 9),
		finishEvent(4, "g_1"))

	meta := r.Meta()
	if meta.SnapSeq != 4 {
		t.Errorf("snap_seq = %d, want 4", meta.SnapSeq)
	}
	state := r.State()
	if state.ActiveGame != nil {
		t.Error("GAME_FINISHED should clear the active game")
	}
	if len(state.CompletedGames) != 1 {
		t.Fatalf("completed games = %d, want 1", len(state.CompletedGames))
	}
	if state.EveningLedger["p_ana"] == nil || state.EveningLedger["p_ana"].GamesPlayed == 0 {
		t.Errorf("evening ledger not credited: %+v", state.EveningLedger["p_ana"])
	}
}

// --- catch-up handshake ---------------------------------------------------

func TestCatchUpSnapshotVersusTail(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	r := mustCreate(t, m)
	ingest(t, r, startEvent(1, "g_1")) // compacts: snap_seq = next_seq = 1
	ingest(t, r, deltaEvent(2, "p_ana", 1), deltaEvent(3, "p_ana", 2))

	// A brand-new device gets the snapshot plus everything after it.
	welcome, snap, tail := r.CatchUp(0)
	if snap == nil {
		t.Fatal("last_seq 0 must receive a SNAPSHOT")
	}
	if welcome.CurrentSeq != 3 || snap.SnapSeq != 1 {
		t.Errorf("welcome=%d snap_seq=%d", welcome.CurrentSeq, snap.SnapSeq)
	}
	// The snapshot is the state as of snap_seq, not the live state: the tail is
	// sent on top of it, so a snapshot that already contained those events would
	// be applied twice by every joining phone.
	if snap.State == nil || snap.State.ActiveGame == nil {
		t.Fatal("the snapshot lost the game that was started before snap_seq")
	}
	if len(snap.State.ActiveGame.Rounds) != 0 {
		t.Errorf("snapshot already contains the tail: %+v", snap.State.ActiveGame.Rounds)
	}
	if len(tail) != 2 {
		t.Errorf("tail after snapshot = %d, want 2", len(tail))
	}

	// A device still inside the tail gets only what it missed.
	_, snap, tail = r.CatchUp(2)
	if snap != nil {
		t.Error("a joiner inside the tail must not be sent a snapshot")
	}
	if len(tail) != 1 || tail[0].Seq != 3 {
		t.Errorf("tail = %+v, want the single seq-3 event", tail)
	}

	// A device that is already current gets nothing but the welcome.
	_, snap, tail = r.CatchUp(3)
	if snap != nil || len(tail) != 0 {
		t.Error("an up-to-date joiner should receive no snapshot and no events")
	}

	// A device sitting exactly on the snapshot boundary needs the tail, not a
	// second snapshot.
	_, snap, tail = r.CatchUp(1)
	if snap != nil || len(tail) != 2 {
		t.Errorf("last_seq == snap_seq should send the tail only: snap=%v tail=%d", snap, len(tail))
	}

	// Once compaction moves the snapshot past a device, it has to re-snapshot.
	if err := r.Compact(); err != nil {
		t.Fatal(err)
	}
	_, snap, tail = r.CatchUp(1)
	if snap == nil || snap.SnapSeq != 3 || len(tail) != 0 {
		t.Errorf("last_seq below snap_seq should re-snapshot: snap=%v tail=%d", snap, len(tail))
	}
}

// --- restart, TTL and capacity -------------------------------------------

func TestRestartReplaysUncompactedTail(t *testing.T) {
	st, path := testStore(t)
	m := testManager(t, st, nil)
	r := mustCreate(t, m)
	code := r.Code()
	// The start is its own batch so the lifecycle boundary compacts it and the
	// two taps are left sitting in the tail, which is the crash scenario.
	ingest(t, r, startEvent(1, "g_1"))
	ingest(t, r, deltaEvent(2, "p_ana", 4), deltaEvent(3, "p_ana", 3))

	// Close the store directly: a crash leaves the uncompacted tail on disk.
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.Close() })
	m2 := testManager(t, reopened, nil)

	r2, ok := m2.Get(code)
	if !ok {
		t.Fatal("room did not survive a restart")
	}
	meta := r2.Meta()
	if meta.NextSeq != 3 || meta.SnapSeq != 1 {
		t.Errorf("meta after restart: next_seq=%d snap_seq=%d", meta.NextSeq, meta.SnapSeq)
	}
	if got := anaScore(r2); got != 7 {
		t.Errorf("p_ana after restart = %v, want 7", got)
	}
	_, _, tail := r2.CatchUp(1)
	if len(tail) != 2 {
		t.Errorf("tail after restart = %d, want the 2 uncompacted events", len(tail))
	}
	// The replayed event_ids are still known, so a resend stays harmless.
	if again := ingest(t, r2, deltaEvent(2, "p_ana", 4)); len(again) != 0 {
		t.Error("an event replayed after restart was applied twice")
	}
}

func TestRestartRemembersCompactedEventIDs(t *testing.T) {
	st, path := testStore(t)
	m := testManager(t, st, nil)
	r := mustCreate(t, m)
	code := r.Code()

	ingest(t, r, startEvent(1, "g_1"))
	ingest(t, r, deltaEvent(2, "p_ana", 4))
	// Compaction drops the delta from the log, so after a restart the ring is the
	// only thing that can tell a late offline flush it already landed.
	if err := r.Compact(); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.Close() })
	m2 := testManager(t, reopened, nil)
	r2, ok := m2.Get(code)
	if !ok {
		t.Fatal("room missing after restart")
	}
	if again := ingest(t, r2, deltaEvent(2, "p_ana", 4)); len(again) != 0 {
		t.Error("a compacted event_id was applied a second time after restart")
	}
	if got := anaScore(r2); got != 4 {
		t.Errorf("p_ana = %v, want 4", got)
	}
}

func TestCloseFlushesTailIntoSnapshot(t *testing.T) {
	st, path := testStore(t)
	m := testManager(t, st, func(c *Config) { c.EventCompaction = 1000 })
	r := mustCreate(t, m)
	code := r.Code()
	ingest(t, r, startEvent(1, "g_1"))
	ingest(t, r, deltaEvent(2, "p_ana", 2))
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.Close() })
	loaded, err := reopened.Load(code)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Meta.SnapSeq != loaded.Meta.NextSeq {
		t.Errorf("shutdown did not flush: snap_seq=%d next_seq=%d", loaded.Meta.SnapSeq, loaded.Meta.NextSeq)
	}
	if len(loaded.Events) != 0 {
		t.Errorf("shutdown left %d events to replay", len(loaded.Events))
	}
}

func TestStartupPurgesExpiredRooms(t *testing.T) {
	st, path := testStore(t)
	m := testManager(t, st, nil)
	r := mustCreate(t, m)
	code := r.Code()

	meta := r.Meta()
	meta.LastActivityAt = time.Now().Add(-20 * time.Hour)
	if err := st.SaveMeta(code, meta); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.Close() })
	m2 := testManager(t, reopened, nil)
	if _, ok := m2.Get(code); ok {
		t.Error("an expired room was loaded instead of purged")
	}
	count, err := reopened.Count()
	if err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Errorf("expired room left %d buckets behind", count)
	}
}

func TestSweepEvictsIdlePeerlessRooms(t *testing.T) {
	m := testManager(t, mustStore(t), func(c *Config) { c.TTL = time.Hour })
	idle := mustCreate(t, m)
	watched := mustCreate(t, m)
	if err := watched.Join(&fakeSub{id: "cli_tv"}); err != nil {
		t.Fatal(err)
	}

	idle.mu.Lock()
	idle.meta.LastActivityAt = time.Now().Add(-2 * time.Hour)
	idle.mu.Unlock()
	watched.mu.Lock()
	watched.meta.LastActivityAt = time.Now().Add(-2 * time.Hour)
	watched.mu.Unlock()

	if n := m.sweepOnce(); n != 1 {
		t.Fatalf("sweep evicted %d rooms, want 1", n)
	}
	if _, ok := m.Get(idle.Code()); ok {
		t.Error("idle room survived the sweep")
	}
	if _, ok := m.Get(watched.Code()); !ok {
		t.Error("a room with a live peer must survive the sweep")
	}
}

func TestMaxRoomsEvictsLeastRecentlyUsed(t *testing.T) {
	st := mustStore(t)
	m := testManager(t, st, func(c *Config) { c.MaxRooms = 2 })
	first := mustCreate(t, m)
	second := mustCreate(t, m)
	third := mustCreate(t, m)

	if m.ActiveRooms() != 2 {
		t.Fatalf("active rooms = %d, want 2", m.ActiveRooms())
	}
	if _, ok := m.Get(first.Code()); ok {
		t.Error("the least recently used room should have been evicted")
	}
	if _, ok := m.Get(second.Code()); !ok {
		t.Error("the middle room was evicted instead of the oldest")
	}
	if _, ok := m.Get(third.Code()); !ok {
		t.Error("the newest room was evicted instead of the oldest")
	}
	if ok, err := st.Exists(first.Code()); err != nil || ok {
		t.Errorf("eviction left the room in bbolt: exists=%v err=%v", ok, err)
	}
}

func TestMaxPeersRejectsExtraSubscriber(t *testing.T) {
	m := testManager(t, mustStore(t), func(c *Config) { c.MaxPeers = 1 })
	r := mustCreate(t, m)
	if err := r.Join(&fakeSub{id: "cli_a"}); err != nil {
		t.Fatal(err)
	}
	if err := r.Join(&fakeSub{id: "cli_b"}); err != ErrRoomFull {
		t.Errorf("second join = %v, want ErrRoomFull", err)
	}
	r.Leave("cli_a")
	if err := r.Join(&fakeSub{id: "cli_b"}); err != nil {
		t.Errorf("join after a peer left = %v, want success", err)
	}
}

func TestManagerAppendUnknownRoom(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	if _, err := m.Append("ZZZZ", []domain.ScoreEvent{deltaEvent(1, "p_ana", 1)}); err != ErrRoomNotFound {
		t.Errorf("Append to unknown room = %v, want ErrRoomNotFound", err)
	}
}

func TestManagerBroadcastsToEveryPeer(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	r := mustCreate(t, m)
	a, b := &fakeSub{id: "cli_a"}, &fakeSub{id: "cli_tv", readOnly: true}
	for _, s := range []*fakeSub{a, b} {
		if _, err := m.Join(r.Code(), s); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := m.Append(r.Code(), []domain.ScoreEvent{startEvent(1, "g_1"), deltaEvent(2, "p_ana", 2)}); err != nil {
		t.Fatal(err)
	}
	// The lifecycle boundary compacts, but every applied event is still broadcast.
	if a.eventCount() != 2 || b.eventCount() != 2 {
		t.Errorf("peers received %d and %d events, want 2 each", a.eventCount(), b.eventCount())
	}
}

func TestCreateCodesAreUniqueAndValid(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	seen := map[string]bool{}
	for i := 0; i < 25; i++ {
		r := mustCreate(t, m)
		if seen[r.Code()] {
			t.Fatalf("duplicate room code %s", r.Code())
		}
		seen[r.Code()] = true
		if !domain.ValidRoomCode(r.Code()) {
			t.Errorf("generated code %q is not a valid Crockford code", r.Code())
		}
	}
}

// mustStore is a store whose lifetime is the test's.
func mustStore(t *testing.T) *store.Store {
	t.Helper()
	st, _ := testStore(t)
	return st
}

// --- durability and lifecycle regressions ---------------------------------

func TestDuplicateEventIDWithinOneBatchAppliesOnce(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	r := mustCreate(t, m)

	// The durable dedup ring is only told about ids after the batch lands, so a
	// duplicate inside one batch has to be caught in the loop. SCORE_DELTA sums
	// are commutative, so folding it twice silently doubles the tap.
	tap := deltaEvent(2, "p_ana", 3)
	applied := ingest(t, r, startEvent(1, "g1"), tap, tap)

	if len(applied) != 2 {
		t.Errorf("applied %d events, want 2: the repeated event_id must not fold twice", len(applied))
	}
	if got := anaScore(r); got != 3 {
		t.Errorf("ana score = %v, want 3: a duplicate id inside one batch doubled the delta", got)
	}
}

func TestFailedCompactionLeavesWatermarkAndTailAlone(t *testing.T) {
	st, _ := testStore(t)
	m := testManager(t, st, func(c *Config) { c.EventCompaction = 1000 })
	r := mustCreate(t, m)
	ingest(t, r, startEvent(1, "g1"))
	// A game start is a lifecycle boundary and compacts on the spot, so the tail
	// has to be something else: this leaves exactly one uncompacted event.
	ingest(t, r, playerEvent(2, "p_cleo", "Cleo"))
	before := r.Meta().SnapSeq
	if before == 0 {
		t.Fatal("the game start should have compacted, so the tail has one event to protect")
	}

	// Break the durable layer, then compact. Claiming SnapSeq before bbolt
	// agrees would leave the room asserting a snapshot that was never written:
	// joiners would be handed the stale state under the new seq, and the next
	// compaction would delete events nothing covers.
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if err := r.Compact(); err == nil {
		t.Fatal("compaction against a closed store should fail")
	}
	if got := r.Meta().SnapSeq; got != before {
		t.Errorf("SnapSeq = %d after a failed compaction, want it to stay at %d", got, before)
	}
	if _, _, tail := r.CatchUp(before); len(tail) != 1 {
		t.Errorf("tail holds %d events after a failed compaction, want the 1 still unlogged", len(tail))
	}
}

func TestSweepConcurrentWithIngestIsRaceFree(t *testing.T) {
	m := testManager(t, mustStore(t), func(c *Config) { c.TTL = time.Hour })
	r := mustCreate(t, m)
	ingest(t, r, startEvent(1, "g1"))

	// The staleness sweep used to read Room.meta under only the manager lock,
	// racing Ingest's writes. -race catches it here.
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(2)
		go func(n int) {
			defer wg.Done()
			if _, err := r.Ingest([]domain.ScoreEvent{deltaEvent(100+n, "p_ana", 1)}); err != nil {
				t.Errorf("ingest: %v", err)
			}
		}(i)
		go func() {
			defer wg.Done()
			m.sweepOnce()
		}()
	}
	wg.Wait()
}

func TestMaxRoomsNeverEvictsARoomWithPeers(t *testing.T) {
	m := testManager(t, mustStore(t), func(c *Config) { c.MaxRooms = 1 })
	first := mustCreate(t, m)
	if err := first.Join(&fakeSub{id: "cli_a"}); err != nil {
		t.Fatal(err)
	}
	// The fallback pass used to delete the oldest room whatever its peer count,
	// and never protected the room Create is about to hand back.
	second := mustCreate(t, m)
	third := mustCreate(t, m)

	if _, ok := m.Get(first.Code()); !ok {
		t.Error("a room with a live peer was evicted to make room")
	}
	if _, ok := m.Get(second.Code()); ok {
		t.Error("the only peerless room should have been evicted")
	}
	if _, ok := m.Get(third.Code()); !ok {
		t.Error("the room just created must not be evicted by its own Create")
	}
}

func TestHubClampsNonPositivePeerCap(t *testing.T) {
	// -max-peers 0 used to mean "unlimited", the opposite of the guardrail.
	h := newHub(0)
	for i := 0; i < DefaultConfig().MaxPeers; i++ {
		if err := h.add(&fakeSub{id: fmt.Sprintf("cli_%d", i)}); err != nil {
			t.Fatalf("join %d = %v, want success", i, err)
		}
	}
	if err := h.add(&fakeSub{id: "cli_over"}); err != ErrRoomFull {
		t.Errorf("join past the clamped cap = %v, want ErrRoomFull", err)
	}
}

func TestIngestAfterShutdownIsRefused(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	r := mustCreate(t, m)
	r.shutdown()

	// A goroutine that still holds the handle must not write to a store that is
	// on its way out, and a late idle compaction must not resurrect a room the
	// sweeper removed.
	if _, err := r.Ingest([]domain.ScoreEvent{startEvent(1, "g1")}); err != ErrRoomClosed {
		t.Errorf("Ingest after shutdown = %v, want ErrRoomClosed", err)
	}
	if err := r.Compact(); err != nil {
		t.Errorf("Compact after shutdown = %v, want nil (nothing to flush)", err)
	}
}

// A room that has never been compacted has no snapshot: newRoom folds the whole
// tail into the live state, so a last_seq 0 joiner must be handed that state as
// of NextSeq and nothing else. Sending the tail on top folded every delta twice.
func TestCatchUpWithoutSnapshotDoesNotDoubleTheTail(t *testing.T) {
	m := testManager(t, mustStore(t), func(c *Config) { c.EventCompaction = 1000 })
	r := mustCreate(t, m)

	// PLAYER_UPSERT is not a lifecycle boundary, so with count compaction raised
	// the room stays snapshot-less and its events sit in the tail.
	ingest(t, r, playerEvent(1, "p_ana", "Ana"), playerEvent(2, "p_bram", "Bram"))
	if meta := r.Meta(); meta.SnapSeq != 0 {
		t.Fatalf("SnapSeq = %d, want 0 (no compaction in this test)", meta.SnapSeq)
	}

	welcome, snap, tail := r.CatchUp(0)
	if snap == nil {
		t.Fatal("last_seq 0 must receive a SNAPSHOT")
	}
	if snap.SnapSeq != 2 || welcome.CurrentSeq != 2 {
		t.Errorf("snapshot labelled seq %d, welcome %d, want both 2 (the live state already includes the tail)",
			snap.SnapSeq, welcome.CurrentSeq)
	}
	if len(tail) != 0 {
		t.Errorf("tail = %d events, want 0: the snapshot already covers them", len(tail))
	}
	if snap.State == nil || len(snap.State.PlayerOrder) != 2 {
		t.Fatalf("snapshot lost the roster: %+v", snap.State)
	}
}

func TestJoinAfterShutdownIsRefused(t *testing.T) {
	m := testManager(t, mustStore(t), nil)
	r := mustCreate(t, m)
	r.shutdown()
	if err := r.Join(&fakeSub{id: "cli_late"}); err != ErrRoomClosed {
		t.Errorf("Join after shutdown = %v, want ErrRoomClosed", err)
	}
}

func TestManagerCloseIsTerminal(t *testing.T) {
	st := mustStore(t)
	m := testManager(t, st, nil)
	mustCreate(t, m)

	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	if err := m.Close(); err != nil {
		t.Errorf("second Close = %v, want the cached nil", err)
	}
	if _, err := m.Create("Late"); err != ErrManagerClosed {
		t.Errorf("Create after Close = %v, want ErrManagerClosed", err)
	}
	if n := m.sweepOnce(); n != 0 {
		t.Errorf("sweep after Close evicted %d rooms, want 0", n)
	}
}
