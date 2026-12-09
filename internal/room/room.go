package room

import (
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/codatory/scorekeeper/internal/domain"
	"github.com/codatory/scorekeeper/internal/protocol"
	"github.com/codatory/scorekeeper/internal/store"
)

// Config bounds a room's lifecycle and memory.
type Config struct {
	// TTL evicts rooms nobody has touched. 18 hours covers a late finish on a
	// cruise deck without letting a VPS fill with abandoned tables.
	TTL time.Duration
	// MaxRooms evicts least-recently-used rooms once the cap is passed.
	MaxRooms int
	// MaxPeers caps how many sockets one room may hold.
	MaxPeers int
	// IdleCompaction compacts this long after the last event.
	IdleCompaction time.Duration
	// EventCompaction compacts once this many uncompacted events pile up.
	EventCompaction int
	// SweepInterval is how often the TTL sweeper runs.
	SweepInterval time.Duration
	// DedupLimit bounds how many recent event_ids a room remembers for replay
	// suppression. A lost ACK makes a client resend a batch it already got;
	// without this the commutative SCORE_DELTA sums would double.
	DedupLimit int
}

// DefaultConfig is the shipped guardrail set.
func DefaultConfig() Config {
	return Config{
		TTL:             18 * time.Hour,
		MaxRooms:        500,
		MaxPeers:        32,
		IdleCompaction:  15 * time.Second,
		EventCompaction: 50,
		SweepInterval:   10 * time.Minute,
		DedupLimit:      8192,
	}
}

// Room is one table: canonical state, sequence bookkeeping, the uncompacted tail
// and the peers watching it.
type Room struct {
	code  string
	store *store.Store
	cfg   Config
	log   *slog.Logger
	hub   *hub

	mu          sync.Mutex
	meta        store.Meta
	state       *domain.RoomState
	snapState   *domain.RoomState
	tail        []domain.ScoreEvent
	dedup       *dedup
	idle        *time.Timer
	uncompacted int
	now         func() time.Time
}

func newRoom(st *store.Store, cfg Config, log *slog.Logger, meta store.Meta, state *domain.RoomState, tail []domain.ScoreEvent, seen []string) *Room {
	if state == nil {
		state = domain.NewRoomState(meta.RoomCode)
	}
	if tail == nil {
		tail = []domain.ScoreEvent{}
	}
	r := &Room{
		code:        meta.RoomCode,
		store:       st,
		cfg:         cfg,
		log:         log,
		hub:         newHub(cfg.MaxPeers),
		meta:        meta,
		state:       state,
		tail:        tail,
		dedup:       newDedup(cfg.DedupLimit),
		uncompacted: len(tail),
		now:         time.Now,
	}
	// Cloned before the tail is folded on top, so this is the state exactly as of
	// meta.SnapSeq -- which is what a fast-joining phone or TV must be sent.
	if meta.SnapSeq > 0 {
		r.snapState = state.Clone()
	}
	// The snapshot only covers events up to meta.SnapSeq, so the tail has to be
	// folded on top before the room is usable. Skipping this would leave RAM
	// behind the log and the next compaction would snapshot a state that quietly
	// lost every uncompacted event.
	if len(tail) > 0 {
		if _, err := domain.Fold(state, tail); err != nil {
			log.Error("tail replay failed", "room", meta.RoomCode, "err", err)
		}
	}
	// Replay suppression has to survive a restart: the ring from the last
	// compaction plus the ids still sitting in the tail. Without this an offline
	// phone flushing a stale outbox after a blip would double-count its taps.
	for _, eventID := range seen {
		r.dedup.add(eventID)
	}
	for _, ev := range tail {
		r.dedup.add(ev.EventID)
	}
	return r
}

func (r *Room) Code() string { return r.code }

func (r *Room) Meta() store.Meta {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.meta
}

// State returns a copy, so a slow HTTP or websocket write can never observe the
// reducer mid-update.
func (r *Room) State() *domain.RoomState {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.state.Clone()
}

func (r *Room) Peers() int { return r.hub.count() }

func (r *Room) Join(sub Subscriber) error { return r.hub.add(sub) }

func (r *Room) Leave(id string) { r.hub.remove(id) }

// CatchUp answers a HELLO. A joiner that has never seen this room (last_seq 0)
// or that fell behind the snapshot gets the snapshot plus the tail; a joiner
// still inside the tail gets only the events it missed.
func (r *Room) CatchUp(lastSeq uint64) (welcome protocol.ServerFrame, snapshot *protocol.ServerFrame, tail []domain.ScoreEvent) {
	r.mu.Lock()
	defer r.mu.Unlock()

	welcome = protocol.Welcome(r.meta.NextSeq)
	from := lastSeq
	if lastSeq == 0 || lastSeq < r.meta.SnapSeq {
		// The snapshot must be the state exactly as of snap_seq. Handing over the
		// live state instead would fold the tail twice on the joiner, because the
		// tail is sent right after it.
		base := r.snapState
		if base == nil {
			base = r.state
		}
		snap := protocol.Snapshot(r.meta.SnapSeq, base.Clone())
		snapshot = &snap
		from = r.meta.SnapSeq
	}
	tail = tailAfter(r.tail, from)
	return welcome, snapshot, tail
}

// RejectedEventError reports that one event in a batch could not be folded, and
// which one. The whole batch is rolled back, so the sender only has to drop the
// named event and resend the rest.
type RejectedEventError struct {
	EventID string
	Err     error
}

func (e *RejectedEventError) Error() string {
	return fmt.Sprintf("room: event %s rejected: %v", e.EventID, e.Err)
}

func (e *RejectedEventError) Unwrap() error { return e.Err }

// Ingest assigns canonical sequence numbers, folds, persists and reports the
// events that actually applied. Replays of a known event_id are dropped, which
// is what makes a resend after a lost ACK harmless.
func (r *Room) Ingest(events []domain.ScoreEvent) ([]domain.ScoreEvent, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	domain.SortEvents(events)

	// Cloning up front keeps the room honest: if a payload turns out to be
	// unapplicable or the write fails, neither RAM nor bbolt is left half
	// advanced. Game-night state is small enough that this is free.
	savedState := r.state.Clone()
	savedMeta := r.meta
	savedTail := len(r.tail)

	var applied []domain.ScoreEvent
	for _, ev := range events {
		if r.dedup.has(ev.EventID) {
			continue
		}
		ev.Seq = r.meta.NextSeq + 1
		if err := domain.ApplyEvent(r.state, ev); err != nil {
			r.restore(savedState, savedMeta, savedTail)
			// Naming the offender is what lets the sender drop it; without it a
			// single malformed payload would be retried on every reconnect forever.
			return nil, &RejectedEventError{EventID: ev.EventID, Err: err}
		}
		r.meta.NextSeq = ev.Seq
		r.meta.LastActivityAt = r.now()
		r.tail = append(r.tail, ev)
		applied = append(applied, ev)
	}
	if len(applied) == 0 {
		return nil, nil
	}

	if err := r.store.AppendMany(r.code, r.meta, applied); err != nil {
		r.restore(savedState, savedMeta, savedTail)
		return nil, err
	}
	for _, ev := range applied {
		r.dedup.add(ev.EventID)
	}
	r.uncompacted += len(applied)
	r.scheduleIdleLocked()

	// A lifecycle boundary is a natural compaction point: the log below it can
	// never be needed again, and a new joiner gets one small snapshot.
	if lifecycleBoundary(applied) || r.uncompacted >= r.cfg.EventCompaction {
		if err := r.compactLocked(); err != nil {
			r.log.Error("compaction failed", "room", r.code, "err", err)
		}
	}
	return applied, nil
}

func lifecycleBoundary(events []domain.ScoreEvent) bool {
	for _, ev := range events {
		switch ev.Type {
		case domain.EvtGameStarted, domain.EvtGameFinished:
			return true
		}
	}
	return false
}

func (r *Room) restore(state *domain.RoomState, meta store.Meta, tailLen int) {
	r.state = state
	r.meta = meta
	r.tail = r.tail[:tailLen]
}

// Compact writes a snapshot and drops the compacted events from bbolt and RAM.
func (r *Room) Compact() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.compactLocked()
}

func (r *Room) compactLocked() error {
	if r.uncompacted == 0 {
		return nil
	}
	r.meta.SnapSeq = r.meta.NextSeq
	snapshot := r.state.Clone()
	if err := r.store.Compact(r.code, r.meta, snapshot, r.dedup.snapshot(persistSeenLimit)); err != nil {
		return err
	}
	// Kept alongside bbolt so a fast joiner is handed the state as of snap_seq
	// rather than the live state, which already contains the tail it is about to
	// receive separately.
	r.snapState = snapshot
	r.tail = tailAfter(r.tail, r.meta.SnapSeq)
	r.uncompacted = 0
	if r.idle != nil {
		r.idle.Stop()
		r.idle = nil
	}
	return nil
}

// scheduleIdleLocked debounces compaction so a burst of taps becomes one write
// rather than one per tap.
func (r *Room) scheduleIdleLocked() {
	if r.cfg.IdleCompaction <= 0 {
		return
	}
	if r.idle != nil {
		r.idle.Stop()
	}
	r.idle = time.AfterFunc(r.cfg.IdleCompaction, func() {
		if err := r.Compact(); err != nil {
			r.log.Error("idle compaction failed", "room", r.code, "err", err)
		}
	})
}

func (r *Room) stopIdle() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.idle != nil {
		r.idle.Stop()
		r.idle = nil
	}
}

// flushOnClose compacts before a shutdown so a restart does not replay a long
// tail of events.
func (r *Room) flushOnClose() {
	if err := r.Compact(); err != nil {
		r.log.Error("shutdown compaction failed", "room", r.code, "err", err)
	}
	r.stopIdle()
}

func tailAfter(events []domain.ScoreEvent, seq uint64) []domain.ScoreEvent {
	out := make([]domain.ScoreEvent, 0, len(events))
	for _, ev := range events {
		if ev.Seq > seq {
			out = append(out, ev)
		}
	}
	return out
}

// dedup is a bounded FIFO of event_ids the room has already applied.
type dedup struct {
	limit int
	order []string
	set   map[string]struct{}
}

func newDedup(limit int) *dedup {
	if limit <= 0 {
		limit = 8192
	}
	return &dedup{limit: limit, set: map[string]struct{}{}}
}

// persistSeenLimit bounds how many event_ids are written to bbolt at each
// compaction. It only has to outlive a reconnect, not the whole room, so a
// fraction of the in-memory ring is plenty and keeps the write small.
const persistSeenLimit = 1024

// snapshot returns the most recent n event_ids in arrival order.
func (d *dedup) snapshot(n int) []string {
	if n <= 0 || len(d.order) <= n {
		return append([]string(nil), d.order...)
	}
	return append([]string(nil), d.order[len(d.order)-n:]...)
}

func (d *dedup) has(id string) bool {
	_, ok := d.set[id]
	return ok
}

func (d *dedup) add(id string) {
	if _, ok := d.set[id]; ok {
		return
	}
	d.set[id] = struct{}{}
	d.order = append(d.order, id)
	if len(d.order) > d.limit {
		evict := d.order[0]
		d.order = d.order[1:]
		delete(d.set, evict)
	}
}
