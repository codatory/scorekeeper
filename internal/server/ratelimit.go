package server

import (
	"container/list"
	"sync"
	"time"
)

// ipLimiter is a per-key token bucket. It exists to keep one browser tab from
// minting thousands of rooms on a $5 VPS; it is a nuisance guard, not an
// authorisation boundary.
type ipLimiter struct {
	mu      sync.Mutex
	rate    float64 // tokens per second
	burst   float64
	buckets map[string]*bucket
	// lru orders the keys by recency of use, front = most recent. Eviction pops
	// the back, so the bucket a request just touched can never be the one its
	// own request evicts.
	lru    *list.List
	now    func() time.Time
	lastGC time.Time
}

type bucket struct {
	tokens  float64
	updated time.Time
	// elem is this key's position in lru, so the idle sweep can remove both
	// without a scan of its own.
	elem *list.Element
}

// newIPLimiter allows perHour requests per key, with a burst equal to perHour.
func newIPLimiter(perHour int) *ipLimiter {
	if perHour < 1 {
		perHour = 1
	}
	return &ipLimiter{
		rate:    float64(perHour) / 3600.0,
		burst:   float64(perHour),
		buckets: map[string]*bucket{},
		lru:     list.New(),
		now:     time.Now,
	}
}

// bucketCap bounds how many keys the limiter holds. Keys come from the request,
// so without a ceiling a flood of spoofed addresses is an unbounded allocation.
const bucketCap = 1024

// gcEvery bounds how often the idle sweep runs. Sweeping per request turns a key
// flood into an O(n) scan on every request, which amplifies the attack.
const gcEvery = time.Minute

func (l *ipLimiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	defer l.gcLocked(now)

	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{tokens: l.burst, updated: now}
		b.elem = l.lru.PushFront(key)
		l.buckets[key] = b
	} else {
		l.lru.MoveToFront(b.elem)
	}

	// The ceiling is held here, in O(1), instead of by a scan at the ceiling:
	// the old map-order loop deleted ~cap/2 buckets on every request once the
	// map was full, which serialized a key flood on one mutex -- and could
	// delete the caller's own bucket, handing a flood of spoofed keys a free
	// reset of the attacker's allowance. The least recently used key goes
	// first; the bucket this request just touched sits at the front.
	for l.lru.Len() > bucketCap {
		oldest := l.lru.Back()
		if oldest == nil {
			break
		}
		if stale, ok := oldest.Value.(string); ok {
			l.lru.Remove(oldest)
			delete(l.buckets, stale)
		}
	}

	// A backwards clock step (NTP correction, VM suspend/resume) must not drain
	// the bucket, and must not move `updated` backwards either: the original
	// timestamp still anchors the next forward refill, so a regression neither
	// locks a key out for hours nor grants an unearned burst when time recovers.
	if delta := now.Sub(b.updated).Seconds(); delta > 0 {
		b.tokens += delta * l.rate
		if b.tokens > l.burst {
			b.tokens = l.burst
		}
		b.updated = now
	}

	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// gcLocked sweeps buckets that have been quiet long enough to have refilled, at
// most once a minute, so a key flood does not turn every request into an O(n)
// scan of the map. Idle time is the test, not the token count: a bucket that was
// ever throttled sits below burst forever unless traffic refills it, so evicting
// on `tokens >= burst` leaks every key that was ever rate-limited, and keys here
// are client-controlled. The memory ceiling itself is held in allow(), by the
// LRU -- not here, per request.
func (l *ipLimiter) gcLocked(now time.Time) {
	if now.Sub(l.lastGC) < gcEvery {
		return
	}
	l.lastGC = now
	refill := time.Duration(l.burst/l.rate) * time.Second
	for key, b := range l.buckets {
		if now.Sub(b.updated) >= refill {
			l.lru.Remove(b.elem)
			delete(l.buckets, key)
		}
	}
}
