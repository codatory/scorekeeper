// Package store persists rooms in a single bbolt file: a compacted snapshot, the
// uncompacted tail of events above it, and the room's sequence metadata.
//
// The layout is deliberately boring:
//
//	rooms/<room_code>/meta      -> JSON Meta
//	rooms/<room_code>/snapshot  -> JSON RoomState at Meta.SnapSeq
//	rooms/<room_code>/events/<8-byte BE seq> -> JSON ScoreEvent
//
// Compaction writes the new snapshot, the new meta and the event deletions in
// one transaction, so a crash mid-compaction can never leave a snapshot that is
// ahead of the events it replaced.
package store

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"time"

	bolt "go.etcd.io/bbolt"

	"github.com/codatory/scorekeeper/internal/domain"
)

var (
	ErrRoomNotFound = errors.New("store: room not found")
	ErrRoomExists   = errors.New("store: room already exists")
)

var roomsBucket = []byte("rooms")

var (
	metaKey     = []byte("meta")
	snapshotKey = []byte("snapshot")
	eventsKey   = []byte("events")
	seenKey     = []byte("seen")
)

// Meta is a room's sequence and lifecycle bookkeeping.
type Meta struct {
	RoomCode       string    `json:"room_code"`
	Name           string    `json:"name,omitempty"`
	CreatedAt      time.Time `json:"created_at"`
	LastActivityAt time.Time `json:"last_activity_at"`
	NextSeq        uint64    `json:"next_seq"`
	SnapSeq        uint64    `json:"snap_seq"`
}

// Loaded is everything the server needs to put a room back in RAM.
type Loaded struct {
	Meta   Meta
	State  *domain.RoomState
	Events []domain.ScoreEvent
	// Seen is the replay-suppression ring as of the last compaction.
	Seen []string
}

type Store struct {
	db *bolt.DB
}

// Open opens (or creates) the database file at path.
func Open(path string) (*Store, error) {
	db, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: 5 * time.Second})
	if err != nil {
		return nil, fmt.Errorf("store: open %s: %w", path, err)
	}
	err = db.Update(func(tx *bolt.Tx) error {
		_, err := tx.CreateBucketIfNotExists(roomsBucket)
		return err
	})
	if err != nil {
		db.Close()
		return nil, fmt.Errorf("store: init buckets: %w", err)
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

// DB exposes the raw handle for tests that need to inspect bytes on disk.
func (s *Store) DB() *bolt.DB {
	return s.db
}

func seqKey(seq uint64) []byte {
	buf := make([]byte, 8)
	binary.BigEndian.PutUint64(buf, seq)
	return buf
}

func roomBucket(tx *bolt.Tx, code string) (*bolt.Bucket, error) {
	rooms := tx.Bucket(roomsBucket)
	if rooms == nil {
		return nil, ErrRoomNotFound
	}
	sub := rooms.Bucket([]byte(code))
	if sub == nil {
		return nil, ErrRoomNotFound
	}
	return sub, nil
}

// Create initialises a room. The name is the only place a human-readable room
// name lives: no event carries it.
func (s *Store) Create(meta Meta) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		rooms := tx.Bucket(roomsBucket)
		// Open creates the root bucket, but a database opened another way -- or a
		// bucket dropped underneath -- must not panic inside bolt; every other
		// method already treats a missing bucket as ErrRoomNotFound.
		if rooms == nil {
			return ErrRoomNotFound
		}
		if rooms.Bucket([]byte(meta.RoomCode)) != nil {
			return ErrRoomExists
		}
		sub, err := rooms.CreateBucket([]byte(meta.RoomCode))
		if err != nil {
			return err
		}
		if _, err := sub.CreateBucket(eventsKey); err != nil {
			return err
		}
		raw, err := json.Marshal(meta)
		if err != nil {
			return err
		}
		return sub.Put(metaKey, raw)
	})
}

func (s *Store) Exists(code string) (bool, error) {
	err := s.db.View(func(tx *bolt.Tx) error {
		_, err := roomBucket(tx, code)
		return err
	})
	switch {
	case err == nil:
		return true, nil
	case errors.Is(err, ErrRoomNotFound):
		return false, nil
	default:
		return false, err
	}
}

func (s *Store) Meta(code string) (Meta, error) {
	var meta Meta
	err := s.db.View(func(tx *bolt.Tx) error {
		sub, err := roomBucket(tx, code)
		if err != nil {
			return err
		}
		return decodeMeta(sub, &meta)
	})
	return meta, err
}

func decodeMeta(sub *bolt.Bucket, meta *Meta) error {
	raw := sub.Get(metaKey)
	if raw == nil {
		return ErrRoomNotFound
	}
	return json.Unmarshal(raw, meta)
}

func (s *Store) SaveMeta(code string, meta Meta) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		sub, err := roomBucket(tx, code)
		if err != nil {
			return err
		}
		raw, err := json.Marshal(meta)
		if err != nil {
			return err
		}
		return sub.Put(metaKey, raw)
	})
}

// Append writes one event at the given seq.
func (s *Store) Append(code string, seq uint64, ev domain.ScoreEvent) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		sub, err := roomBucket(tx, code)
		if err != nil {
			return err
		}
		events := sub.Bucket(eventsKey)
		if events == nil {
			return ErrRoomNotFound
		}
		raw, err := json.Marshal(ev)
		if err != nil {
			return err
		}
		return events.Put(seqKey(seq), raw)
	})
}

// AppendMany writes a batch of events and the room's meta in one transaction, so
// a committed batch always has a sequence number that covers it.
func (s *Store) AppendMany(code string, meta Meta, events []domain.ScoreEvent) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		sub, err := roomBucket(tx, code)
		if err != nil {
			return err
		}
		eventsBkt := sub.Bucket(eventsKey)
		if eventsBkt == nil {
			return ErrRoomNotFound
		}
		// Guard the durability path against a replayed batch or a stale meta:
		// overwriting live events, or rolling NextSeq/SnapSeq back, would let seq
		// allocation reuse live numbers while the compact-time sanity checks
		// still pass. Refuse both shapes loudly instead of corrupting silently.
		var stored Meta
		if err := decodeMeta(sub, &stored); err != nil {
			return err
		}
		if meta.NextSeq < stored.NextSeq || meta.SnapSeq < stored.SnapSeq {
			return fmt.Errorf(
				"store: appendmany %s: meta regressed (next_seq %d < stored %d, snap_seq %d < stored %d)",
				code, meta.NextSeq, stored.NextSeq, meta.SnapSeq, stored.SnapSeq,
			)
		}
		for _, ev := range events {
			if existing := eventsBkt.Get(seqKey(ev.Seq)); existing != nil {
				return fmt.Errorf("store: appendmany %s: event seq %d is already stored", code, ev.Seq)
			}
			raw, err := json.Marshal(ev)
			if err != nil {
				return err
			}
			if err := eventsBkt.Put(seqKey(ev.Seq), raw); err != nil {
				return err
			}
		}
		rawMeta, err := json.Marshal(meta)
		if err != nil {
			return err
		}
		return sub.Put(metaKey, rawMeta)
	})
}

// Compact atomically stores the snapshot at meta.SnapSeq, stores meta, records
// the room's replay-suppression ring and drops every event at or below that
// seq. The ring has to survive the compaction: an offline phone that flushes an
// old outbox after a restart must still be told the event already landed, or a
// commutative SCORE_DELTA would be counted twice.
func (s *Store) Compact(code string, meta Meta, snapshot *domain.RoomState, seen []string) error {
	// The deletions below trust meta.SnapSeq completely -- a RoomState carries no
	// seq of its own to check the claim against -- so refuse the inconsistencies
	// that are visible from here instead of deleting events no snapshot covers.
	// shortcut: coverage of the events themselves is the caller's contract;
	// revisit if a RoomState ever carries its own seq.
	if snapshot == nil {
		return fmt.Errorf("store: compact %s: a snapshot is required", code)
	}
	if meta.SnapSeq > meta.NextSeq {
		return fmt.Errorf("store: compact %s: snap_seq %d is ahead of next_seq %d", code, meta.SnapSeq, meta.NextSeq)
	}
	return s.db.Update(func(tx *bolt.Tx) error {
		sub, err := roomBucket(tx, code)
		if err != nil {
			return err
		}
		events := sub.Bucket(eventsKey)
		if events == nil {
			return ErrRoomNotFound
		}
		rawState, err := json.Marshal(snapshot)
		if err != nil {
			return err
		}
		if err := sub.Put(snapshotKey, rawState); err != nil {
			return err
		}
		rawMeta, err := json.Marshal(meta)
		if err != nil {
			return err
		}
		if err := sub.Put(metaKey, rawMeta); err != nil {
			return err
		}
		if seen != nil {
			rawSeen, err := json.Marshal(seen)
			if err != nil {
				return err
			}
			if err := sub.Put(seenKey, rawSeen); err != nil {
				return err
			}
		}
		limit := seqKey(meta.SnapSeq)
		c := events.Cursor()
		var stale [][]byte
		for k, _ := c.First(); k != nil && compareSeq(k, limit) <= 0; k, _ = c.Next() {
			stale = append(stale, append([]byte(nil), k...))
		}
		for _, k := range stale {
			if err := events.Delete(k); err != nil {
				return err
			}
		}
		return nil
	})
}

func compareSeq(a, b []byte) int {
	// The keys are fixed-width big-endian, so the byte order is the seq order.
	// Subtracting the decoded values would overflow and invert the comparison.
	return bytes.Compare(a, b)
}

// EventsAfter returns the uncompacted tail above seq, in order.
func (s *Store) EventsAfter(code string, seq uint64) ([]domain.ScoreEvent, error) {
	if seq == math.MaxUint64 {
		return nil, nil // nothing can sort above the last seq; seq+1 would wrap to 0
	}
	var out []domain.ScoreEvent
	err := s.db.View(func(tx *bolt.Tx) error {
		sub, err := roomBucket(tx, code)
		if err != nil {
			return err
		}
		events := sub.Bucket(eventsKey)
		if events == nil {
			return ErrRoomNotFound
		}
		c := events.Cursor()
		for k, v := c.Seek(seqKey(seq + 1)); k != nil; k, v = c.Next() {
			var ev domain.ScoreEvent
			if err := json.Unmarshal(v, &ev); err != nil {
				return err
			}
			out = append(out, ev)
		}
		return nil
	})
	return out, err
}

// Load reads one room back: its meta, snapshot, replay ring and tail.
func (s *Store) Load(code string) (*Loaded, error) {
	var loaded *Loaded
	err := s.db.View(func(tx *bolt.Tx) error {
		sub, err := roomBucket(tx, code)
		if err != nil {
			return err
		}
		var err2 error
		loaded, err2 = readRoom(sub)
		return err2
	})
	if err != nil {
		return nil, err
	}
	return loaded, nil
}

// readRoom decodes one room bucket back into a Loaded.
func readRoom(sub *bolt.Bucket) (*Loaded, error) {
	var loaded Loaded
	if err := decodeMeta(sub, &loaded.Meta); err != nil {
		return nil, err
	}
	state, err := decodeState(sub)
	if err != nil {
		return nil, err
	}
	loaded.State = state
	if raw := sub.Get(seenKey); raw != nil {
		if err := json.Unmarshal(raw, &loaded.Seen); err != nil {
			return nil, err
		}
	}
	events := sub.Bucket(eventsKey)
	if events != nil {
		c := events.Cursor()
		for k, v := c.First(); k != nil; k, v = c.Next() {
			var ev domain.ScoreEvent
			if err := json.Unmarshal(v, &ev); err != nil {
				return nil, err
			}
			loaded.Events = append(loaded.Events, ev)
		}
	}
	return &loaded, nil
}

func decodeState(sub *bolt.Bucket) (*domain.RoomState, error) {
	raw := sub.Get(snapshotKey)
	if raw == nil {
		// A room that has never been compacted has no snapshot yet.
		return nil, nil
	}
	var state domain.RoomState
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, err
	}
	return domain.Normalize(&state), nil
}

// LoadAll reads every room, so a restart can put the whole table back in RAM.
// One room that will not decode must not take the rest of the table down with
// it, so it is skipped and named in skipped for the caller to report.
func (s *Store) LoadAll() (map[string]*Loaded, []string, error) {
	out := map[string]*Loaded{}
	var skipped []string
	err := s.db.View(func(tx *bolt.Tx) error {
		rooms := tx.Bucket(roomsBucket)
		if rooms == nil {
			return nil
		}
		return rooms.ForEach(func(code, _ []byte) error {
			sub := rooms.Bucket(code)
			if sub == nil {
				return nil // a stray key, not a bucket
			}
			loaded, err := readRoom(sub)
			if err != nil {
				skipped = append(skipped, string(code))
				return nil
			}
			out[string(code)] = loaded
			return nil
		})
	})
	if err != nil {
		return nil, nil, err
	}
	return out, skipped, nil
}

func (s *Store) Delete(code string) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		rooms := tx.Bucket(roomsBucket)
		if rooms == nil {
			return ErrRoomNotFound
		}
		if rooms.Bucket([]byte(code)) == nil {
			return ErrRoomNotFound
		}
		return rooms.DeleteBucket([]byte(code))
	})
}

// DeleteOlderThan drops every room whose last activity predates cutoff and
// reports which codes went. Run at startup and by the TTL sweeper.
func (s *Store) DeleteOlderThan(cutoff time.Time) ([]string, error) {
	var stale []string
	err := s.db.Update(func(tx *bolt.Tx) error {
		rooms := tx.Bucket(roomsBucket)
		if rooms == nil {
			return nil
		}
		var codes [][]byte
		err := rooms.ForEach(func(code, raw []byte) error {
			if raw != nil {
				return nil // a stray key, not a bucket
			}
			var meta Meta
			if err := json.Unmarshal(rooms.Bucket(code).Get(metaKey), &meta); err != nil {
				return nil // unreadable room: leave it, LoadAll will report it
			}
			if meta.LastActivityAt.Before(cutoff) {
				codes = append(codes, append([]byte(nil), code...))
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, code := range codes {
			if err := rooms.DeleteBucket(code); err != nil {
				return err
			}
			stale = append(stale, string(code))
		}
		return nil
	})
	return stale, err
}

// Count reports how many rooms are on disk, which bounds the max-rooms guard.
func (s *Store) Count() (int, error) {
	var n int
	err := s.db.View(func(tx *bolt.Tx) error {
		rooms := tx.Bucket(roomsBucket)
		if rooms == nil {
			return nil
		}
		return rooms.ForEach(func(_, value []byte) error {
			if value == nil {
				n++ // a sub-bucket, not a stray key
			}
			return nil
		})
	})
	return n, err
}
