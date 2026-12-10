package server

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"sync"
	"time"

	"github.com/codatory/scorekeeper/internal/protocol"
)

// The join gate is the graduated response to guess-shaped join failures: a few
// failures per address pass with the ordinary error, past a threshold a capable
// client must answer a hashcash challenge, and a client that cannot solve (an
// older version) is rate-limited flat instead. A correct code always joins
// without a proof and resets the counter, so a big party behind one NAT never
// sees a puzzle unless someone keeps guessing.
const (
	// joinFailuresBeforeChallenge is how many guess-shaped failures an address
	// may collect before its next join must carry a proof.
	joinFailuresBeforeChallenge = 3
	// joinFailuresBeforeLimit is the flat backstop for clients that do not
	// advertise proof support: they cannot solve, so they get a timeout instead
	// of a puzzle they would fail forever.
	joinFailuresBeforeLimit = 30
	// joinProofDifficulty is the leading-zero-bit count a proof must reach.
	// 16 bits is a fraction of a second for a browser solver and real work
	// for a script without one.
	joinProofDifficulty = 16
	// joinChallengeTTL bounds how long an issued challenge stays answerable.
	joinChallengeTTL = 2 * time.Minute
	// joinChallengesPerIP caps the unanswered-challenge backlog per address; a
	// legitimate client re-asks cheaply, a forger cannot grow the map.
	joinChallengesPerIP = 64
	// joinStatesCap bounds the address table on an internet-exposed instance;
	// beyond it, addresses idle for an hour are dropped.
	joinStatesCap = 4096
	joinStateIdle = time.Hour
)

type gateAction int

const (
	gateNone gateAction = iota
	gateChallenge
	gateLimit
)

type joinGate struct {
	mu     sync.Mutex
	now    func() time.Time
	states map[string]*joinState
}

type joinState struct {
	failures   int
	lastSeen   time.Time
	challenges map[string]time.Time
}

func newJoinGate() *joinGate {
	return &joinGate{now: time.Now, states: map[string]*joinState{}}
}

// failed records a guess-shaped join failure and decides the response: an
// ordinary error below the threshold, a challenge for capable clients past it,
// a flat limit for clients that cannot solve.
func (g *joinGate) failed(ip string, proofsCapable bool) gateAction {
	g.mu.Lock()
	defer g.mu.Unlock()
	st := g.stateLocked(ip)
	st.failures++
	if proofsCapable {
		if st.failures >= joinFailuresBeforeChallenge {
			return gateChallenge
		}
		return gateNone
	}
	if st.failures >= joinFailuresBeforeLimit {
		return gateLimit
	}
	return gateNone
}

// issue mints a single-use challenge for the address. The nonce is random and
// stored per-address, so a proof is only ever valid for the IP it was issued
// to, once, within the TTL.
func (g *joinGate) issue(ip string) protocol.ProofChallenge {
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		// crypto/rand does not fail on a healthy system; the fallback keeps the
		// challenge distinct enough to stay single-use in practice.
		seed := g.now().UnixNano()
		for i := range nonce {
			nonce[i] = byte(seed >> (8 * uint(i%8)))
			seed = seed*6364136223846793005 + int64(i) + 1442695040888963407
		}
	}
	challenge := hex.EncodeToString(nonce)
	g.mu.Lock()
	st := g.stateLocked(ip)
	if len(st.challenges) >= joinChallengesPerIP {
		st.challenges = map[string]time.Time{}
	}
	st.challenges[challenge] = g.now().Add(joinChallengeTTL)
	g.mu.Unlock()
	return protocol.ProofChallenge{Challenge: challenge, Difficulty: joinProofDifficulty}
}

// verify consumes the presented challenge if it belongs to this address and is
// still within its TTL, then checks the hashcash. Single-use either way: an
// answer is never accepted twice.
func (g *joinGate) verify(ip string, proof *protocol.JoinProof) bool {
	if proof == nil || proof.Challenge == "" || proof.Nonce == "" {
		return false
	}
	g.mu.Lock()
	st := g.states[ip]
	var expiry time.Time
	known := false
	if st != nil {
		expiry, known = st.challenges[proof.Challenge]
		delete(st.challenges, proof.Challenge)
	}
	g.mu.Unlock()
	if !known || g.now().After(expiry) {
		return false
	}
	return proofHasDifficulty(proof.Challenge, proof.Nonce)
}

// succeeded clears the address's failure count and outstanding challenges: a
// join that landed is not a guess.
func (g *joinGate) succeeded(ip string) {
	g.mu.Lock()
	delete(g.states, ip)
	g.mu.Unlock()
}

func (g *joinGate) stateLocked(ip string) *joinState {
	now := g.now()
	if len(g.states) >= joinStatesCap {
		for key, st := range g.states {
			if now.Sub(st.lastSeen) > joinStateIdle {
				delete(g.states, key)
			}
		}
	}
	st, ok := g.states[ip]
	if !ok {
		st = &joinState{challenges: map[string]time.Time{}}
		g.states[ip] = st
	}
	st.lastSeen = now
	return st
}

// proofHasDifficulty reports whether sha256(challenge||nonce) starts with at
// least joinProofDifficulty zero bits. The check is constant work whatever the
// difficulty -- the cost sits on the solver, which is the whole point.
func proofHasDifficulty(challenge, nonce string) bool {
	sum := sha256.Sum256([]byte(challenge + nonce))
	target := joinProofDifficulty
	for _, b := range sum {
		for shift := 7; shift >= 0 && target > 0; shift-- {
			if b&(1<<uint(shift)) != 0 {
				return false
			}
			target--
		}
		if target == 0 {
			return true
		}
	}
	return target == 0
}

// firstSolution finds the lowest decimal nonce whose proof reaches the
// difficulty. The search is deterministic, so the Go and TypeScript suites can
// pin the same shared vector (testdata/fixtures/pow_vectors.json) against each
// other -- the cross-language proof that both implementations agree.
func firstSolution(challenge string) (string, bool) {
	for n := uint64(0); n < 1<<24; n++ {
		nonce := strconv.FormatUint(n, 10)
		if proofHasDifficulty(challenge, nonce) {
			return nonce, true
		}
	}
	return "", false
}
