package server

import (
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/codatory/scorekeeper/internal/domain"
	"github.com/codatory/scorekeeper/internal/protocol"
)

// Two tabs in one browser are one device: localStorage hands out a single
// client_id, so both HELLOs carry it. They are still two separate tables to
// watch, and neither may silence the other.
func TestWSTabsSharingOneClientIDBothGetUpdates(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_shared", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)
	b, _ := join(t, env, code, "cli_shared", protocol.ModePlayer, 0)
	expectOp(t, b, protocol.OpSnapshot)

	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		startEv("01JCCCCCCCCCCCCCCCCCCCCCCC", "g_1"),
	}})
	for _, peer := range []struct {
		name string
		conn *websocket.Conn
	}{{"first tab", a}, {"second tab", b}} {
		frame := expectOp(t, peer.conn, protocol.OpEvents)
		if len(frame.Events) != 1 || frame.Events[0].Seq != 1 {
			t.Errorf("%s got %+v, want the game start at seq 1", peer.name, frame.Events)
		}
	}
}

// Closing one tab detaches only that tab. A leave keyed by the shared client_id
// would unregister whichever tab is still open.
func TestWSClosingOneTabKeepsTheOtherSubscribed(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_shared", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)
	b, _ := join(t, env, code, "cli_shared", protocol.ModePlayer, 0)
	expectOp(t, b, protocol.OpSnapshot)

	a.CloseNow()
	// The server notices the dead socket on its next read, which is what runs the
	// leave path; give it a moment rather than guessing at the ordering.
	time.Sleep(200 * time.Millisecond)
	if got := rm.Peers(); got != 1 {
		t.Fatalf("peers after one tab closed = %d, want 1", got)
	}

	send(t, b, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		startEv("01JDDDDDDDDDDDDDDDDDDDDDDD", "g_2"),
	}})
	frame := expectOp(t, b, protocol.OpEvents)
	if len(frame.Events) != 1 || frame.Events[0].Seq != 1 {
		t.Errorf("surviving tab got %+v, want the game start at seq 1", frame.Events)
	}
}
