package server

import (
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
	now     func() time.Time
	lastGC  time.Time
}

type bucket struct {
	tokens  float64
	updated time.Time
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
		now:     time.Now,
	}
}

// bucketCap bounds how many keys the limiter holds. Keys come from the request,
// so without a ceiling a flood of spoofed addresses is an unbounded allocation.
const bucketCap = 1024

// gcEvery bounds how often the map is swept. Sweeping per request turns a key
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
		l.buckets[key] = b
	}
	b.tokens += now.Sub(b.updated).Seconds() * l.rate
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.updated = now

	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// gcLocked has two jobs. Idle buckets -- ones that have been quiet long enough to
// have refilled -- are swept at most once a minute, so a key flood does not turn
// every request into an O(n) scan of the map. Idle time is the test, not the
// token count: a bucket that was ever throttled sits below burst forever unless
// traffic refills it, so evicting on `tokens >= burst` leaks every key that was
// ever rate-limited, and keys here are client-controlled. The ceiling is held on
// every call, because a flood can reach it inside one sweep interval.
func (l *ipLimiter) gcLocked(now time.Time) {
	if len(l.buckets) < bucketCap {
		if now.Sub(l.lastGC) < gcEvery {
			return
		}
		l.lastGC = now
		refill := time.Duration(l.burst/l.rate) * time.Second
		for key, b := range l.buckets {
			if now.Sub(b.updated) >= refill {
				delete(l.buckets, key)
			}
		}
		return
	}
	// Every key is hot. Evict arbitrarily to hold the line: a bounded
	// over-allowance beats an out-of-memory process.
	// shortcut: eviction is map order, not LRU; upgrade to a list if a flood is
	// ever shown to be picking on real addresses.
	for key := range l.buckets {
		if len(l.buckets) <= bucketCap/2 {
			break
		}
		delete(l.buckets, key)
	}
}
