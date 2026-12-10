package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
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
	// frameFailures counts the consecutive frames this connection has sent that
	// the server refused. Only the read loop touches it, so it needs no lock.
	frameFailures int
	// frameTokens is the per-connection token bucket bounding how fast one
	// socket may push frames; read-loop-only, like the strike counter.
	frameTokens  float64
	frameUpdated time.Time
	// caughtUp is the highest seq the catch-up replay handed this peer. Written
	// before pump starts and read only by pump, so it needs no lock.
	caughtUp uint64
}

const (
	// frameRatePerSec and frameBurst bound how fast one connection may push
	// frames. Legitimate clients flush at most a few frames a second (the 200ms
	// debounce) plus one-shot offline-replay bursts; anything sustained is a
	// flood, and the refusals feed the strike counter.
	frameRatePerSec = 10
	frameBurst      = 40
)

func (c *wsClient) ID() string { return c.connID }

// ReadOnly marks a tv connection: it receives every frame and may never append.
func (c *wsClient) ReadOnly() bool { return c.mode == protocol.ModeTV }

// Send never blocks. A peer that cannot keep up is closed rather than buffered.
func (c *wsClient) Send(frame protocol.ServerFrame) {
	select {
	case c.send <- frame:
	default:
		if c.dropped.CompareAndSwap(false, true) {
			// The count names the cost: everything queued behind the rejected
			// frame dies with it, and the peer reconnects across a silent seq gap
			// it must catch up over -- operators can tell a bandwidth problem
			// from ordinary churn.
			c.log.Warn("closing slow peer", "client", c.id, "dropped_frames", len(c.send)+1)
			// CloseNow is what detaches the peer: it unblocks the read loop, which
			// runs the leave path and frees the slot the dead TV was holding.
			_ = c.conn.CloseNow()
		}
	}
}

// takeFrame spends one token from the per-connection bucket. The bucket starts
// full, refills at frameRatePerSec, and is only touched by the read loop.
func (c *wsClient) takeFrame(now time.Time) bool {
	if delta := now.Sub(c.frameUpdated).Seconds(); delta > 0 {
		c.frameTokens += delta * frameRatePerSec
		if c.frameTokens > frameBurst {
			c.frameTokens = frameBurst
		}
		c.frameUpdated = now
	}
	if c.frameTokens < 1 {
		return false
	}
	c.frameTokens--
	return true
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
	dropped := 0
	for _, ev := range events {
		if ev.Seq > c.caughtUp {
			out = append(out, ev)
		} else {
			dropped++
		}
	}
	if dropped > 0 {
		// Dropping is the filter's job -- the catch-up replay already delivered
		// these -- but a non-zero count means the Join/CatchUp race fired for
		// this peer. It should be rare; when a lost-score report arrives, this
		// line is what says whether the filter was the place to look.
		c.log.Debug("unseen filter dropped replayed events", "client", c.id, "dropped", dropped)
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

	ip := clientIP(r)
	// Reserve a slot before the upgrade: the cap is deliberately generous -- a
	// café party behind one NAT is legitimate -- so it only stops churn floods.
	s.connMu.Lock()
	if s.conns[ip] >= s.maxConns {
		s.connMu.Unlock()
		writeJSON(w, http.StatusTooManyRequests,
			protocol.Failure(protocol.ErrRateLimited, "too many connections from this address"))
		return
	}
	s.conns[ip]++
	s.connMu.Unlock()
	connReleased := false
	releaseConn := func() {
		if connReleased {
			return
		}
		connReleased = true
		s.connMu.Lock()
		s.conns[ip]--
		s.connMu.Unlock()
	}
	defer releaseConn()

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
		s.closeWithCode(conn, websocket.StatusServiceRestart, "server shutting down")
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
			s.closeWithCode(conn, websocket.StatusPolicyViolation, "handshake failed")
		}
		return
	}

	// A presented proof is checked before anything else: it is single-use and
	// bound to this address, and a valid one lets the join proceed without
	// further ceremony. An invalid or stale proof draws a fresh challenge.
	if hello.Proof != nil && !s.join.verify(ip, hello.Proof) {
		writeFrame(ctx, conn, protocol.ProofRequired(s.join.issue(ip)))
		s.closeWithCode(conn, websocket.StatusPolicyViolation, "proof required")
		return
	}

	rm, ok := s.mgr.Get(code)
	if !ok {
		s.refuseJoin(ctx, conn, ip, hello.Proofs)
		return
	}

	leave, err := s.mgr.Join(code, client)
	if err != nil {
		if errors.Is(err, room.ErrRoomFull) {
			writeFrame(ctx, conn, protocol.Failure(protocol.ErrRoomFull, "this room is full"))
			s.closeWithCode(conn, websocket.StatusTryAgainLater, "room full")
			return
		}
		// The room vanished between Get and Join: guess-shaped, gate it too.
		s.refuseJoin(ctx, conn, ip, hello.Proofs)
		return
	}
	defer leave()
	// A join that landed is not a guess: the address's failure count and its
	// outstanding challenges are cleared.
	s.join.succeeded(ip)

	// Catch up before the writer starts and before a single frame is written: a
	// live frame queued ahead of the snapshot would be folded onto a state the
	// joiner has not been sent yet.
	welcome, snapshot, tail := rm.CatchUp(hello.LastSeq)
	client.caughtUp = welcome.CurrentSeq
	// A catch-up write failure kills the connection, and the peer deserves to
	// know why: a silent return is indistinguishable from a clean peer-left in
	// the logs, and the distinct close reason tells a client that reconnecting
	// with its last_seq will catch up rather than resync.
	failCatchUp := func(stage string, err error) {
		s.log.Warn("catch-up write failed", "room", code, "client", client.id, "stage", stage, "err", err)
		s.closeWithCode(conn, websocket.StatusInternalError, "catch-up failed")
	}
	if err := writeFrame(ctx, conn, welcome); err != nil {
		failCatchUp("welcome", err)
		return
	}
	if snapshot != nil {
		if err := writeFrame(ctx, conn, *snapshot); err != nil {
			failCatchUp("snapshot", err)
			return
		}
	}
	if len(tail) > 0 {
		if err := writeFrame(ctx, conn, protocol.Events(tail)); err != nil {
			failCatchUp("tail", err)
			return
		}
	}

	// pump and keepalive are joined before the deferred teardown runs: an
	// unjoined pump can be mid-frame when CloseNow fires, and keepalive's ping
	// is a second writer on the same socket. cancel() unblocks both -- a write
	// in flight fails on the cancelled context -- so the wait stays bounded.
	var writers sync.WaitGroup
	writers.Add(2)
	go func() {
		defer writers.Done()
		s.pump(ctx, client)
	}()
	go func() {
		defer writers.Done()
		s.keepalive(ctx, cancel, client)
	}()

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
	cancel()
	writers.Wait()
	s.log.Info("peer left", "room", code, "client", client.id, "peers", rm.Peers())
}

// refuseJoin answers a join the room layer could not honour. Guess-shaped
// failures go through the join gate: a capable client past the threshold gets a
// challenge instead of an answer, a client that cannot solve gets a timeout,
// and an ordinary first-failer gets the plain error.
func (s *Server) refuseJoin(ctx context.Context, conn *websocket.Conn, ip string, proofsCapable bool) {
	switch s.join.failed(ip, proofsCapable) {
	case gateChallenge:
		writeFrame(ctx, conn, protocol.ProofRequired(s.join.issue(ip)))
		s.closeWithCode(conn, websocket.StatusPolicyViolation, "proof required")
	case gateLimit:
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrRateLimited, "too many join attempts from this address"))
		s.closeWithCode(conn, websocket.StatusTryAgainLater, "rate limited")
	default:
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrRoomNotFound, "Room does not exist."))
		s.closeWithCode(conn, websocket.StatusPolicyViolation, "room not found")
	}
}

// closeWithCode ends a handshake the server rejected with a reason a client can
// read off the close frame, not just an abnormal closure. Close waits for the
// peer's half of the close handshake, so it gets a deadline: a hostile peer that
// never answers must not pin the handler, and the deferred CloseNow releases the
// goroutine either way.
func (s *Server) closeWithCode(conn *websocket.Conn, code websocket.StatusCode, reason string) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		if err := conn.Close(code, reason); err != nil && !errors.Is(err, net.ErrClosed) {
			// The abandoned path used to swallow this silently: a peer that
			// never answers the close handshake leaves its reason frame undelivered,
			// and a persistent one is worth a debug line rather than a shrug.
			s.log.Debug("close handshake failed", "err", err)
		}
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
		id:           hello.ClientID,
		connID:       fmt.Sprintf("%s#%d", hello.ClientID, s.connSeq.Add(1)),
		mode:         mode,
		conn:         conn,
		send:         make(chan protocol.ServerFrame, sendBuffer),
		log:          s.log,
		frameTokens:  frameBurst,
		frameUpdated: time.Now(),
	}, hello, nil
}

// maxFrameFailures bounds the consecutive frames one connection may send that
// the server refuses. A well-behaved client's frames are processed or its
// outbox is told to drop them; a peer that keeps producing rejects would
// otherwise hold its slot forever, burning CPU on folds nobody will ever
// acknowledge.
const maxFrameFailures = 8

// errTooManyFailures tears down a connection that has crossed the cap.
var errTooManyFailures = errors.New("ws: too many consecutive frame failures")

// frameFailed records a refused frame and reports whether the peer has crossed
// the cap, in which case the read loop must stop.
func (s *Server) frameFailed(client *wsClient, code, why string) bool {
	client.frameFailures++
	if client.frameFailures < maxFrameFailures {
		return false
	}
	s.log.Warn("closing peer after repeated frame failures",
		"room", code, "client", client.id, "failures", client.frameFailures, "last", why)
	return true
}

func (s *Server) handleFrame(ctx context.Context, client *wsClient, code string, data []byte) error {
	var frame protocol.ClientFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		client.Send(protocol.Failure(protocol.ErrBadRequest, "frame is not valid JSON"))
		if s.frameFailed(client, code, "invalid JSON") {
			return errTooManyFailures
		}
		return nil
	}

	// The per-connection frame budget bounds what one socket can burn on folds
	// and broadcasts. HELLO is exempt: it happens once per connection (plus
	// proof retries), and rate-limiting it would fight the join gate.
	if frame.Op != protocol.OpHello && !client.takeFrame(time.Now()) {
		client.Send(protocol.Failure(protocol.ErrRateLimited, "too many frames; slow down"))
		if s.frameFailed(client, code, "frame rate") {
			return errTooManyFailures
		}
		return nil
	}

	switch frame.Op {
	case protocol.OpHello:
		// A repeat HELLO on an already-registered socket is a client retry; the
		// catch-up it asks for is harmless to ignore because the socket never
		// stopped receiving.
		client.frameFailures = 0
		return nil

	case protocol.OpEvents:
		if client.ReadOnly() {
			client.Send(protocol.Failure(protocol.ErrReadOnly, "tv connections are read-only"))
			if s.frameFailed(client, code, "tv append") {
				return errTooManyFailures
			}
			return nil
		}
		if len(frame.Events) == 0 {
			client.Send(protocol.Failure(protocol.ErrBadRequest, protocol.ErrEmptyBatch.Error()))
			if s.frameFailed(client, code, "empty batch") {
				return errTooManyFailures
			}
			return nil
		}
		if len(frame.Events) > protocol.MaxEventsPerFrame {
			client.Send(protocol.Failure(protocol.ErrBadRequest,
				fmt.Sprintf("%v (max %d)", protocol.ErrBatchTooBig, protocol.MaxEventsPerFrame)))
			if s.frameFailed(client, code, "batch too big") {
				return errTooManyFailures
			}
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
			if s.frameFailed(client, code, "all events rejected") {
				return errTooManyFailures
			}
			return nil
		}

		applied, err := s.mgr.Append(code, valid)
		if err != nil {
			if errors.Is(err, room.ErrRoomNotFound) {
				client.Send(protocol.Failure(protocol.ErrRoomNotFound, "Room does not exist."))
				return err
			}
			s.log.Warn("append rejected", "room", code, "err", err)
			var rej *room.RejectedEventError
			if errors.As(err, &rej) {
				client.Send(protocol.Rejected(protocol.ErrBadRequest, rej.Error(), []string{rej.EventID}))
				if s.frameFailed(client, code, "rejected event") {
					return errTooManyFailures
				}
				return nil
			}
			// The full error is logged above; the client only gets a fixed string.
			// err.Error() from room/store can carry bbolt internals (file paths,
			// transaction wording) to an unauthenticated peer, and none of it is
			// actionable for the sender.
			client.Send(protocol.Failure(protocol.ErrInternal, "events could not be applied"))
			if s.frameFailed(client, code, "append failed") {
				return errTooManyFailures
			}
			return nil
		}
		// An event the server already had earns no broadcast echo, so the sender
		// would wait forever for a confirmation that never comes -- the stuck
		// pending dot, and events a snapshot absorbed would linger in its
		// overlay. Name them back so the outbox can retire them.
		if ack := dedupedIDs(valid, applied); len(ack) > 0 {
			client.Send(protocol.Ack(ack))
		}
		client.frameFailures = 0
		return nil

	default:
		client.Send(protocol.Failure(protocol.ErrBadRequest, "unknown op "+frame.Op))
		return nil
	}
}

// dedupedIDs names the events of a batch the server already had: valid minus
// applied. In-batch duplicates are not reported -- the applied copy's broadcast
// echo retires the id all by itself.
func dedupedIDs(valid, applied []domain.ScoreEvent) []string {
	appliedIDs := make(map[string]bool, len(applied))
	for _, ev := range applied {
		appliedIDs[ev.EventID] = true
	}
	var out []string
	seen := make(map[string]bool, len(valid))
	for _, ev := range valid {
		if appliedIDs[ev.EventID] || seen[ev.EventID] {
			continue
		}
		seen[ev.EventID] = true
		out = append(out, ev.EventID)
	}
	return out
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
	t := time.NewTicker(s.pingInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			pingCtx, pingCancel := context.WithTimeout(ctx, s.pongTimeout)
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
