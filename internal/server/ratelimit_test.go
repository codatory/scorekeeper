package server

import (
	"fmt"
	"testing"
	"time"
)

func fixedLimiter(perHour int, now *time.Time) *ipLimiter {
	l := newIPLimiter(perHour)
	l.now = func() time.Time { return *now }
	return l
}

// Keys come from the request, and a bucket that was ever throttled sits below
// burst forever unless that key keeps sending. Evicting on "tokens >= burst"
// therefore leaked every address that was ever rate-limited: one permanent entry
// per spoofed IP.
func TestIPLimiterReclaimsThrottledBuckets(t *testing.T) {
	now := time.Now()
	l := fixedLimiter(10, &now)

	for i := 0; i < bucketCap+50; i++ {
		l.allow(fmt.Sprintf("10.%d.%d.%d", (i/65536)%256, (i/256)%256, i%256))
	}
	if len(l.buckets) < bucketCap/2 {
		t.Fatalf("the flood did not fill the map: %d buckets", len(l.buckets))
	}

	// Nothing is throttled any more -- an hour of silence refilled every bucket --
	// so the whole set is reclaimable even though not one of them was ever seen at
	// the burst level.
	now = now.Add(2 * time.Hour)
	l.allow("198.51.100.1")
	if len(l.buckets) > 8 {
		t.Errorf("%d buckets survived an idle hour, want the throttled ones gone", len(l.buckets))
	}
}

// A flood that keeps every key hot never lets a bucket go idle, so the ceiling has
// to be held on its own or the process grows until it is killed.
func TestIPLimiterBoundsTheBucketMap(t *testing.T) {
	now := time.Now()
	l := fixedLimiter(10, &now)

	for i := 0; i < 5*bucketCap; i++ {
		l.allow(fmt.Sprintf("203.0.113.%d.%d", i/256, i%256))
	}
	if len(l.buckets) > bucketCap {
		t.Errorf("%d buckets for a hot flood, want the %d ceiling held", len(l.buckets), bucketCap)
	}
}

// Sweeping the whole map on every request is what turned a key flood into an O(n)
// scan of an ever-growing map.
func TestIPLimiterSweepsOnAClockNotPerRequest(t *testing.T) {
	now := time.Now()
	l := fixedLimiter(10, &now)

	l.allow("first")
	first := l.lastGC
	for i := 0; i < 100; i++ {
		l.allow(fmt.Sprintf("k%d", i))
	}
	if !l.lastGC.Equal(first) {
		t.Error("the map was swept on every request")
	}

	now = now.Add(2 * time.Minute)
	l.allow("later")
	if l.lastGC.Equal(first) {
		t.Error("the sweep never ran again")
	}
}

// The guard still guards: the per-hour allowance is unchanged by the eviction
// rules above.
func TestIPLimiterStillThrottles(t *testing.T) {
	now := time.Now()
	l := fixedLimiter(3, &now)

	for i := 0; i < 3; i++ {
		if !l.allow("203.0.113.7") {
			t.Fatalf("call %d was denied, want the burst of 3", i+1)
		}
	}
	if l.allow("203.0.113.7") {
		t.Error("the fourth call in a burst of 3 was allowed")
	}
	if !l.allow("198.51.100.4") {
		t.Error("a different address was throttled by someone else's burst")
	}

	now = now.Add(20 * time.Minute)
	if !l.allow("203.0.113.7") {
		t.Error("the bucket never refilled")
	}
}
