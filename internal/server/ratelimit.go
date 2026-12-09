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

func (l *ipLimiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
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
		l.gcLocked(now)
		return false
	}
	b.tokens--
	l.gcLocked(now)
	return true
}

// gcLocked drops buckets that have refilled to the top, so a long-lived process
// does not accumulate one entry per visitor.
func (l *ipLimiter) gcLocked(now time.Time) {
	if len(l.buckets) < 1024 {
		return
	}
	for key, b := range l.buckets {
		if b.tokens >= l.burst {
			delete(l.buckets, key)
		}
	}
}
