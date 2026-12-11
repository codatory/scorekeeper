// Package protocol holds the JSON wire frames and their validation. Everything
// crosses the boundary through these structs, so the shape the phones and TVs
// speak is defined once.
package protocol

import (
	"encoding/json"
	"errors"
	"fmt"

	"github.com/codatory/scorekeeper/internal/domain"
)

// Client -> server ops.
const (
	OpHello  = "HELLO"
	OpEvents = "EVENTS"
)

// Server -> client ops. EVENTS is shared by both directions.
const (
	OpWelcome  = "WELCOME"
	OpSnapshot = "SNAPSHOT"
	OpError    = "ERROR"
	OpAck      = "ACK"
)

// Connection modes. A tv connection is read-only: it receives every frame and
// may never append.
const (
	ModePlayer = "player"
	ModeTV     = "tv"
)

// Error codes carried by ERROR frames.
const (
	ErrRoomNotFound  = "ROOM_NOT_FOUND"
	ErrBadRequest    = "BAD_REQUEST"
	ErrNotFound      = "NOT_FOUND"
	ErrReadOnly      = "READ_ONLY"
	ErrRateLimited   = "RATE_LIMITED"
	ErrRoomFull      = "ROOM_FULL"
	ErrRoomExists    = "ROOM_EXISTS"
	ErrProofRequired = "PROOF_REQUIRED"
	ErrInternal      = "INTERNAL"
)

// ClientFrame is a HELLO or an EVENTS frame.
type ClientFrame struct {
	Op       string              `json:"op"`
	RoomCode string              `json:"room_code,omitempty"`
	ClientID string              `json:"client_id,omitempty"`
	Mode     string              `json:"mode,omitempty"`
	LastSeq  uint64              `json:"last_seq"`
	Events   []domain.ScoreEvent `json:"events,omitempty"`
	// Proofs advertises that this client can answer a PROOF_REQUIRED
	// challenge. Only capable clients are challenged, so an older client never
	// locks itself out with a puzzle it cannot solve.
	Proofs bool `json:"proofs,omitempty"`
	// Proof is the client's answer to a challenge issued for this address.
	Proof *JoinProof `json:"proof,omitempty"`
}

// ServerFrame is a WELCOME, SNAPSHOT, EVENTS or ERROR frame. Fields are
// per-op; CurrentSeq is never omitted so a brand-new room's seq 0 is explicit.
type ServerFrame struct {
	Op         string              `json:"op"`
	CurrentSeq uint64              `json:"current_seq"`
	SnapSeq    uint64              `json:"snap_seq"`
	State      *domain.RoomState   `json:"state,omitempty"`
	Events     []domain.ScoreEvent `json:"events,omitempty"`
	Code       string              `json:"code,omitempty"`
	Message    string              `json:"message,omitempty"`
	// Rejected names event_ids the server will never accept, so the sender can
	// drop them from its outbox instead of retrying a bad event forever.
	Rejected []string `json:"rejected,omitempty"`
	// Acknowledged names event_ids the server already had when they arrived.
	Acknowledged []string `json:"acknowledged,omitempty"`
	// Proof carries a hashcash challenge on a PROOF_REQUIRED frame.
	Proof *ProofChallenge `json:"proof,omitempty"`
}

func Welcome(currentSeq uint64) ServerFrame {
	return ServerFrame{Op: OpWelcome, CurrentSeq: currentSeq}
}

func Snapshot(snapSeq uint64, state *domain.RoomState) ServerFrame {
	return ServerFrame{Op: OpSnapshot, SnapSeq: snapSeq, State: state}
}

func Events(events []domain.ScoreEvent) ServerFrame {
	return ServerFrame{Op: OpEvents, Events: events}
}

func Failure(code, message string) ServerFrame {
	return ServerFrame{Op: OpError, Code: code, Message: message}
}

// Rejected reports event_ids that were dropped, naming them so the sender's
// outbox can forget them rather than retry them on every reconnect.
func Rejected(code, message string, eventIDs []string) ServerFrame {
	return ServerFrame{Op: OpError, Code: code, Message: message, Rejected: eventIDs}
}

// Ack names event_ids the server already had when a client sent them. A deduped
// resend earns no broadcast echo, so without this the sender would wait forever
// for a confirmation that never comes -- the stuck pending dot -- and events a
// snapshot absorbed would linger in its overlay.
func Ack(eventIDs []string) ServerFrame {
	return ServerFrame{Op: OpAck, Acknowledged: eventIDs}
}

// JoinProof is a client's answer to a PROOF_REQUIRED challenge: the nonce
// whose SHA-256 over challenge||nonce has at least `difficulty` leading zero
// bits. Hashcash-style -- verification is constant work, the cost sits on the
// sender, and both sides stay simple enough to pin with shared test vectors.
type JoinProof struct {
	Challenge string `json:"challenge"`
	Nonce     string `json:"nonce"`
}

// ProofChallenge is a single-use challenge the server issues to a suspect
// address. The challenge string is random and bound to that address; a proof
// is accepted once, within the challenge TTL.
type ProofChallenge struct {
	Challenge  string `json:"challenge"`
	Difficulty int    `json:"difficulty"`
}

// ProofRequired asks the sender to solve a challenge before the server answers
// another join attempt from this address. Only guess-shaped join failures draw
// it; a correct code always joins without one.
func ProofRequired(challenge ProofChallenge) ServerFrame {
	return ServerFrame{Op: OpError, Code: ErrProofRequired, Message: "solve the proof and retry the join", Proof: &challenge}
}

var (
	ErrNoOp         = errors.New("protocol: frame has no op")
	ErrUnknownOp    = errors.New("protocol: unknown op")
	ErrBadHello     = errors.New("protocol: malformed HELLO")
	ErrBadEvent     = errors.New("protocol: malformed event")
	ErrEmptyBatch   = errors.New("protocol: EVENTS frame carries no events")
	ErrBatchTooBig  = errors.New("protocol: EVENTS frame carries too many events")
	ErrUnknownEvent = errors.New("protocol: unknown event type")
)

// MaxEventsPerFrame bounds how much a single frame may claim, so one client
// cannot make the server fold an unbounded batch under one lock.
const MaxEventsPerFrame = 256

var knownEventTypes = map[string]bool{
	domain.EvtPlayerUpsert:  true,
	domain.EvtGameStarted:   true,
	domain.EvtScoreDelta:    true,
	domain.EvtScoreSet:      true,
	domain.EvtRoundFieldSet: true,
	domain.EvtRoundStateSet: true,
	domain.EvtGameFinished:  true,
	domain.EvtPresetUpsert:  true,
	domain.EvtPresetDelete:  true,
	domain.EvtClockSet:      true,
	domain.EvtBracketSet:    true,
	domain.EvtBracketResult: true,
}

// ValidEventType reports whether typ is in the event catalog.
func ValidEventType(typ string) bool {
	return knownEventTypes[typ]
}

// ValidateHello checks a HELLO frame. An empty Mode is treated as "player".
func ValidateHello(f ClientFrame) error {
	if f.RoomCode == "" || !domain.ValidRoomCode(f.RoomCode) {
		return fmt.Errorf("%w: room_code must be 4 Crockford characters", ErrBadHello)
	}
	if f.ClientID == "" {
		return fmt.Errorf("%w: client_id is required", ErrBadHello)
	}
	// The id goes straight into logs and the hub key. Bound its length and keep
	// control characters out: an unauthenticated peer must not be able to write
	// unbounded or multi-line data into the operator's logs.
	if len(f.ClientID) > 64 {
		return fmt.Errorf("%w: client_id is too long (max 64 bytes)", ErrBadHello)
	}
	for _, r := range f.ClientID {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("%w: client_id contains control characters", ErrBadHello)
		}
	}
	switch f.Mode {
	case "", ModePlayer, ModeTV:
		return nil
	default:
		return fmt.Errorf("%w: unknown mode %q", ErrBadHello, f.Mode)
	}
}

// ValidateEvent checks the envelope. Payload contents are the reducer's problem;
// this only rejects frames that could not possibly fold.
func ValidateEvent(roomCode string, ev domain.ScoreEvent) error {
	if ev.EventID == "" {
		return fmt.Errorf("%w: event_id is required", ErrBadEvent)
	}
	if ev.RoomCode != "" && ev.RoomCode != roomCode {
		return fmt.Errorf("%w: event room_code %q does not match %q", ErrBadEvent, ev.RoomCode, roomCode)
	}
	if !ValidEventType(ev.Type) {
		return fmt.Errorf("%w: %q", ErrUnknownEvent, ev.Type)
	}
	if len(ev.Payload) > 0 {
		var probe map[string]json.RawMessage
		if err := json.Unmarshal(ev.Payload, &probe); err != nil {
			return fmt.Errorf("%w: payload must be a JSON object: %v", ErrBadEvent, err)
		}
		if probe == nil {
			// Unmarshal accepts the literal null by leaving the map nil, so the
			// error above alone does not make this the object check it claims.
			return fmt.Errorf("%w: payload must be a JSON object", ErrBadEvent)
		}
	}
	return nil
}
