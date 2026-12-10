package room

import (
	"errors"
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

	// mu guards the in-memory state, wmu serialises writers so they can do their
	// bbolt I/O without mu held. Take wmu before mu, never the other way round.
	mu          sync.Mutex
	wmu         sync.Mutex
	closed      bool
	meta        store.Meta
	state       *domain.RoomState
	snapState   *domain.RoomState
	tail        []domain.ScoreEvent
	dedup       *dedup
	idle        *time.Timer
	uncompacted int
	now         func() time.Time
}

func newRoom(st *store.Store, cfg Config, log *slog.Logger, meta store.Meta, state *domain.RoomState, tail []domain.ScoreEvent, seen []string) (*Room, error) {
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
	// folded on top before the room is usable.
	if len(tail) > 0 {
		if _, err := domain.Fold(state, tail); err != nil {
			// Serving the room anyway would make the loss permanent: the next
			// compaction snapshots this state, drops the events from the log and
			// marks their ids seen, so a resend is dropped too.
			return nil, fmt.Errorf("room %s: tail replay failed: %w", meta.RoomCode, err)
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
	return r, nil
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

// Join attaches a subscriber. A closed room refuses: a sweep that lands between
// the manager's Get and this call must not leave a client subscribed to a room
// whose durable record is already gone.
func (r *Room) Join(sub Subscriber) error {
	r.mu.Lock()
	closed := r.closed
	r.mu.Unlock()
	if closed {
		return ErrRoomClosed
	}
	return r.hub.add(sub)
}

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
		snapSeq := r.meta.SnapSeq
		if base == nil {
			// No snapshot yet: newRoom folds the whole tail into the live state,
			// so it is served as of NextSeq and the tail is left behind -- sending
			// both would fold every delta twice on the joiner.
			base = r.state
			snapSeq = r.meta.NextSeq
		}
		snap := protocol.Snapshot(snapSeq, base.Clone())
		snapshot = &snap
		from = snapSeq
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

// ErrRoomClosed reports a write against a room the manager has already shut
// down, whose store may be closed with it.
var ErrRoomClosed = errors.New("room: room is closed")

// Ingest assigns canonical sequence numbers, folds, persists and reports the
// events that actually applied. Replays of a known event_id are dropped, which
// is what makes a resend after a lost ACK harmless.
func (r *Room) Ingest(events []domain.ScoreEvent) ([]domain.ScoreEvent, error) {
	// wmu serialises writers so bbolt I/O never happens under mu; mu only ever
	// covers the in-memory fold and publishing it. Take wmu first, always.
	r.wmu.Lock()
	defer r.wmu.Unlock()

	// SortEvents sorts in place, so the caller's slice gets a copy of its own: a
	// handler that keeps the batch for its retry queue must not watch it reorder
	// underneath it.
	batch := make([]domain.ScoreEvent, len(events))
	copy(batch, events)
	domain.SortEvents(batch)

	// The fold runs on a candidate, never on the live state, so there is nothing
	// to roll back: a rejected payload or a failed write simply leaves the room
	// exactly as it was.
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil, ErrRoomClosed
	}
	candidate := r.state.Clone()
	candidateMeta := r.meta

	// The durable ring is only told about ids once the batch has landed, so a
	// duplicate inside this batch has to be caught here. It cannot go in the ring
	// instead: restore-on-failure does not un-tell the ring, so a rolled-back id
	// would suppress the legitimate resend forever.
	inBatch := make(map[string]bool, len(batch))

	var applied []domain.ScoreEvent
	for _, ev := range batch {
		if r.dedup.has(ev.EventID) || inBatch[ev.EventID] {
			continue
		}
		inBatch[ev.EventID] = true
		ev.Seq = candidateMeta.NextSeq + 1
		if err := domain.ApplyEvent(candidate, ev); err != nil {
			r.mu.Unlock()
			// Naming the offender is what lets the sender drop it; without it a
			// single malformed payload would be retried on every reconnect forever.
			return nil, &RejectedEventError{EventID: ev.EventID, Err: err}
		}
		candidateMeta.NextSeq = ev.Seq
		candidateMeta.LastActivityAt = r.now()
		applied = append(applied, ev)
	}
	if len(applied) == 0 {
		r.mu.Unlock()
		return nil, nil
	}
	r.mu.Unlock()

	// The write happens with mu released, so a loaded disk stalls neither readers
	// nor the room's other peers.
	if err := r.store.AppendMany(r.code, candidateMeta, applied); err != nil {
		return nil, err
	}

	r.mu.Lock()
	if r.closed {
		// Cannot normally happen: shutdown takes wmu, and this writer holds wmu
		// throughout, so the flag cannot flip mid-ingest. The check stays so a
		// future lock-order change cannot silently publish into a closed room.
		r.mu.Unlock()
		return nil, ErrRoomClosed
	}
	r.state = candidate
	r.meta = candidateMeta
	r.tail = append(r.tail, applied...)
	for _, ev := range applied {
		r.dedup.add(ev.EventID)
	}
	r.uncompacted += len(applied)
	r.scheduleIdleLocked()
	// A lifecycle boundary is a natural compaction point: the log below it can
	// never be needed again, and a new joiner gets one small snapshot.
	needCompact := lifecycleBoundary(applied) || r.uncompacted >= r.cfg.EventCompaction
	r.mu.Unlock()

	if needCompact {
		if err := r.compactUnlocked(); err != nil {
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

// Compact writes a snapshot and drops the compacted events from bbolt and RAM.
func (r *Room) Compact() error {
	r.wmu.Lock()
	defer r.wmu.Unlock()
	return r.compactUnlocked()
}

// compactUnlocked snapshots under mu, writes with mu released and only then
// publishes. Callers hold wmu, so no other writer can interleave underneath.
func (r *Room) compactUnlocked() error {
	r.mu.Lock()
	if r.closed || r.uncompacted == 0 {
		r.mu.Unlock()
		return nil
	}
	// The snapshot covers everything up to NextSeq, but only once bbolt agrees.
	// Claiming SnapSeq first would leave RAM asserting a snapshot the store never
	// got, so joiners would be handed the stale state labelled with the new seq
	// and the next compaction would delete events nothing covers.
	meta := r.meta
	meta.SnapSeq = meta.NextSeq
	snapshot := r.state.Clone()
	// The whole in-memory ring is persisted: an id dropped from a narrower
	// durable window but no longer covered by the tail would be re-applied after
	// a restart, silently inflating commutative SCORE_DELTA sums.
	seen := r.dedup.snapshot(r.cfg.DedupLimit)
	r.mu.Unlock()

	if err := r.store.Compact(r.code, meta, snapshot, seen); err != nil {
		return err
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	// Kept alongside bbolt so a fast joiner is handed the state as of snap_seq
	// rather than the live state, which already contains the tail it is about to
	// receive separately.
	r.meta = meta
	r.snapState = snapshot
	r.tail = tailAfter(r.tail, meta.SnapSeq)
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

// shutdown stops the idle timer and refuses any later write. Without the flag a
// compaction that was already scheduled could fire after the sweeper evicted
// this room, or after a new room claimed the same code, and write the record
// back into a store that had deliberately dropped it.
//
// wmu is taken first (the documented order) so shutdown is a barrier against
// writers: an Ingest or Compact already in flight finishes its bbolt I/O before
// this returns, so callers can delete the record afterwards without racing a
// concurrent append that would resurrect it.
func (r *Room) shutdown() {
	r.wmu.Lock()
	defer r.wmu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	if r.idle != nil {
		r.idle.Stop()
		r.idle = nil
	}
}

// flushOnClose compacts before a shutdown so a restart does not replay a long
// tail of events, and reports the failure rather than swallowing it: if the
// flush did not land, the tail is still there, which is the very thing the
// caller was trying to avoid.
func (r *Room) flushOnClose() error {
	err := r.Compact()
	r.shutdown()
	return err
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
