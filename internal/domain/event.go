package domain

import (
	"encoding/json"
	"sort"
)

// Event types. Scope and conflict strategy are documented in the spec's event
// catalog; the reducer is the only place that interprets them.
const (
	EvtPlayerUpsert  = "PLAYER_UPSERT"
	EvtGameStarted   = "GAME_STARTED"
	EvtScoreDelta    = "SCORE_DELTA"
	EvtScoreSet      = "SCORE_SET"
	EvtRoundFieldSet = "ROUND_FIELD_SET"
	EvtRoundStateSet = "ROUND_STATE_SET"
	EvtGameFinished  = "GAME_FINISHED"
	EvtPresetUpsert  = "PRESET_UPSERT"
	EvtPresetDelete  = "PRESET_DELETE"
	EvtClockSet      = "CLOCK_SET"
	EvtBracketSet    = "BRACKET_SET"
	EvtBracketResult = "BRACKET_RESULT"
)

// ScoreEvent is the immutable mutation envelope. Seq is 0 while an event is
// still sitting in a client's offline outbox; the server assigns the canonical
// monotonic value on ingest.
type ScoreEvent struct {
	EventID  string          `json:"event_id"`
	RoomCode string          `json:"room_code"`
	Seq      uint64          `json:"seq"`
	ActorID  string          `json:"actor_id"`
	Type     string          `json:"type"`
	Payload  json.RawMessage `json:"payload"`
}

// SortEvents orders an event batch the way every fold must see it: canonical
// server sequence first, then ULID event_id, which is itself time-ordered. That
// makes the order of a batch of unsynced (seq == 0) events deterministic without
// a clock, and it is reproduced identically in TypeScript.
func SortEvents(events []ScoreEvent) {
	sort.SliceStable(events, func(i, j int) bool {
		if events[i].Seq != events[j].Seq {
			return events[i].Seq < events[j].Seq
		}
		return events[i].EventID < events[j].EventID
	})
}

// Fold applies events in canonical order and returns the resulting state.
//
// On error the returned state is partially applied: events before the offender
// already mutated it. Callers must discard it and reload -- folding further
// events into it, or publishing it, makes the half-applied state permanent.
func Fold(state *RoomState, events []ScoreEvent) (*RoomState, error) {
	sorted := make([]ScoreEvent, len(events))
	copy(sorted, events)
	SortEvents(sorted)
	for _, ev := range sorted {
		if err := ApplyEvent(state, ev); err != nil {
			return state, err
		}
	}
	return state, nil
}

// decodePayload unmarshals an event payload into out, treating a missing or
// empty payload as an empty object so every event shape stays total.
func decodePayload(ev ScoreEvent, out any) error {
	if len(ev.Payload) == 0 {
		return json.Unmarshal([]byte("{}"), out)
	}
	return json.Unmarshal(ev.Payload, out)
}

// --- payload shapes -------------------------------------------------------
//
// Optional fields are pointers so "absent" is distinguishable from "zero", and
// a JSON null means "clear this field".

type playerUpsertPayload struct {
	Player struct {
		ID     string  `json:"id"`
		Name   *string `json:"name"`
		Color  *string `json:"color"`
		Active *bool   `json:"active"`
	} `json:"player"`
}

type gameStartedPayload struct {
	GameID       string         `json:"game_id"`
	TemplateID   string         `json:"template_id"`
	Engine       string         `json:"engine"`
	Title        string         `json:"title"`
	Config       map[string]any `json:"config"`
	Participants []string       `json:"participants"`
	DealerIndex  *int           `json:"dealer_index"`
	CurrentRound *int           `json:"current_round"`
	RoundPhase   *string        `json:"round_phase"`
	StartedAt    string         `json:"started_at"`
}

type scoreWritePayload struct {
	Round    *int    `json:"round"`
	PlayerID string  `json:"player_id"`
	Track    *string `json:"track"`
	// Pointers like every other optional field: absent and explicit null both
	// decode to nil, which the reducer refuses as malformed rather than reading
	// as a deliberate zero. Plain float64 flattened both to 0 and forced a
	// second decode of the same payload just to probe presence.
	Delta *float64 `json:"delta"`
	Value *float64 `json:"value"`
}

type roundFieldSetPayload struct {
	Round    *int            `json:"round"`
	PlayerID string          `json:"player_id"`
	Field    string          `json:"field"`
	Value    json.RawMessage `json:"value"`
}

type roundStateSetPayload struct {
	CurrentRound *int    `json:"current_round"`
	RoundPhase   *string `json:"round_phase"`
	DealerIndex  *int    `json:"dealer_index"`
	Cards        *int    `json:"cards"`
	Round        *int    `json:"round"`
}

type gameFinishedPayload struct {
	GameID      string             `json:"game_id"`
	Winners     []string           `json:"winners"`
	FinalScores map[string]float64 `json:"final_scores"`
	FinishedAt  string             `json:"finished_at"`
	Teams       []Team             `json:"teams"`
}

type presetUpsertPayload struct {
	Name   string         `json:"name"`
	Engine string         `json:"engine"`
	Config map[string]any `json:"config"`
}

type presetDeletePayload struct {
	Name string `json:"name"`
}

type clockSetPayload struct {
	PlayerID    string `json:"player_id"`
	RemainingMS *int64 `json:"remaining_ms"`
	StartedAt   *int64 `json:"started_at"`
	IncrementMS *int64 `json:"increment_ms"`
}

type bracketSetPayload struct {
	Format  string   `json:"format"`
	Players []string `json:"players"`
	Rounds  *int     `json:"rounds"`
}

type bracketResultPayload struct {
	MatchID string `json:"match_id"`
	Winner  string `json:"winner"`
}
