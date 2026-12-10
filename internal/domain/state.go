// Package domain holds the canonical RoomState, the append-only ScoreEvent log
// contract and the reducer that folds events into state.
//
// The reducer is deliberately restricted to raw state updates (numeric sums,
// field assignments, roster updates, archiving finished games). Every
// game-specific formula -- running totals, Oh Hell round points, Hook
// validation, leader computation -- is derived in TypeScript only, so no
// scoring rule is ever duplicated across the two languages.
//
// web/src/domain is the mirror implementation. Both must fold the same event
// list to byte-equivalent canonical JSON; testdata/fixtures is the shared
// fixture corpus that proves it.
package domain

import (
	"crypto/rand"
	"encoding/json"
	"math"
	"reflect"
)

// Crockford alphabet: excludes I, L, O and U so codes survive being read aloud
// or copied off a TV across a noisy room.
const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// Scoring engine identifiers carried on ActiveGame.Engine. The reducer only
// consults this to decide where numeric writes land; it never interprets rules.
const (
	EngineRoundLedger   = "round_ledger"
	EngineBidAndTrick   = "bid_and_trick"
	EngineLiveCounter   = "live_counter"
	EngineCategoryTally = "category_tally"
	EngineFreeform      = "freeform"
)

const (
	PhaseBidding = "bidding"
	PhaseScoring = "scoring"
)

// Player is a seat in the evening roster. Players survive game switches, so the
// evening ledger outlives any single match.
type Player struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Color  string `json:"color"`
	Active bool   `json:"active"`
}

// EveningStats is one row of the evening Win/Loss ledger.
type EveningStats struct {
	Wins        int `json:"wins"`
	Losses      int `json:"losses"`
	Draws       int `json:"draws"`
	GamesPlayed int `json:"games_played"`
}

// CompletedGame is the compact archival record written by GAME_FINISHED.
type CompletedGame struct {
	GameID      string             `json:"game_id"`
	TemplateID  string             `json:"template_id"`
	Title       string             `json:"title"`
	Winners     []string           `json:"winners"`
	FinalScores map[string]float64 `json:"final_scores"`
	FinishedAt  string             `json:"finished_at"`
}

// RoundData is the raw per-round entry. Absent map keys mean "not entered yet",
// which is why bids and tricks are plain maps rather than nullable cells.
type RoundData struct {
	Round  int                `json:"round"`
	Cards  *int               `json:"cards"`
	Scores map[string]float64 `json:"scores"`
	Bids   map[string]int     `json:"bids"`
	Tricks map[string]int     `json:"tricks"`
	Notes  map[string]string  `json:"notes"`
}

func newRoundData(round int) *RoundData {
	return &RoundData{
		Round:  round,
		Scores: map[string]float64{},
		Bids:   map[string]int{},
		Tricks: map[string]int{},
		Notes:  map[string]string{},
	}
}

// ActiveGame is the match currently on the table.
type ActiveGame struct {
	GameID       string                        `json:"game_id"`
	TemplateID   string                        `json:"template_id"`
	Engine       string                        `json:"engine"`
	Title        string                        `json:"title"`
	Config       map[string]any                `json:"config"`
	Participants []string                      `json:"participants"`
	DealerIndex  int                           `json:"dealer_index"`
	CurrentRound int                           `json:"current_round"`
	RoundPhase   string                        `json:"round_phase"`
	Rounds       []*RoundData                  `json:"rounds"`
	Counters     map[string]map[string]float64 `json:"counters"`
	Categories   map[string]map[string]float64 `json:"categories"`
	StartedAt    string                        `json:"started_at"`
}

// RoomState is the canonical state both reducers produce. Every map and slice is
// always non-nil so the serialised form never drifts between {} and null.
type RoomState struct {
	RoomCode       string                   `json:"room_code"`
	Name           string                   `json:"name"`
	Roster         map[string]*Player       `json:"roster"`
	PlayerOrder    []string                 `json:"player_order"`
	EveningLedger  map[string]*EveningStats `json:"evening_ledger"`
	CompletedGames []*CompletedGame         `json:"completed_games"`
	ActiveGame     *ActiveGame              `json:"active_game"`
	LWW            map[string]string        `json:"lww"`
}

// NewRoomState returns the empty state a room starts from.
func NewRoomState(roomCode string) *RoomState {
	return &RoomState{
		RoomCode:       roomCode,
		Name:           "",
		Roster:         map[string]*Player{},
		PlayerOrder:    []string{},
		EveningLedger:  map[string]*EveningStats{},
		CompletedGames: []*CompletedGame{},
		ActiveGame:     nil,
		LWW:            map[string]string{},
	}
}

// Normalize fills in maps and slices that an older or hand-authored snapshot may
// leave null, so the reducer never writes into a nil map and the serialised form
// stays free of nulls. It repairs nulls at every depth the reducer dereferences:
// a snapshot decoded from bbolt is arbitrary JSON, and a nil it walks past is a
// panic in room load or in the middle of a fold.
func Normalize(s *RoomState) *RoomState {
	if s.Roster == nil {
		s.Roster = map[string]*Player{}
	}
	if s.PlayerOrder == nil {
		s.PlayerOrder = []string{}
	}
	if s.EveningLedger == nil {
		s.EveningLedger = map[string]*EveningStats{}
	}
	if s.CompletedGames == nil {
		s.CompletedGames = []*CompletedGame{}
	}
	if s.LWW == nil {
		s.LWW = map[string]string{}
	}
	for id, pl := range s.Roster {
		if pl == nil {
			// applyPlayerUpsert reads fields straight off the map value.
			s.Roster[id] = &Player{ID: id}
		}
	}
	for id, stats := range s.EveningLedger {
		if stats == nil {
			s.EveningLedger[id] = &EveningStats{}
		}
	}
	for i, cg := range s.CompletedGames {
		if cg == nil {
			cg = &CompletedGame{}
			s.CompletedGames[i] = cg
		}
		if cg.Winners == nil {
			cg.Winners = []string{}
		}
		if cg.FinalScores == nil {
			cg.FinalScores = map[string]float64{}
		}
	}
	if g := s.ActiveGame; g != nil {
		if g.Config == nil {
			g.Config = map[string]any{}
		}
		if g.Participants == nil {
			g.Participants = []string{}
		}
		if g.Rounds == nil {
			g.Rounds = []*RoundData{}
		}
		if g.Counters == nil {
			g.Counters = map[string]map[string]float64{}
		}
		if g.Categories == nil {
			g.Categories = map[string]map[string]float64{}
		}
		for player, tracks := range g.Counters {
			if tracks == nil {
				g.Counters[player] = map[string]float64{}
			}
		}
		for player, cats := range g.Categories {
			if cats == nil {
				g.Categories[player] = map[string]float64{}
			}
		}
		for i, rd := range g.Rounds {
			if rd == nil {
				// ensureRound compares rd.Round on every element, so a null in
				// this slice panics the first fold that touches the game.
				rd = newRoundData(i + 1)
				g.Rounds[i] = rd
			}
			normalizeRound(rd)
		}
	}
	return s
}

// Clone round-trips through JSON. Snapshots and the compaction path need a copy
// that can be mutated without disturbing what is already on disk.
func (s *RoomState) Clone() *RoomState {
	raw, err := json.Marshal(s)
	if err != nil {
		// encoding/json refuses NaN and ±Inf, and accumulated deltas can overflow
		// to one (1e308 twice is +Inf). Zeroing the unusable values is cheaper
		// than panicking every read and compaction of the room; the second
		// failure is the only thing left that is genuinely unreachable.
		zeroNonFinite(reflect.ValueOf(s))
		raw, err = json.Marshal(s)
		if err != nil {
			panic("domain: unreachable marshal error: " + err.Error())
		}
	}
	var out RoomState
	if err := json.Unmarshal(raw, &out); err != nil {
		panic("domain: unreachable unmarshal error: " + err.Error())
	}
	return &out
}

// zeroNonFinite walks a state and replaces the non-finite floats that make
// encoding/json fail. It mutates in place: the values it touches are already
// meaningless, and a repair is the only way to keep the room usable.
func zeroNonFinite(v reflect.Value) {
	switch v.Kind() {
	case reflect.Pointer, reflect.Interface:
		if !v.IsNil() {
			zeroNonFinite(v.Elem())
		}
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			zeroNonFinite(v.Field(i))
		}
	case reflect.Slice, reflect.Array:
		for i := 0; i < v.Len(); i++ {
			zeroNonFinite(v.Index(i))
		}
	case reflect.Map:
		for _, k := range v.MapKeys() {
			val := v.MapIndex(k)
			if !val.CanInterface() {
				continue
			}
			if f, ok := val.Interface().(float64); ok {
				if math.IsNaN(f) || math.IsInf(f, 0) {
					v.SetMapIndex(k, reflect.ValueOf(float64(0)))
				}
				continue
			}
			switch val.Kind() {
			case reflect.Interface, reflect.Pointer, reflect.Map, reflect.Slice:
				if !val.IsNil() {
					zeroNonFinite(val)
				}
			}
		}
	case reflect.Float32, reflect.Float64:
		if f := v.Float(); (math.IsNaN(f) || math.IsInf(f, 0)) && v.CanSet() {
			v.SetFloat(0)
		}
	}
}

// GenerateRoomCode returns a 4-character Crockford Base32 room code.
func GenerateRoomCode() (string, error) {
	buf := make([]byte, 4)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	out := make([]byte, 4)
	for i, b := range buf {
		out[i] = crockford[int(b)%len(crockford)]
	}
	return string(out), nil
}

// ValidRoomCode reports whether code is a well-formed room code.
func ValidRoomCode(code string) bool {
	if len(code) != 4 {
		return false
	}
	for i := 0; i < len(code); i++ {
		if !isCrockford(code[i]) {
			return false
		}
	}
	return true
}

func isCrockford(c byte) bool {
	for i := 0; i < len(crockford); i++ {
		if crockford[i] == c {
			return true
		}
	}
	return false
}
