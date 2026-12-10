package room

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"sync"
	"time"

	"github.com/codatory/scorekeeper/internal/domain"
	"github.com/codatory/scorekeeper/internal/protocol"
	"github.com/codatory/scorekeeper/internal/store"
)

// ErrRoomNotFound is reported for an unknown or already-evicted room code.
var ErrRoomNotFound = errors.New("room: room not found")

// ErrTooManyRooms is reported when room codes cannot be allocated.
var ErrTooManyRooms = errors.New("room: room code allocation failed")

// ErrManagerClosed reports work against a manager that has already been closed.
var ErrManagerClosed = errors.New("room: manager is closed")

// Manager owns every live room and the guardrails around them.
type Manager struct {
	store *store.Store
	cfg   Config
	log   *slog.Logger

	mu    sync.RWMutex
	rooms map[string]*Room
	now   func() time.Time
	// closed makes Close terminal: a Create or a late sweep tick after the
	// shutdown would otherwise use a closed bbolt handle or register a room
	// nobody will ever flush. closeErr caches the first Close's result so a
	// second call is idempotent.
	closed   bool
	closeErr error
}

// NewManager loads every non-expired room back into RAM. Expired buckets are
// deleted here, so a restart is also the cleanup pass.
func NewManager(st *store.Store, cfg Config, log *slog.Logger) (*Manager, error) {
	if log == nil {
		log = slog.Default()
	}
	m := &Manager{store: st, cfg: cfg, log: log, rooms: map[string]*Room{}, now: time.Now}

	if cfg.TTL > 0 {
		stale, err := st.DeleteOlderThan(m.now().Add(-cfg.TTL))
		if err != nil {
			return nil, err
		}
		if len(stale) > 0 {
			log.Info("purged expired rooms on startup", "count", len(stale))
		}
	}

	loaded, skipped, err := st.LoadAll()
	if err != nil {
		return nil, err
	}
	if len(skipped) > 0 {
		log.Warn("skipped unreadable rooms on startup", "rooms", skipped)
	}
	for code, l := range loaded {
		if l.Meta.RoomCode == "" {
			l.Meta.RoomCode = code
		}
		// A room whose tail will not fold stays out of RAM rather than being served
		// half-replayed: its log is still intact, so it can be repaired instead of
		// compacted into permanent silence.
		r, err := newRoom(st, cfg, log, l.Meta, l.State, l.Events, l.Seen)
		if err != nil {
			log.Error("room could not be restored", "room", code, "err", err)
			continue
		}
		m.rooms[code] = r
	}
	if len(m.rooms) > 0 {
		log.Info("loaded rooms", "count", len(m.rooms))
	}
	return m, nil
}

func (m *Manager) Config() Config { return m.cfg }

// Create allocates a room with a fresh 4-character Crockford code.
func (m *Manager) Create(name string) (*Room, error) {
	m.mu.RLock()
	closed := m.closed
	m.mu.RUnlock()
	if closed {
		return nil, ErrManagerClosed
	}
	for attempt := 0; attempt < 64; attempt++ {
		code, err := domain.GenerateRoomCode()
		if err != nil {
			return nil, err
		}
		m.mu.RLock()
		_, clash := m.rooms[code]
		m.mu.RUnlock()
		if clash {
			continue
		}
		taken, err := m.store.Exists(code)
		if err != nil {
			return nil, err
		}
		if taken {
			continue
		}

		now := m.now()
		meta := store.Meta{RoomCode: code, Name: name, CreatedAt: now, LastActivityAt: now}
		if err := m.store.Create(meta); err != nil {
			if errors.Is(err, store.ErrRoomExists) {
				continue
			}
			return nil, err
		}
		r, err := newRoom(m.store, m.cfg, m.log, meta, domain.NewRoomState(code), nil, nil)
		if err != nil {
			return nil, err
		}
		m.mu.Lock()
		if m.closed {
			// Close landed while this Create was allocating; the room would
			// never be flushed by it.
			m.mu.Unlock()
			return nil, ErrManagerClosed
		}
		m.rooms[code] = r
		m.evictOverCapacityLocked(code)
		m.mu.Unlock()
		return r, nil
	}
	return nil, ErrTooManyRooms
}

// evictOverCapacityLocked enforces MaxRooms, never evicting `keep` (the room that
// was just created -- handing a caller a code that no longer resolves is worse
// than a temporary overrun). Rooms with no peers go first, and a room someone is
// actually watching is never taken: if that means the cap is exceeded for a
// while, so be it.
func (m *Manager) evictOverCapacityLocked(keep string) {
	if m.cfg.MaxRooms <= 0 || len(m.rooms) <= m.cfg.MaxRooms {
		return
	}
	idle := make([]*Room, 0, len(m.rooms))
	for code, r := range m.rooms {
		if code == keep || r.Peers() > 0 {
			continue
		}
		idle = append(idle, r)
	}
	sort.Slice(idle, func(i, j int) bool {
		return idle[i].Meta().LastActivityAt.Before(idle[j].Meta().LastActivityAt)
	})
	for _, victim := range idle {
		if len(m.rooms) <= m.cfg.MaxRooms {
			return
		}
		// Shut down before deleting. shutdown is a writer barrier, so an
		// in-flight append finishes (and stays durable) first, and the delete
		// then removes the record for good; the old delete-then-shutdown order
		// let a concurrent append resurrect the bucket the eviction just
		// removed. Dropping the registry entry while the bucket survives would
		// leave a room that is unreachable yet still counted, and a restart
		// would reload the room it just reported evicted.
		victim.shutdown()
		if err := m.store.Delete(victim.code); err != nil {
			m.log.Error("eviction delete failed", "room", victim.code, "err", err)
			continue
		}
		m.log.Warn("evicting room over capacity", "room", victim.code)
		delete(m.rooms, victim.code)
	}
	if len(m.rooms) > m.cfg.MaxRooms {
		m.log.Warn("room cap exceeded; every other room has live peers",
			"rooms", len(m.rooms), "cap", m.cfg.MaxRooms)
	}
}

func (m *Manager) Get(code string) (*Room, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	r, ok := m.rooms[code]
	return r, ok
}

// Join attaches a subscriber and returns the function that detaches it.
func (m *Manager) Join(code string, sub Subscriber) (func(), error) {
	r, ok := m.Get(code)
	if !ok {
		return nil, ErrRoomNotFound
	}
	if err := r.Join(sub); err != nil {
		return nil, err
	}
	// Re-verify: a sweep may have shut this room down between Get and Join. A
	// room that gained a peer is no longer sweep-eligible, so this closes the
	// window for the TTL sweeper and the capacity eviction.
	if _, ok := m.Get(code); !ok {
		r.Leave(sub.ID())
		return nil, ErrRoomNotFound
	}
	return func() { r.Leave(sub.ID()) }, nil
}

// Append folds events into a room and broadcasts what applied. The broadcast
// happens outside the room lock so one slow TV cannot stall the table.
func (m *Manager) Append(code string, events []domain.ScoreEvent) ([]domain.ScoreEvent, error) {
	r, ok := m.Get(code)
	if !ok {
		return nil, ErrRoomNotFound
	}
	applied, err := r.Ingest(events)
	if err != nil {
		return nil, err
	}
	if len(applied) > 0 {
		r.hub.broadcast(protocol.Events(applied))
	}
	return applied, nil
}

func (m *Manager) ActiveRooms() int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return len(m.rooms)
}

// Sweep evicts idle rooms until ctx is cancelled.
func (m *Manager) Sweep(ctx context.Context) {
	interval := m.cfg.SweepInterval
	if interval <= 0 {
		interval = 10 * time.Minute
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if n := m.sweepOnce(); n > 0 {
				m.log.Info("swept idle rooms", "count", n)
			}
		}
	}
}

func (m *Manager) sweepOnce() int {
	if m.cfg.TTL <= 0 {
		return 0
	}
	cutoff := m.now().Add(-m.cfg.TTL)
	// Decide and delete under one write lock. The old read-lock-then-act window
	// let a room gain a peer or take an event between the check and the delete,
	// destroying it under live clients. The sweep runs every ten minutes, so
	// holding the lock across a handful of deletes is the cheaper mistake.
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return 0
	}

	var stale []*Room
	for _, r := range m.rooms {
		if r.Meta().LastActivityAt.Before(cutoff) && r.Peers() == 0 {
			stale = append(stale, r)
		}
	}
	var swept int
	for _, r := range stale {
		// shutdown is a writer barrier: an in-flight append finishes first, and
		// the delete then removes the record for good.
		r.shutdown()
		if err := m.store.Delete(r.code); err != nil && !errors.Is(err, store.ErrRoomNotFound) {
			m.log.Error("sweep delete failed", "room", r.code, "err", err)
			continue
		}
		delete(m.rooms, r.code)
		swept++
	}
	return swept
}

// Close flushes every room so a restart does not replay a long tail, and reports
// the first flush that failed -- a silent one means that tail is still in the log.
// Close is terminal and idempotent: a second call returns the first call's result
// instead of closing the store twice or flushing an empty room set. A second call
// that arrives while the first is still flushing sees closed with the error not
// yet cached and gets nil; the first caller owns the report.
func (m *Manager) Close() error {
	m.mu.Lock()
	if m.closed {
		err := m.closeErr
		m.mu.Unlock()
		return err
	}
	m.closed = true
	rooms := make([]*Room, 0, len(m.rooms))
	for _, r := range m.rooms {
		rooms = append(rooms, r)
	}
	m.rooms = map[string]*Room{}
	m.mu.Unlock()

	var firstErr error
	for _, r := range rooms {
		// shutdown() marks the room closed, so a goroutine still holding a handle
		// gets ErrRoomClosed from Ingest instead of writing to a store that is on
		// its way out.
		if err := r.flushOnClose(); err != nil && firstErr == nil {
			firstErr = fmt.Errorf("room %s: shutdown flush: %w", r.code, err)
		}
	}
	if err := m.store.Close(); err != nil && firstErr == nil {
		firstErr = fmt.Errorf("room: close store: %w", err)
	}
	m.mu.Lock()
	m.closeErr = firstErr
	m.mu.Unlock()
	return firstErr
}
