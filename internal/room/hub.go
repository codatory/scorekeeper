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
	return &hub{subs: map[string]Subscriber{}, max: max}
}

func (h *hub) add(sub Subscriber) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.max > 0 && len(h.subs) >= h.max {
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
	defer h.mu.Unlock()
	for _, sub := range h.subs {
		sub.Send(frame)
	}
}

func (h *hub) count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.subs)
}
