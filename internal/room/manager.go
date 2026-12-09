package room

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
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

// Manager owns every live room and the guardrails around them.
type Manager struct {
	store *store.Store
	cfg   Config
	log   *slog.Logger

	mu    sync.RWMutex
	rooms map[string]*Room
	now   func() time.Time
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

	loaded, err := st.LoadAll()
	if err != nil {
		return nil, err
	}
	for code, l := range loaded {
		if l.Meta.RoomCode == "" {
			l.Meta.RoomCode = code
		}
		m.rooms[code] = newRoom(st, cfg, log, l.Meta, l.State, l.Events, l.Seen)
	}
	if len(m.rooms) > 0 {
		log.Info("loaded rooms", "count", len(m.rooms))
	}
	return m, nil
}

func (m *Manager) Config() Config { return m.cfg }

// Create allocates a room with a fresh 4-character Crockford code.
func (m *Manager) Create(name string) (*Room, error) {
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
		r := newRoom(m.store, m.cfg, m.log, meta, domain.NewRoomState(code), nil, nil)
		m.mu.Lock()
		m.rooms[code] = r
		m.evictOverCapacityLocked()
		m.mu.Unlock()
		return r, nil
	}
	return nil, ErrTooManyRooms
}

// evictOverCapacityLocked enforces MaxRooms. Rooms with no peers go first; a
// room someone is actually watching is the last thing to go.
func (m *Manager) evictOverCapacityLocked() {
	if m.cfg.MaxRooms <= 0 || len(m.rooms) <= m.cfg.MaxRooms {
		return
	}
	for len(m.rooms) > m.cfg.MaxRooms {
		var victim *Room
		for _, r := range m.rooms {
			if r.Peers() > 0 {
				continue
			}
			if victim == nil || r.meta.LastActivityAt.Before(victim.meta.LastActivityAt) {
				victim = r
			}
		}
		if victim == nil {
			for _, r := range m.rooms {
				if victim == nil || r.meta.LastActivityAt.Before(victim.meta.LastActivityAt) {
					victim = r
				}
			}
		}
		if victim == nil {
			return
		}
		m.log.Warn("evicting room over capacity", "room", victim.code)
		victim.stopIdle()
		delete(m.rooms, victim.code)
		if err := m.store.Delete(victim.code); err != nil {
			m.log.Error("eviction delete failed", "room", victim.code, "err", err)
		}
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
	var stale []string
	m.mu.RLock()
	for code, r := range m.rooms {
		if r.meta.LastActivityAt.Before(cutoff) && r.Peers() == 0 {
			stale = append(stale, code)
		}
	}
	m.mu.RUnlock()

	for _, code := range stale {
		if r, ok := m.Get(code); ok {
			r.stopIdle()
		}
		if err := m.store.Delete(code); err != nil && !errors.Is(err, store.ErrRoomNotFound) {
			m.log.Error("sweep delete failed", "room", code, "err", err)
			continue
		}
		m.mu.Lock()
		delete(m.rooms, code)
		m.mu.Unlock()
	}
	return len(stale)
}

// Close flushes every room so a restart does not replay a long tail.
func (m *Manager) Close() error {
	m.mu.Lock()
	rooms := make([]*Room, 0, len(m.rooms))
	for _, r := range m.rooms {
		rooms = append(rooms, r)
	}
	m.rooms = map[string]*Room{}
	m.mu.Unlock()

	var firstErr error
	for _, r := range rooms {
		r.flushOnClose()
	}
	if err := m.store.Close(); err != nil {
		firstErr = fmt.Errorf("room: close store: %w", err)
	}
	return firstErr
}
