package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"github.com/codatory/scorekeeper/internal/domain"
	"github.com/codatory/scorekeeper/internal/protocol"
	"github.com/codatory/scorekeeper/internal/room"
)

const (
	// handshakeTimeout bounds how long a socket may sit un-HELLOed.
	handshakeTimeout = 10 * time.Second
	// sendBuffer is how many frames a slow peer may fall behind before it is
	// dropped. Dropping is deliberate: an unbounded queue turns one dead TV into
	// an out-of-memory server.
	sendBuffer = 64
)

var (
	// pingInterval detects the half-open sockets a ship's Wi-Fi leaves behind, so
	// a TV that walked away stops counting against the peer limit. Both this and
	// pongTimeout are vars only so the reap is testable without waiting 40s.
	pingInterval = 30 * time.Second
	// pongTimeout bounds how long a ping waits for its pong before the peer is
	// treated as gone.
	pongTimeout = 10 * time.Second
)

// errHandshake marks a HELLO the server rejected, as opposed to a socket that
// simply died before it said anything.
var errHandshake = errors.New("ws: handshake rejected")

// wsClient is one connected phone or TV. It satisfies room.Subscriber.
type wsClient struct {
	id string
	// connID keys the hub. It cannot be the client_id: two tabs in one browser
	// share a device identity, and keying on it let the second HELLO silence the
	// first, then unregister whichever tab outlived the other.
	connID string
	mode   string
	conn   *websocket.Conn
	send   chan protocol.ServerFrame
	log    *slog.Logger
	// dropped guards the slow-peer warn-and-close so it happens once, not once
	// per broadcast for a socket that is already gone.
	dropped atomic.Bool
	// caughtUp is the highest seq the catch-up replay handed this peer. Written
	// before pump starts and read only by pump, so it needs no lock.
	caughtUp uint64
}

func (c *wsClient) ID() string { return c.connID }

// ReadOnly marks a tv connection: it receives every frame and may never append.
func (c *wsClient) ReadOnly() bool { return c.mode == protocol.ModeTV }

// Send never blocks. A peer that cannot keep up is closed rather than buffered.
func (c *wsClient) Send(frame protocol.ServerFrame) {
	select {
	case c.send <- frame:
	default:
		if c.dropped.CompareAndSwap(false, true) {
			c.log.Warn("closing slow peer", "client", c.id)
			// CloseNow is what detaches the peer: it unblocks the read loop, which
			// runs the leave path and frees the slot the dead TV was holding.
			_ = c.conn.CloseNow()
		}
	}
}

// unseen drops the events a live frame carries that the catch-up replay already
// covered. The room has no subscribe-then-catch-up atomicity, so an event landing
// between Join and CatchUp is both broadcast to this peer and still in the tail
// it was sent; a second SCORE_DELTA would double-count.
func (c *wsClient) unseen(events []domain.ScoreEvent) []domain.ScoreEvent {
	if c.caughtUp == 0 {
		return events
	}
	out := make([]domain.ScoreEvent, 0, len(events))
	for _, ev := range events {
		if ev.Seq > c.caughtUp {
			out = append(out, ev)
		}
	}
	return out
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("room")))
	if !domain.ValidRoomCode(code) {
		writeJSON(w, http.StatusBadRequest,
			protocol.Failure(protocol.ErrBadRequest, "room must be a 4-character code"))
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// No context takeover keeps per-connection memory flat, which is the
		// trade a small VPS wants; the threshold matches the spec's 512 bytes.
		CompressionMode:      websocket.CompressionNoContextTakeover,
		CompressionThreshold: 512,
		OriginPatterns:       s.origins,
	})
	if err != nil {
		s.log.Debug("websocket accept failed", "room", code, "err", err)
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(s.maxFrame)

	// Registered before anything can block: a socket accepted after a drain
	// started must not survive into the store close either.
	untrack, open := s.track(conn)
	if !open {
		closeWithCode(conn, websocket.StatusServiceRestart, "server shutting down")
		return
	}
	defer untrack()

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	client, hello, err := s.handshake(ctx, conn, code)
	if err != nil {
		if errors.Is(err, errHandshake) {
			// The reason went out in an ERROR frame; repeating it in the close code
			// is what a client that ignores frames still sees.
			closeWithCode(conn, websocket.StatusPolicyViolation, "handshake failed")
		}
		return
	}

	rm, ok := s.mgr.Get(code)
	if !ok {
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrRoomNotFound, "Room does not exist."))
		closeWithCode(conn, websocket.StatusPolicyViolation, "room not found")
		return
	}

	leave, err := s.mgr.Join(code, client)
	if err != nil {
		if errors.Is(err, room.ErrRoomFull) {
			writeFrame(ctx, conn, protocol.Failure(protocol.ErrRoomFull, "this room is full"))
			closeWithCode(conn, websocket.StatusTryAgainLater, "room full")
			return
		}
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrRoomNotFound, "Room does not exist."))
		closeWithCode(conn, websocket.StatusPolicyViolation, "room not found")
		return
	}
	defer leave()

	// Catch up before the writer starts and before a single frame is written: a
	// live frame queued ahead of the snapshot would be folded onto a state the
	// joiner has not been sent yet.
	welcome, snapshot, tail := rm.CatchUp(hello.LastSeq)
	client.caughtUp = welcome.CurrentSeq
	if err := writeFrame(ctx, conn, welcome); err != nil {
		return
	}
	if snapshot != nil {
		if err := writeFrame(ctx, conn, *snapshot); err != nil {
			return
		}
	}
	if len(tail) > 0 {
		if err := writeFrame(ctx, conn, protocol.Events(tail)); err != nil {
			return
		}
	}

	go s.pump(ctx, client)
	go s.keepalive(ctx, cancel, client)

	s.log.Info("peer joined", "room", code, "client", client.id, "mode", client.mode, "peers", rm.Peers())
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			break
		}
		if err := s.handleFrame(ctx, client, code, data); err != nil {
			break
		}
	}
	s.log.Info("peer left", "room", code, "client", client.id, "peers", rm.Peers())
}

// closeWithCode ends a handshake the server rejected with a reason a client can
// read off the close frame, not just an abnormal closure. Close waits for the
// peer's half of the close handshake, so it gets a deadline: a hostile peer that
// never answers must not pin the handler, and the deferred CloseNow releases the
// goroutine either way.
func closeWithCode(conn *websocket.Conn, code websocket.StatusCode, reason string) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = conn.Close(code, reason)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
	}
}

// handshake reads and validates the first frame, then builds the client.
func (s *Server) handshake(ctx context.Context, conn *websocket.Conn, code string) (*wsClient, protocol.ClientFrame, error) {
	readCtx, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()

	_, data, err := conn.Read(readCtx)
	if err != nil {
		return nil, protocol.ClientFrame{}, err
	}

	var hello protocol.ClientFrame
	if err := json.Unmarshal(data, &hello); err != nil {
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrBadRequest, "HELLO is not valid JSON"))
		return nil, hello, fmt.Errorf("%w: HELLO is not valid JSON", errHandshake)
	}
	if hello.Op != protocol.OpHello {
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrBadRequest, "the first frame must be HELLO"))
		return nil, hello, fmt.Errorf("%w: the first frame must be HELLO", errHandshake)
	}
	hello.RoomCode = strings.ToUpper(strings.TrimSpace(hello.RoomCode))
	if err := protocol.ValidateHello(hello); err != nil {
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrBadRequest, err.Error()))
		return nil, hello, fmt.Errorf("%w: %v", errHandshake, err)
	}
	if hello.RoomCode != code {
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrBadRequest, "HELLO room_code does not match the connection URL"))
		return nil, hello, fmt.Errorf("%w: room_code does not match the connection URL", errHandshake)
	}
	mode := hello.Mode
	if mode == "" {
		mode = protocol.ModePlayer
	}
	return &wsClient{
		id:     hello.ClientID,
		connID: fmt.Sprintf("%s#%d", hello.ClientID, s.connSeq.Add(1)),
		mode:   mode,
		conn:   conn,
		send:   make(chan protocol.ServerFrame, sendBuffer),
		log:    s.log,
	}, hello, nil
}

func (s *Server) handleFrame(ctx context.Context, client *wsClient, code string, data []byte) error {
	var frame protocol.ClientFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		client.Send(protocol.Failure(protocol.ErrBadRequest, "frame is not valid JSON"))
		return nil
	}

	switch frame.Op {
	case protocol.OpHello:
		// A repeat HELLO on an already-registered socket is a client retry; the
		// catch-up it asks for is harmless to ignore because the socket never
		// stopped receiving.
		return nil

	case protocol.OpEvents:
		if client.ReadOnly() {
			client.Send(protocol.Failure(protocol.ErrReadOnly, "tv connections are read-only"))
			return nil
		}
		if len(frame.Events) == 0 {
			client.Send(protocol.Failure(protocol.ErrBadRequest, protocol.ErrEmptyBatch.Error()))
			return nil
		}
		if len(frame.Events) > protocol.MaxEventsPerFrame {
			client.Send(protocol.Failure(protocol.ErrBadRequest,
				fmt.Sprintf("%v (max %d)", protocol.ErrBatchTooBig, protocol.MaxEventsPerFrame)))
			return nil
		}

		valid := make([]domain.ScoreEvent, 0, len(frame.Events))
		var rejected []string
		for _, ev := range frame.Events {
			if err := protocol.ValidateEvent(code, ev); err != nil {
				rejected = append(rejected, ev.EventID)
				continue
			}
			valid = append(valid, ev)
		}
		if len(rejected) > 0 {
			// Naming the ids lets the sender drop them from its outbox instead of
			// retrying a permanently bad event forever.
			client.Send(protocol.Rejected(protocol.ErrBadRequest,
				fmt.Sprintf("%d event(s) in this frame were rejected", len(rejected)), rejected))
		}
		if len(valid) == 0 {
			return nil
		}

		if _, err := s.mgr.Append(code, valid); err != nil {
			if errors.Is(err, room.ErrRoomNotFound) {
				client.Send(protocol.Failure(protocol.ErrRoomNotFound, "Room does not exist."))
				return err
			}
			s.log.Warn("append rejected", "room", code, "err", err)
			var rej *room.RejectedEventError
			if errors.As(err, &rej) {
				client.Send(protocol.Rejected(protocol.ErrBadRequest, rej.Error(), []string{rej.EventID}))
				return nil
			}
			client.Send(protocol.Failure(protocol.ErrBadRequest, "events rejected: "+err.Error()))
		}
		return nil

	default:
		client.Send(protocol.Failure(protocol.ErrBadRequest, "unknown op "+frame.Op))
		return nil
	}
}

// pump is the single writer for a connection: coder/websocket allows concurrent
// reads but writes are serialised through this goroutine.
func (s *Server) pump(ctx context.Context, client *wsClient) {
	for {
		select {
		case <-ctx.Done():
			return
		case frame := <-client.send:
			if frame.Op == protocol.OpEvents {
				frame.Events = client.unseen(frame.Events)
				if len(frame.Events) == 0 {
					continue
				}
			}
			raw, err := json.Marshal(frame)
			if err != nil {
				s.log.Error("marshal frame failed", "err", err)
				continue
			}
			if err := client.conn.Write(ctx, websocket.MessageText, raw); err != nil {
				return
			}
		}
	}
}

func (s *Server) keepalive(ctx context.Context, cancel context.CancelFunc, client *wsClient) {
	t := time.NewTicker(pingInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			pingCtx, pingCancel := context.WithTimeout(ctx, pongTimeout)
			err := client.conn.Ping(pingCtx)
			pingCancel()
			if err != nil {
				// Ping waits for the pong, so a failure means the peer is gone or
				// the wire died. Cancelling is what reaps it: the read loop unblocks,
				// the leave path runs, and the peer stops holding a slot.
				cancel()
				return
			}
		}
	}
}

func writeFrame(ctx context.Context, conn *websocket.Conn, frame protocol.ServerFrame) error {
	raw, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return conn.Write(writeCtx, websocket.MessageText, raw)
}
