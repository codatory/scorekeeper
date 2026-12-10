package server

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/codatory/scorekeeper/internal/domain"
	"github.com/codatory/scorekeeper/internal/protocol"
)

// connPair hands back the server side of a real websocket so a test can drive a
// wsClient without standing up a room.
func connPair(t *testing.T) *websocket.Conn {
	t.Helper()
	accepted := make(chan *websocket.Conn, 1)
	hs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		accepted <- c
		<-r.Context().Done()
	}))
	t.Cleanup(hs.Close)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	client, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(hs.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.CloseNow() })

	select {
	case c := <-accepted:
		return c
	case <-time.After(5 * time.Second):
		t.Fatal("the handshake never completed")
		return nil
	}
}

// Once the send buffer is full every later broadcast reaches the same dead peer.
// Warning and closing per frame turns one walked-away TV into log spam.
func TestSlowPeerIsDroppedOnce(t *testing.T) {
	var logs bytes.Buffer
	c := &wsClient{
		id:   "cli_slow",
		conn: connPair(t),
		send: make(chan protocol.ServerFrame, 1),
		log:  slog.New(slog.NewTextHandler(&logs, nil)),
	}
	c.send <- protocol.Welcome(0) // fill the buffer

	for i := 0; i < 5; i++ {
		c.Send(protocol.Events([]domain.ScoreEvent{{EventID: "01JX000000000000000000000", Seq: uint64(i + 1)}}))
	}
	if n := strings.Count(logs.String(), "closing slow peer"); n != 1 {
		t.Errorf("%d slow-peer warnings for one dead peer, want exactly 1", n)
	}
}

// The room has no subscribe-then-catch-up atomicity, so an event landing between
// Join and CatchUp is broadcast live and still sitting in the tail. The replay
// wins; the live copy must not reach the client a second time.
func TestUnseenDropsEventsTheCatchUpAlreadyCovered(t *testing.T) {
	// A discard logger: unseen logs at debug when it drops, and a nil *slog.Logger
	// would panic rather than no-op.
	discard := slog.New(slog.DiscardHandler)
	c := &wsClient{caughtUp: 5, log: discard}
	events := []domain.ScoreEvent{
		{EventID: "a", Seq: 4},
		{EventID: "b", Seq: 5},
		{EventID: "c", Seq: 6},
	}
	got := c.unseen(events)
	if len(got) != 1 || got[0].EventID != "c" {
		t.Errorf("unseen = %+v, want only the event above the watermark", got)
	}
	if len(events) != 3 || events[0].EventID != "a" {
		t.Error("unseen wrote through to the room's broadcast slice, which every peer shares")
	}
	if fresh := (&wsClient{log: discard}); len(fresh.unseen(events)) != 3 {
		t.Error("nothing should be filtered before a catch-up has happened")
	}
}

// setPingTimings gives one server instance fast ping timings so the reap is
// testable without waiting 30s. These are fields on the server, not package
// vars: a global swapped under a running suite races the keepalive goroutine of
// any hijacked connection an earlier test left behind, because httptest
// shutdown never joins those.
func setPingTimings(app *Server, interval, timeout time.Duration) {
	app.pingInterval = interval
	app.pongTimeout = timeout
}

// A TV that walked out of range leaves a half-open socket: the kernel still ACKs
// the pings, but nothing on the far side reads them, so no pong ever comes back.
// Detecting that has to actually free the peer slot, or the room fills with ghosts.
func TestKeepaliveReapsAPeerThatStopsAnswering(t *testing.T) {
	env := newEnv(t, nil, 10)
	setPingTimings(env.app, 40*time.Millisecond, 40*time.Millisecond)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}

	// Reading the catch-up and then going quiet is the whole trick: a client that
	// never reads never answers a ping.
	conn, _ := join(t, env, rm.Code(), "cli_tv", protocol.ModePlayer, 0)
	expectOp(t, conn, protocol.OpSnapshot)
	if got := rm.Peers(); got != 1 {
		t.Fatalf("peers = %d, want the TV counted", got)
	}

	deadline := time.Now().Add(5 * time.Second)
	for rm.Peers() > 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if got := rm.Peers(); got != 0 {
		t.Errorf("peers = %d after the pings stopped being answered, want 0", got)
	}
}

// http.Server.Shutdown leaves hijacked connections running, so the process would
// close the store out from under live handlers without Drain.
func TestDrainClosesLiveWebSockets(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	conn, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, conn, protocol.OpSnapshot)
	if got := rm.Peers(); got != 1 {
		t.Fatalf("peers = %d, want the socket registered", got)
	}

	// A real client keeps reading, which is what answers the close handshake.
	readCtx, readCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer readCancel()
	closed := make(chan error, 1)
	go func() {
		for {
			if _, _, err := conn.Read(readCtx); err != nil {
				closed <- err
				return
			}
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := env.app.Drain(ctx); err != nil {
		t.Fatalf("Drain: %v", err)
	}
	if got := rm.Peers(); got != 0 {
		t.Errorf("peers after the drain = %d, want the handler unwound first", got)
	}

	select {
	case err := <-closed:
		if got := websocket.CloseStatus(err); got != websocket.StatusServiceRestart {
			t.Errorf("close code = %d, want %d (service restart), err %v", got, websocket.StatusServiceRestart, err)
		}
	case <-time.After(5 * time.Second):
		t.Error("the socket stayed open through the drain")
	}

	// A socket accepted after the drain is refused, not added to a set that has
	// already been closed.
	late := dial(t, env.wsURL(code))
	hello(t, late, code, "cli_late", protocol.ModePlayer, 0)
	lateCtx, lateCancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer lateCancel()
	if _, _, err := late.Read(lateCtx); err == nil {
		t.Error("a socket was served after the drain started")
	}
}

// The exported batch sentinels have to be the ones actually on the wire, or a
// caller cannot classify the rejection at all.
func TestBatchLimitsCarryTheirSentinels(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()
	a, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)

	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents})
	frame := expectOp(t, a, protocol.OpError)
	if !strings.Contains(frame.Message, protocol.ErrEmptyBatch.Error()) {
		t.Errorf("empty batch message = %q, want it to carry %v", frame.Message, protocol.ErrEmptyBatch)
	}

	tooMany := make([]domain.ScoreEvent, protocol.MaxEventsPerFrame+1)
	for i := range tooMany {
		tooMany[i] = deltaEv("01JTOOMANY00000000000000"+strings.Repeat("Z", 3), "p_ana", 1)
	}
	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: tooMany})
	frame = expectOp(t, a, protocol.OpError)
	if !strings.Contains(frame.Message, protocol.ErrBatchTooBig.Error()) {
		t.Errorf("oversized message = %q, want it to carry %v", frame.Message, protocol.ErrBatchTooBig)
	}
	if !strings.Contains(frame.Message, fmt.Sprint(protocol.MaxEventsPerFrame)) {
		t.Errorf("oversized message = %q, want it to name the limit", frame.Message)
	}
	if got := rm.Meta().NextSeq; got != 0 {
		t.Errorf("an oversized batch was partially applied: next_seq = %d", got)
	}
}
