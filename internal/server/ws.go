package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/codatory/scorekeeper/internal/domain"
	"github.com/codatory/scorekeeper/internal/protocol"
	"github.com/codatory/scorekeeper/internal/room"
)

const (
	// handshakeTimeout bounds how long a socket may sit un-HELLOed.
	handshakeTimeout = 10 * time.Second
	// pingInterval detects the half-open sockets a ship's Wi-Fi leaves behind, so
	// a TV that walked away stops counting against the peer limit.
	pingInterval = 30 * time.Second
	// sendBuffer is how many frames a slow peer may fall behind before it is
	// dropped. Dropping is deliberate: an unbounded queue turns one dead TV into
	// an out-of-memory server.
	sendBuffer = 64
)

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
}

func (c *wsClient) ID() string { return c.connID }

// ReadOnly marks a tv connection: it receives every frame and may never append.
func (c *wsClient) ReadOnly() bool { return c.mode == protocol.ModeTV }

// Send never blocks. A peer that cannot keep up is closed rather than buffered.
func (c *wsClient) Send(frame protocol.ServerFrame) {
	select {
	case c.send <- frame:
	default:
		c.log.Warn("closing slow peer", "client", c.id)
		_ = c.conn.CloseNow()
	}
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

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	client, hello, err := s.handshake(ctx, conn, code)
	if err != nil {
		return
	}

	rm, ok := s.mgr.Get(code)
	if !ok {
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrRoomNotFound, "Room does not exist."))
		return
	}

	leave, err := s.mgr.Join(code, client)
	if err != nil {
		if errors.Is(err, room.ErrRoomFull) {
			writeFrame(ctx, conn, protocol.Failure(protocol.ErrRoomFull, "this room is full"))
			return
		}
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrRoomNotFound, "Room does not exist."))
		return
	}
	defer leave()

	go s.pump(ctx, client)
	go s.keepalive(ctx, client)

	welcome, snapshot, tail := rm.CatchUp(hello.LastSeq)
	client.Send(welcome)
	if snapshot != nil {
		client.Send(*snapshot)
	}
	if len(tail) > 0 {
		client.Send(protocol.Events(tail))
	}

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
		return nil, hello, err
	}
	if hello.Op != protocol.OpHello {
		problem := protocol.Failure(protocol.ErrBadRequest, "the first frame must be HELLO")
		writeFrame(ctx, conn, problem)
		return nil, hello, errors.New(problem.Message)
	}
	hello.RoomCode = strings.ToUpper(strings.TrimSpace(hello.RoomCode))
	if err := protocol.ValidateHello(hello); err != nil {
		writeFrame(ctx, conn, protocol.Failure(protocol.ErrBadRequest, err.Error()))
		return nil, hello, err
	}
	if hello.RoomCode != code {
		problem := protocol.Failure(protocol.ErrBadRequest, "HELLO room_code does not match the connection URL")
		writeFrame(ctx, conn, problem)
		return nil, hello, errors.New(problem.Message)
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
			return nil
		}
		if len(frame.Events) > protocol.MaxEventsPerFrame {
			client.Send(protocol.Failure(protocol.ErrBadRequest,
				fmt.Sprintf("at most %d events per frame", protocol.MaxEventsPerFrame)))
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

func (s *Server) keepalive(ctx context.Context, client *wsClient) {
	t := time.NewTicker(pingInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := client.conn.Ping(pingCtx)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func writeFrame(ctx context.Context, conn *websocket.Conn, frame protocol.ServerFrame) {
	raw, err := json.Marshal(frame)
	if err != nil {
		return
	}
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	_ = conn.Write(writeCtx, websocket.MessageText, raw)
}
