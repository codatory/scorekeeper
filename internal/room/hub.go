package room

import (
	"errors"
	"sync"

	"github.com/codatory/scorekeeper/internal/protocol"
)

// ErrRoomFull is returned when a room has reached MaxPeers.
var ErrRoomFull = errors.New("room: peer limit reached")

// Subscriber is the room package's view of a connected client. Keeping it an
// interface means the room logic never learns about websockets, which is what
// lets it be tested without a network.
//
// Send must not block: a subscriber that cannot keep up drops itself rather than
// stalling the room.
type Subscriber interface {
	ID() string
	ReadOnly() bool
	Send(frame protocol.ServerFrame)
}

type hub struct {
	mu   sync.Mutex
	subs map[string]Subscriber
	max  int
}

func newHub(max int) *hub {
	if max <= 0 {
		// A non-positive cap is a mistake at the flag, not a request for
		// unlimited: one room must never hold unbounded sockets. Same shape as
		// newDedup, which clamps rather than disabling.
		max = DefaultConfig().MaxPeers
	}
	return &hub{subs: map[string]Subscriber{}, max: max}
}

func (h *hub) add(sub Subscriber) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.subs) >= h.max {
		return ErrRoomFull
	}
	h.subs[sub.ID()] = sub
	return nil
}

func (h *hub) remove(id string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.subs, id)
}

func (h *hub) broadcast(frame protocol.ServerFrame) {
	h.mu.Lock()
	subs := make([]Subscriber, 0, len(h.subs))
	for _, sub := range h.subs {
		subs = append(subs, sub)
	}
	h.mu.Unlock()
	// Send with the lock released. Send is an external call: a subscriber that
	// cannot keep up closes itself and calls back into remove, which would
	// deadlock on a non-reentrant mutex, and one slow peer would otherwise stall
	// delivery to every other peer in the room.
	for _, sub := range subs {
		sub.Send(frame)
	}
}

func (h *hub) count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.subs)
}
