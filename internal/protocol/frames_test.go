package protocol

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/codatory/scorekeeper/internal/domain"
)

func TestValidateHelloBoundsClientID(t *testing.T) {
	// The id goes straight into logs and the hub key: an unauthenticated peer
	// must not be able to write unbounded or multi-line data into the operator's
	// logs.
	normal := ClientFrame{Op: OpHello, RoomCode: "ABCD", ClientID: "01JDEVICE0000000000000000"}
	if err := ValidateHello(normal); err != nil {
		t.Fatalf("a normal device id was refused: %v", err)
	}
	tooLong := ClientFrame{Op: OpHello, RoomCode: "ABCD", ClientID: strings.Repeat("x", 65)}
	if err := ValidateHello(tooLong); err == nil {
		t.Error("a 65-byte client_id was accepted")
	}
	control := ClientFrame{Op: OpHello, RoomCode: "ABCD", ClientID: "cli\nforged"}
	if err := ValidateHello(control); err == nil {
		t.Error("a client_id with a newline was accepted")
	}
}

// The envelope check promises a JSON object. Unmarshal accepts the literal null
// by leaving the probe map nil, so without an explicit nil check a "payload":
// null frame passes validation and only fails later inside the reducer, where
// the sender gets no event_id back to drop from its outbox.
func TestValidateEventRejectsNullPayload(t *testing.T) {
	ev := domain.ScoreEvent{
		EventID: "01JNULLPAYLOAD000000000000",
		Type:    domain.EvtScoreDelta,
		Payload: json.RawMessage(`null`),
	}
	err := ValidateEvent("ABCD", ev)
	if err == nil {
		t.Fatal("a null payload passed the JSON-object check")
	}
	if !errors.Is(err, ErrBadEvent) {
		t.Errorf("err = %v, want it to wrap ErrBadEvent", err)
	}
}

func TestValidateEventPayloadShapes(t *testing.T) {
	for _, tc := range []struct {
		name    string
		payload string
		wantErr bool
	}{
		{"object", `{"delta":1}`, false},
		{"empty object", `{}`, false},
		{"absent", ``, false},
		{"null", `null`, true},
		{"array", `[1,2]`, true},
		{"string", `"x"`, true},
		{"number", `7`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ev := domain.ScoreEvent{
				EventID: "01JSHAPES00000000000000000",
				Type:    domain.EvtScoreDelta,
				Payload: json.RawMessage(tc.payload),
			}
			if err := ValidateEvent("ABCD", ev); (err != nil) != tc.wantErr {
				t.Errorf("ValidateEvent(%q) = %v, wantErr %v", tc.payload, err, tc.wantErr)
			}
		})
	}
}
