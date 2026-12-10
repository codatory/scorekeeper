package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/codatory/scorekeeper/internal/protocol"
)

// powVector is the shared cross-language test vector: the TypeScript solver
// and the Go verifier are both pinned to it, so a change to either side's
// hashing fails a suite.
type powVector struct {
	Name       string `json:"name"`
	Challenge  string `json:"challenge"`
	Difficulty int    `json:"difficulty"`
	Nonce      string `json:"nonce"`
	DigestHex  string `json:"digest_hex"`
}

func loadPowVector(t *testing.T) powVector {
	t.Helper()
	// Not under testdata/fixtures: that directory is the parity corpus's, and
	// its harness folds every *.json it finds.
	raw, err := os.ReadFile(filepath.Join("..", "..", "testdata", "pow_vectors.json"))
	if err != nil {
		t.Fatal(err)
	}
	var v powVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestPowVectorSharedWithTypeScript(t *testing.T) {
	v := loadPowVector(t)
	if v.Difficulty != joinProofDifficulty {
		t.Fatalf("fixture difficulty %d, verifier constant %d", v.Difficulty, joinProofDifficulty)
	}
	sum := sha256.Sum256([]byte(v.Challenge + v.Nonce))
	if got := hex.EncodeToString(sum[:]); got != v.DigestHex {
		t.Errorf("digest = %s, fixture says %s", got, v.DigestHex)
	}
	if !proofHasDifficulty(v.Challenge, v.Nonce) {
		t.Error("the vector nonce fails the verifier's own difficulty check")
	}
	// The search is deterministic, so both languages pin the same first answer.
	nonce, ok := firstSolution(v.Challenge)
	if !ok || nonce != v.Nonce {
		t.Errorf("firstSolution = %q (%v), fixture says %q", nonce, ok, v.Nonce)
	}
}

func TestProofHasDifficultyRejectsNearMisses(t *testing.T) {
	v := loadPowVector(t)
	// One character off the vector nonce must fail -- deterministically, so a
	// pass here would mean the difficulty is not doing its job.
	if proofHasDifficulty(v.Challenge, v.Nonce+"0") {
		t.Error("a nonce one character off the vector passed")
	}
	if proofHasDifficulty(v.Challenge+"x", v.Nonce) {
		t.Error("a nonce for a different challenge passed")
	}
}

func fixedGate(at time.Time) *joinGate {
	g := newJoinGate()
	g.now = func() time.Time { return at }
	return g
}

func TestJoinGateThresholdsAndReset(t *testing.T) {
	g := fixedGate(time.Now())
	for i := 1; i < joinFailuresBeforeChallenge; i++ {
		if action := g.failed("10.0.0.1", true); action != gateNone {
			t.Fatalf("capable failure %d: action %d, want none", i, action)
		}
	}
	if action := g.failed("10.0.0.1", true); action != gateChallenge {
		t.Errorf("failure at the threshold: action %d, want challenge", action)
	}
	// A join that landed is not a guess: the counter clears.
	g.succeeded("10.0.0.1")
	if action := g.failed("10.0.0.1", true); action != gateNone {
		t.Errorf("after a success the next failure = %d, want none", action)
	}
}

func TestJoinGateLegacyLimit(t *testing.T) {
	g := fixedGate(time.Now())
	for i := 1; i < joinFailuresBeforeLimit; i++ {
		if action := g.failed("10.0.0.2", false); action != gateNone {
			t.Fatalf("incapable failure %d: action %d, want none", i, action)
		}
	}
	if action := g.failed("10.0.0.2", false); action != gateLimit {
		t.Errorf("failure at the legacy limit: action %d, want limit", action)
	}
}

func TestJoinGateChallengeSingleUseAndAddressBound(t *testing.T) {
	g := fixedGate(time.Now())
	ch := g.issue("10.0.0.3")
	nonce, ok := firstSolution(ch.Challenge)
	if !ok {
		t.Fatal("the issued challenge has no solution")
	}
	proof := &protocol.JoinProof{Challenge: ch.Challenge, Nonce: nonce}
	if !g.verify("10.0.0.3", proof) {
		t.Error("the issued challenge's own solution was refused")
	}
	if g.verify("10.0.0.3", proof) {
		t.Error("a consumed proof was accepted twice")
	}
	// Address-bound: a challenge issued to one address is unknown to another.
	g.issue("10.0.0.4")
	if g.verify("10.0.0.4", proof) {
		t.Error("a proof from one address was accepted from another")
	}
}

func TestJoinGateChallengeExpires(t *testing.T) {
	start := time.Now()
	g := fixedGate(start)
	ch := g.issue("10.0.0.5")
	nonce, ok := firstSolution(ch.Challenge)
	if !ok {
		t.Fatal("the issued challenge has no solution")
	}
	proof := &protocol.JoinProof{Challenge: ch.Challenge, Nonce: nonce}
	g.now = func() time.Time { return start.Add(joinChallengeTTL + time.Second) }
	if g.verify("10.0.0.5", proof) {
		t.Error("an expired challenge was accepted")
	}
}
