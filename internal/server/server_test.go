package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"

	"github.com/codatory/scorekeeper/internal/build"
	"github.com/codatory/scorekeeper/internal/domain"
	"github.com/codatory/scorekeeper/internal/protocol"
	"github.com/codatory/scorekeeper/internal/room"
	"github.com/codatory/scorekeeper/internal/store"
)

// --- harness --------------------------------------------------------------

type testEnv struct {
	srv *httptest.Server
	mgr *room.Manager
	// app is the Server under test, for the tests that drive its lifecycle.
	app *Server
}

func (e *testEnv) wsURL(code string) string {
	return "ws" + strings.TrimPrefix(e.srv.URL, "http") + "/ws?room=" + code
}

func (e *testEnv) url(path string) string {
	return e.srv.URL + path
}

func (e *testEnv) close() {
	e.srv.Close()
	if err := e.mgr.Close(); err != nil {
		panic(err)
	}
}

// quiet keeps the server's INFO chatter out of `go test` output.
var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

func newEnv(t *testing.T, static fs.FS, roomsPerHour int) *testEnv {
	return newEnvWithPeers(t, static, roomsPerHour, 0)
}

func newEnvWithPeers(t *testing.T, static fs.FS, roomsPerHour, maxPeers int) *testEnv {
	return newEnvWithLogger(t, static, roomsPerHour, maxPeers, quiet)
}

func newEnvWithLogger(t *testing.T, static fs.FS, roomsPerHour, maxPeers int, log *slog.Logger) *testEnv {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "scorekeeper.db"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := room.DefaultConfig()
	cfg.IdleCompaction = 0
	if maxPeers > 0 {
		cfg.MaxPeers = maxPeers
	}
	mgr, err := room.NewManager(st, cfg, log)
	if err != nil {
		t.Fatal(err)
	}
	srv := New(mgr, Options{Logger: log, Static: static, RoomsPerHourPerIP: roomsPerHour})
	hs := httptest.NewServer(srv.Handler())
	t.Cleanup(func() {
		hs.Close()
		mgr.Close()
	})
	return &testEnv{srv: hs, mgr: mgr, app: srv}
}

func ev(id, typ string, payload any) domain.ScoreEvent {
	raw, err := json.Marshal(payload)
	if err != nil {
		panic(err)
	}
	return domain.ScoreEvent{
		EventID: id,
		Type:    typ,
		ActorID: "cli_test",
		Payload: raw,
	}
}

func playerEv(id, pid, name string) domain.ScoreEvent {
	return ev(id, domain.EvtPlayerUpsert, map[string]any{"player": map[string]any{"id": pid, "name": name}})
}

func startEv(id, gameID string) domain.ScoreEvent {
	return ev(id, domain.EvtGameStarted, map[string]any{
		"game_id":      gameID,
		"template_id":  "oh_hell",
		"engine":       "round_ledger",
		"title":        "Oh Hell",
		"participants": []string{"p_ana", "p_bram"},
	})
}

func deltaEv(id, pid string, delta float64) domain.ScoreEvent {
	return ev(id, domain.EvtScoreDelta, map[string]any{"player_id": pid, "delta": delta})
}

// --- websocket helpers ----------------------------------------------------

func dial(t *testing.T, url string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatalf("dial %s: %v", url, err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	return conn
}

func hello(t *testing.T, conn *websocket.Conn, code, clientID, mode string, lastSeq uint64) {
	t.Helper()
	send(t, conn, protocol.ClientFrame{
		Op:       protocol.OpHello,
		RoomCode: code,
		ClientID: clientID,
		Mode:     mode,
		LastSeq:  lastSeq,
	})
}

func send(t *testing.T, conn *websocket.Conn, frame protocol.ClientFrame) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	raw, err := json.Marshal(frame)
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatalf("write: %v", err)
	}
}

func trySend(conn *websocket.Conn, frame protocol.ClientFrame) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	raw, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, raw)
}

// recv reads the next frame, failing the test on any transport error.
func recv(t *testing.T, conn *websocket.Conn) protocol.ServerFrame {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var frame protocol.ServerFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("decode %q: %v", data, err)
	}
	return frame
}

// expectOp asserts the next frame carries the given op and returns it.
func expectOp(t *testing.T, conn *websocket.Conn, op string) protocol.ServerFrame {
	t.Helper()
	frame := recv(t, conn)
	if frame.Op != op {
		t.Fatalf("expected %s, got %+v", op, frame)
	}
	return frame
}

// expectSilence asserts nothing arrives for a moment: the catch-up contract is
// as much about what a server must not resend as what it must.
func expectSilence(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if _, data, err := conn.Read(ctx); err == nil {
		t.Fatalf("expected no frame, got %s", data)
	}
}

// join performs the HELLO handshake and returns the connection plus its WELCOME.
func join(t *testing.T, env *testEnv, code, clientID, mode string, lastSeq uint64) (*websocket.Conn, protocol.ServerFrame) {
	t.Helper()
	conn := dial(t, env.wsURL(code))
	hello(t, conn, code, clientID, mode, lastSeq)
	return conn, expectOp(t, conn, protocol.OpWelcome)
}

// --- HTTP surface ---------------------------------------------------------

func TestHealthEndpoint(t *testing.T) {
	env := newEnv(t, nil, 10)
	resp, err := http.Get(env.url("/api/health"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["status"] != "ok" {
		t.Errorf("body = %v", body)
	}
}

func TestCreateRoom(t *testing.T) {
	env := newEnv(t, nil, 10)
	resp, err := http.Post(env.url("/api/rooms"), "application/json", strings.NewReader(`{"name":"Cabin"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status = %d, want 201", resp.StatusCode)
	}
	var body struct {
		RoomCode string `json:"room_code"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if !domain.ValidRoomCode(body.RoomCode) {
		t.Errorf("room_code %q is not a 4-character Crockford code", body.RoomCode)
	}
	if _, ok := env.mgr.Get(body.RoomCode); !ok {
		t.Errorf("room %s was not registered with the manager", body.RoomCode)
	}
}

func TestCreateRoomRejectsBadJSON(t *testing.T) {
	env := newEnv(t, nil, 10)
	resp, err := http.Post(env.url("/api/rooms"), "application/json", strings.NewReader(`[1,2]`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", resp.StatusCode)
	}
}

func TestCreateRoomRateLimitIsPerIP(t *testing.T) {
	env := newEnv(t, nil, 2)
	post := func(ip string) int {
		req, err := http.NewRequest(http.MethodPost, env.url("/api/rooms"), strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Forwarded-For", ip)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		return resp.StatusCode
	}

	for i := 0; i < 2; i++ {
		if got := post("203.0.113.7"); got != http.StatusCreated {
			t.Fatalf("call %d = %d, want 201", i+1, got)
		}
	}
	if got := post("203.0.113.7"); got != http.StatusTooManyRequests {
		t.Errorf("third call = %d, want 429", got)
	}
	if got := post("198.51.100.4"); got != http.StatusCreated {
		t.Errorf("a different IP got %d, want 201 (the limit is per address)", got)
	}
}

func TestStaticServesSPAWithFallback(t *testing.T) {
	static := fstest.MapFS{
		"index.html":         &fstest.MapFile{Data: []byte("<!doctype html>app")},
		"assets/app-abc1.js": &fstest.MapFile{Data: []byte("console.log(1)")},
		"manifest.webmanifest": &fstest.MapFile{
			Data: []byte(`{"name":"Scorekeeper","start_url":"/"}`),
		},
	}
	env := newEnv(t, static, 10)

	body, resp := get(t, env.url("/"))
	if !strings.Contains(body, "app") {
		t.Errorf("root did not serve index.html: %q", body)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-cache" {
		t.Errorf("index Cache-Control = %q", got)
	}

	// A client-side route must fall back to the shell, not 404 on refresh.
	body, _ = get(t, env.url("/tv/K7M9"))
	if !strings.Contains(body, "app") {
		t.Errorf("SPA fallback failed for /tv/K7M9: %q", body)
	}

	_, resp = get(t, env.url("/assets/app-abc1.js"))
	if got := resp.Header.Get("Cache-Control"); !strings.Contains(got, "immutable") {
		t.Errorf("hashed asset Cache-Control = %q, want immutable", got)
	}

	// A manifest served as text/plain is refused by the browser, which silently
	// costs the install prompt and every offline path behind the service worker.
	_, resp = get(t, env.url("/manifest.webmanifest"))
	if got := resp.Header.Get("Content-Type"); !strings.Contains(got, "application/manifest+json") {
		t.Errorf("manifest Content-Type = %q, want application/manifest+json", got)
	}

	resp, err := http.Get(env.url("/assets/missing.js"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("missing asset = %d, want 404 (a hashed file must not fall back)", resp.StatusCode)
	}
}

func TestStaticReportsNotBuilt(t *testing.T) {
	// Both shapes of "the frontend was never built": no embed at all, and an
	// embed that only carries the .gitkeep seed.
	for name, static := range map[string]fs.FS{"nil": nil, "empty": fstest.MapFS{}} {
		t.Run(name, func(t *testing.T) {
			env := newEnv(t, static, 10)
			for _, path := range []string{"/", "/tv/K7M9"} {
				body, resp := get(t, env.url(path))
				if resp.StatusCode != http.StatusServiceUnavailable {
					t.Errorf("%s = %d, want 503", path, resp.StatusCode)
				}
				if !strings.Contains(body, "no frontend has been built") {
					t.Errorf("%s body = %q", path, body)
				}
			}
			// The API stays usable without a frontend.
			body, resp := get(t, env.url("/api/health"))
			if resp.StatusCode != http.StatusOK {
				t.Errorf("health = %d, want 200: %s", resp.StatusCode, body)
			}
		})
	}
}

func get(t *testing.T, url string) (string, *http.Response) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw), resp
}

// --- websocket handshake and catch-up -------------------------------------

func TestWSFastJoinSendsSnapshotThenTail(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	// An existing player starts a match and taps twice. The lifecycle boundary
	// compacts GAME_STARTED, so a new joiner must get a snapshot plus a tail.
	author, _ := join(t, env, code, "cli_author", protocol.ModePlayer, 0)
	expectOp(t, author, protocol.OpSnapshot)

	send(t, author, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		startEv("01JAAAAAAAAAAAAAAAAAAAAAAA", "g_1"),
	}})
	expectOp(t, author, protocol.OpEvents)
	send(t, author, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		deltaEv("01JAAAAAAAAAAAAAAAAAAAB1", "p_ana", 5),
		deltaEv("01JAAAAAAAAAAAAAAAAAAAB2", "p_bram", 3),
	}})
	expectOp(t, author, protocol.OpEvents)

	// A phone that has never seen this room: WELCOME, SNAPSHOT, then the tail.
	fresh, welcome := join(t, env, code, "cli_fresh", protocol.ModePlayer, 0)
	if welcome.CurrentSeq != 3 {
		t.Errorf("WELCOME current_seq = %d, want 3", welcome.CurrentSeq)
	}
	snap := expectOp(t, fresh, protocol.OpSnapshot)
	if snap.SnapSeq != 1 {
		t.Errorf("SNAPSHOT snap_seq = %d, want 1", snap.SnapSeq)
	}
	if snap.State == nil || snap.State.ActiveGame == nil || snap.State.ActiveGame.GameID != "g_1" {
		t.Errorf("SNAPSHOT state is missing the active game: %+v", snap.State)
	}
	// The snapshot stops at snap_seq; the two taps travel in the tail after it,
	// so a joining phone folds each event exactly once.
	if snap.State != nil && snap.State.ActiveGame != nil && len(snap.State.ActiveGame.Rounds) != 0 {
		t.Errorf("SNAPSHOT already contains the tail events: %+v", snap.State.ActiveGame.Rounds)
	}
	tail := expectOp(t, fresh, protocol.OpEvents)
	if len(tail.Events) != 2 || tail.Events[0].Seq != 2 || tail.Events[1].Seq != 3 {
		t.Errorf("tail after snapshot = %+v, want seqs 2 and 3", tail.Events)
	}
	expectSilence(t, fresh)

	// A device still inside the tail gets only what it missed, no snapshot.
	behind, _ := join(t, env, code, "cli_behind", protocol.ModePlayer, 1)
	got := expectOp(t, behind, protocol.OpEvents)
	if len(got.Events) != 2 {
		t.Errorf("catch-up from last_seq 1 = %+v, want 2 events", got.Events)
	}
	expectSilence(t, behind)

	// A device that is already current gets nothing but the WELCOME.
	current, welcome := join(t, env, code, "cli_current", protocol.ModePlayer, 3)
	if welcome.CurrentSeq != 3 {
		t.Errorf("WELCOME current_seq = %d, want 3", welcome.CurrentSeq)
	}
	expectSilence(t, current)
}

func TestWSLiveUpdatesReachEveryPeer(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)
	b, _ := join(t, env, code, "cli_b", protocol.ModePlayer, 0)
	expectOp(t, b, protocol.OpSnapshot)

	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		startEv("01JBBBBBBBBBBBBBBBBBBBBBBB", "g_1"),
		deltaEv("01JBBBBBBBBBBBBBBBBBBBBBBC", "p_ana", 7),
	}})

	for _, conn := range []*websocket.Conn{a, b} {
		frame := expectOp(t, conn, protocol.OpEvents)
		if len(frame.Events) != 2 {
			t.Fatalf("peer received %+v, want 2 events", frame.Events)
		}
		if frame.Events[0].Seq != 1 || frame.Events[1].Seq != 2 {
			t.Errorf("broadcast events carry no canonical seq: %+v", frame.Events)
		}
	}

	// The sender's own echo is how it clears its outbox, so the state must show
	// the tap exactly once even though two peers each saw it.
	state := rm.State()
	if state.ActiveGame == nil || len(state.ActiveGame.Rounds) == 0 {
		t.Fatal("the game did not reach the room state")
	}
	if got := state.ActiveGame.Rounds[0].Scores["p_ana"]; got != 7 {
		t.Errorf("p_ana = %v, want 7", got)
	}
}

func TestWSResendAfterLostAckIsNotDoubleCounted(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)
	batch := []domain.ScoreEvent{
		startEv("01JCCCCCCCCCCCCCCCCCCCCCCC", "g_1"),
		deltaEv("01JCCCCCCCCCCCCCCCCCCCCCCD", "p_ana", 4),
	}
	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: batch})
	expectOp(t, a, protocol.OpEvents)

	// The ACK never made it back, so the client flushes the same outbox again.
	// The server already had both events: no second echo -- but an ACK naming
	// them, because without it the sender's outbox could never retire them and
	// its pending indicator would stick forever.
	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: batch})
	ack := expectOp(t, a, protocol.OpAck)
	if len(ack.Acknowledged) != 2 ||
		ack.Acknowledged[0] != "01JCCCCCCCCCCCCCCCCCCCCCCC" ||
		ack.Acknowledged[1] != "01JCCCCCCCCCCCCCCCCCCCCCCD" {
		t.Errorf("ack = %+v, want both resent event_ids in frame order", ack.Acknowledged)
	}
	expectSilence(t, a)

	state := rm.State()
	if got := state.ActiveGame.Rounds[0].Scores["p_ana"]; got != 4 {
		t.Errorf("p_ana = %v after a resend, want 4", got)
	}
}

// Two tabs of one browser share an outbox: tab B resends what tab A already
// sent. Tab B earns no echo either, so its ACK is the only thing that can
// clear tab B's pending indicator.
func TestWSAckRetiresAnotherClientsResend(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)
	b, _ := join(t, env, code, "cli_b", protocol.ModePlayer, 0)
	expectOp(t, b, protocol.OpSnapshot)

	batch := []domain.ScoreEvent{startEv("01JDDDDDDDDDDDDDDDDDDDDDDD", "g_1")}
	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: batch})
	expectOp(t, a, protocol.OpEvents) // a's echo
	expectOp(t, b, protocol.OpEvents) // and b's broadcast

	// Tab B flushes the same event from the shared outbox.
	send(t, b, protocol.ClientFrame{Op: protocol.OpEvents, Events: batch})
	ack := expectOp(t, b, protocol.OpAck)
	if len(ack.Acknowledged) != 1 || ack.Acknowledged[0] != "01JDDDDDDDDDDDDDDDDDDDDDDD" {
		t.Errorf("ack = %+v, want the resent event_id", ack.Acknowledged)
	}
}

// A routing miss is not a malformed request: monitors and clients keying off
// the code must be able to tell the two apart.
func TestAPIUnknownPathCarriesNotFoundCode(t *testing.T) {
	env := newEnv(t, nil, 10)

	resp, err := http.Get(env.url("/api/nope"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("status = %d, want 404", resp.StatusCode)
	}
	var frame protocol.ServerFrame
	if err := json.NewDecoder(resp.Body).Decode(&frame); err != nil {
		t.Fatal(err)
	}
	if frame.Code != protocol.ErrNotFound {
		t.Errorf("code = %q, want %q", frame.Code, protocol.ErrNotFound)
	}
}

// The retention copy in the UI quotes the server's actual window instead of
// mirroring the constant.
func TestHealthReportsRetentionHours(t *testing.T) {
	env := newEnv(t, nil, 10)

	resp, err := http.Get(env.url("/api/health"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body struct {
		Status         string  `json:"status"`
		RetentionHours float64 `json:"room_retention_hours"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.Status != "ok" || body.RetentionHours != 18 {
		t.Errorf("health = %+v, want ok with an 18h retention window", body)
	}
}

// The app footer shows the stamp the binary was linked with, so the health
// endpoint has to carry it -- and a build nobody stamped reports dev rather
// than an empty string the footer would render as nothing.
func TestHealthReportsBuildVersion(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "scorekeeper.db"))
	if err != nil {
		t.Fatal(err)
	}
	mgr, err := room.NewManager(st, room.DefaultConfig(), quiet)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { mgr.Close() })

	version := func(version string) string {
		t.Helper()
		hs := httptest.NewServer(New(mgr, Options{Logger: quiet, Version: version}).Handler())
		defer hs.Close()
		resp, err := http.Get(hs.URL + "/api/health")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var body struct {
			Version string `json:"version"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		return body.Version
	}

	if got := version("v9.9.9-dirty"); got != "v9.9.9-dirty" {
		t.Errorf("version = %q, want the stamp the caller passed", got)
	}
	if got := version(""); got != build.Version {
		t.Errorf("version = %q, want the linker default %q", got, build.Version)
	}
}

// A peer that keeps producing frames the server refuses must not hold its slot
// forever: the cap tears the connection down instead of burning CPU on folds
// nobody will ever acknowledge.
func TestWSDisconnectsAfterRepeatedFrameFailures(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}

	conn, _ := join(t, env, rm.Code(), "cli_a", protocol.ModePlayer, 0)
	expectOp(t, conn, protocol.OpSnapshot)

	ctx := context.Background()
	for i := 0; i < maxFrameFailures; i++ {
		if err := conn.Write(ctx, websocket.MessageText, []byte("not json")); err != nil {
			break
		}
	}

	// Every refused frame answers with an ERROR; the socket must still close
	// once the cap is crossed rather than staying open for more garbage.
	readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for {
		if _, _, err := conn.Read(readCtx); err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				t.Error("the socket survived every refused frame")
			}
			return
		}
	}
}

// helloProofs sends a HELLO advertising proof capability.
func helloProofs(t *testing.T, conn *websocket.Conn, code, clientID string) {
	t.Helper()
	send(t, conn, protocol.ClientFrame{
		Op:       protocol.OpHello,
		RoomCode: code,
		ClientID: clientID,
		Mode:     protocol.ModePlayer,
		Proofs:   true,
	})
}

// A capable client that keeps guessing draws a challenge instead of an answer;
// a correct code always joins without one and resets the gate, so a big party
// behind one NAT never pays for whoever keeps guessing.
func TestWSJoinGateChallengesGuesses(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}

	// The first failures get the plain error...
	for i := 0; i < joinFailuresBeforeChallenge-1; i++ {
		conn := dial(t, env.wsURL("ZZZZ"))
		helloProofs(t, conn, "ZZZZ", fmt.Sprintf("cli_guess_%d", i))
		frame := expectOp(t, conn, protocol.OpError)
		if frame.Code != protocol.ErrRoomNotFound {
			t.Fatalf("guess %d: code = %q, want ROOM_NOT_FOUND", i+1, frame.Code)
		}
		conn.Close(websocket.StatusNormalClosure, "done")
	}

	// ...and the one at the threshold draws a challenge.
	conn := dial(t, env.wsURL("ZZZZ"))
	helloProofs(t, conn, "ZZZZ", "cli_guess_threshold")
	frame := expectOp(t, conn, protocol.OpError)
	if frame.Code != protocol.ErrProofRequired || frame.Proof == nil {
		t.Fatalf("threshold guess: code = %q, proof = %+v, want PROOF_REQUIRED with a challenge", frame.Code, frame.Proof)
	}

	// Solve it the Go way and answer on a fresh connection -- the server
	// closes a challenged socket, and the proof rides the next HELLO, exactly
	// as the browser client's reconnect does. The code is still wrong, so the
	// gate answers with a fresh challenge: the count keeps growing while the
	// address keeps guessing.
	nonce, ok := firstSolution(frame.Proof.Challenge)
	if !ok {
		t.Fatal("the issued challenge has no solution")
	}
	conn.Close(websocket.StatusNormalClosure, "done")
	retry := dial(t, env.wsURL("ZZZZ"))
	send(t, retry, protocol.ClientFrame{
		Op:       protocol.OpHello,
		RoomCode: "ZZZZ",
		ClientID: "cli_guess_threshold",
		Mode:     protocol.ModePlayer,
		Proofs:   true,
		Proof:    &protocol.JoinProof{Challenge: frame.Proof.Challenge, Nonce: nonce},
	})
	frame = expectOp(t, retry, protocol.OpError)
	if frame.Code != protocol.ErrProofRequired {
		t.Errorf("answered proof on a wrong code: %q, want a fresh PROOF_REQUIRED", frame.Code)
	}
	retry.Close(websocket.StatusNormalClosure, "done")

	// A correct code joins without any proof -- and resets the gate.
	good, _ := join(t, env, rm.Code(), "cli_host", protocol.ModePlayer, 0)
	_ = good

	// The next guessing streak starts from zero: plain errors again.
	for i := 0; i < joinFailuresBeforeChallenge-1; i++ {
		c := dial(t, env.wsURL("YYYY"))
		helloProofs(t, c, "YYYY", fmt.Sprintf("cli_after_%d", i))
		f := expectOp(t, c, protocol.OpError)
		if f.Code != protocol.ErrRoomNotFound {
			t.Fatalf("post-reset guess %d: code = %q, want ROOM_NOT_FOUND", i+1, f.Code)
		}
		c.Close(websocket.StatusNormalClosure, "done")
	}
}

// A client that cannot solve is rate-limited flat instead of challenged.
func TestWSJoinGateLegacyLimit(t *testing.T) {
	env := newEnv(t, nil, 10)
	for i := 0; i < joinFailuresBeforeLimit-1; i++ {
		conn := dial(t, env.wsURL("ZZZZ"))
		send(t, conn, protocol.ClientFrame{
			Op:       protocol.OpHello,
			RoomCode: "ZZZZ",
			ClientID: fmt.Sprintf("cli_old_%d", i),
			Mode:     protocol.ModePlayer,
		})
		frame := expectOp(t, conn, protocol.OpError)
		if frame.Code != protocol.ErrRoomNotFound {
			t.Fatalf("old-client failure %d: code = %q, want ROOM_NOT_FOUND", i+1, frame.Code)
		}
		conn.Close(websocket.StatusNormalClosure, "done")
	}
	conn := dial(t, env.wsURL("ZZZZ"))
	send(t, conn, protocol.ClientFrame{
		Op:       protocol.OpHello,
		RoomCode: "ZZZZ",
		ClientID: "cli_old_limit",
		Mode:     protocol.ModePlayer,
	})
	frame := expectOp(t, conn, protocol.OpError)
	if frame.Code != protocol.ErrRateLimited {
		t.Errorf("old client at the limit: code = %q, want RATE_LIMITED", frame.Code)
	}
	conn.Close(websocket.StatusNormalClosure, "done")
}

// The per-address connection cap is a generous churn backstop: it refuses the
// upgrade before the socket exists, and the slot frees when a handler unwinds.
func TestWSConnCapPerIP(t *testing.T) {
	env := newEnv(t, nil, 10)
	env.app.maxConns = 2
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	url := env.url("/ws?room=" + rm.Code())

	first := dial(t, url)
	hello(t, first, rm.Code(), "cli_a", protocol.ModePlayer, 0)
	expectOp(t, first, protocol.OpWelcome)
	second := dial(t, url)
	hello(t, second, rm.Code(), "cli_b", protocol.ModePlayer, 0)
	expectOp(t, second, protocol.OpWelcome)

	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusTooManyRequests {
		t.Errorf("third connection: status = %d, want 429", resp.StatusCode)
	}

	first.Close(websocket.StatusNormalClosure, "done")

	// The slot frees when the handler unwinds; poll rather than race it.
	dialCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	deadline := time.Now().Add(5 * time.Second)
	var third *websocket.Conn
	for {
		third, _, err = websocket.Dial(dialCtx, url, nil)
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the slot never freed after a connection closed: %v", err)
		}
		time.Sleep(50 * time.Millisecond)
	}
	hello(t, third, rm.Code(), "cli_c", protocol.ModePlayer, 0)
	expectOp(t, third, protocol.OpWelcome)
}

// The per-connection frame budget stops a flood before it can burn folds and
// broadcasts; the refusals feed the strike counter, so a persistent flooder is
// disconnected.
//
// Driven one frame at a time on purpose: every accepted frame echoes exactly
// once and every refusal answers exactly once, so send and read stay in
// lockstep and the test never races the flood against the server's teardown.
// The original fire-60-frames version was correct on a fast machine and flaky
// on a loaded one (it passed CI on one push and failed on the next, same code).
func TestWSFrameRateLimitDisconnects(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	conn, _ := join(t, env, rm.Code(), "cli_flood", protocol.ModePlayer, 0)
	// join consumed the WELCOME; the snapshot a fresh room owes the joiner is
	// still queued ahead of anything the flood draws.
	expectOp(t, conn, protocol.OpSnapshot)

	readCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// nextFrame reads one server frame; ok is false once the connection is
	// gone -- the close this test is waiting for, or a transport failure.
	nextFrame := func() (protocol.ServerFrame, bool) {
		_, data, err := conn.Read(readCtx)
		if err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				t.Error("timed out waiting for the server's response")
			}
			return protocol.ServerFrame{}, false
		}
		var frame protocol.ServerFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			t.Errorf("decode %q: %v", data, err)
			return protocol.ServerFrame{}, false
		}
		return frame, true
	}

	floodFrame := func(i int) protocol.ClientFrame {
		payload, err := json.Marshal(map[string]any{
			"player": map[string]any{"id": fmt.Sprintf("p_flood_%d", i), "name": "Flooder"},
		})
		if err != nil {
			t.Fatal(err)
		}
		return protocol.ClientFrame{
			Op: protocol.OpEvents,
			Events: []domain.ScoreEvent{{
				EventID:  fmt.Sprintf("01JFLOOD%014d", i),
				RoomCode: rm.Code(),
				Type:     domain.EvtPlayerUpsert,
				Payload:  payload,
			}},
		}
	}

	refusals := 0
	closed := false
	for i := 0; i < 60 && !closed; i++ {
		if err := trySend(conn, floodFrame(i)); err != nil {
			// The server closed mid-send: exactly the point. The read below
			// confirms the socket is gone.
			break
		}
		frame, ok := nextFrame()
		if !ok {
			closed = true
			break
		}
		switch frame.Op {
		case protocol.OpEvents: // the echo of an accepted frame
		case protocol.OpError:
			if frame.Code != protocol.ErrRateLimited {
				t.Errorf("refusal %d: code = %q, want RATE_LIMITED", refusals+1, frame.Code)
			}
			refusals++
			if refusals >= maxFrameFailures {
				// The strike cap just fired: the next read must find the socket
				// gone. A frame here means the cap logged but did not act.
				if _, stillOpen := nextFrame(); stillOpen {
					t.Error("the strike cap fired but the socket stayed open")
				}
				closed = true
			}
		default:
			t.Errorf("frame %d: unexpected op %q", i, frame.Op)
		}
	}

	if refusals == 0 {
		t.Error("60 frames drew no rate-limit refusal; the budget never engaged")
	}
	if !closed {
		t.Error("the flooder was never disconnected; the strike cap never fired")
	}
}

func TestWSTVIsReadOnlyButStillUpdates(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	tv, _ := join(t, env, code, "cli_tv", protocol.ModeTV, 0)
	expectOp(t, tv, protocol.OpSnapshot)

	send(t, tv, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		deltaEv("01JDDDDDDDDDDDDDDDDDDDDDDD", "p_ana", 10),
	}})
	frame := expectOp(t, tv, protocol.OpError)
	if frame.Code != protocol.ErrReadOnly {
		t.Errorf("ERROR code = %q, want %q", frame.Code, protocol.ErrReadOnly)
	}

	player, _ := join(t, env, code, "cli_player", protocol.ModePlayer, 0)
	expectOp(t, player, protocol.OpSnapshot)
	send(t, player, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		startEv("01JEEEEEEEEEEEEEEEEEEEEEEE", "g_1"),
	}})
	expectOp(t, tv, protocol.OpEvents)
	if rm.State().ActiveGame == nil {
		t.Error("the player's event did not reach the room")
	}
}

func TestWSRejectsBadHandshake(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	t.Run("first frame is not HELLO", func(t *testing.T) {
		conn := dial(t, env.wsURL(code))
		send(t, conn, protocol.ClientFrame{Op: protocol.OpEvents})
		frame := expectOp(t, conn, protocol.OpError)
		if frame.Code != protocol.ErrBadRequest {
			t.Errorf("code = %q, want BAD_REQUEST", frame.Code)
		}
	})

	t.Run("room code mismatch", func(t *testing.T) {
		conn := dial(t, env.wsURL(code))
		send(t, conn, protocol.ClientFrame{Op: protocol.OpHello, RoomCode: "ZZZZ", ClientID: "cli_x"})
		frame := expectOp(t, conn, protocol.OpError)
		if frame.Code != protocol.ErrBadRequest {
			t.Errorf("code = %q, want BAD_REQUEST", frame.Code)
		}
	})

	t.Run("missing client_id", func(t *testing.T) {
		conn := dial(t, env.wsURL(code))
		send(t, conn, protocol.ClientFrame{Op: protocol.OpHello, RoomCode: code})
		frame := expectOp(t, conn, protocol.OpError)
		if frame.Code != protocol.ErrBadRequest {
			t.Errorf("code = %q, want BAD_REQUEST", frame.Code)
		}
	})

	t.Run("unknown room", func(t *testing.T) {
		conn := dial(t, env.wsURL("ZZZZ"))
		send(t, conn, protocol.ClientFrame{Op: protocol.OpHello, RoomCode: "ZZZZ", ClientID: "cli_x"})
		frame := expectOp(t, conn, protocol.OpError)
		if frame.Code != protocol.ErrRoomNotFound {
			t.Errorf("code = %q, want ROOM_NOT_FOUND", frame.Code)
		}
	})

	t.Run("malformed room code in query", func(t *testing.T) {
		resp, err := http.Get(env.url("/ws?room=nope"))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Errorf("status = %d, want 400 before the upgrade", resp.StatusCode)
		}
	})
}

func TestWSRejectsBadEventsButNamesThem(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)

	// One good event and one that can never fold: the good one must still land
	// and the bad one must be named so the sender can drop it from its outbox.
	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		startEv("01JFFFFFFFFFFFFFFFFFFFFFFF", "g_1"),
		{EventID: "01JGGOODGARBAGEGARBAGE00", Type: "NOT_A_REAL_EVENT"},
	}})
	frame := expectOp(t, a, protocol.OpError)
	if frame.Code != protocol.ErrBadRequest {
		t.Errorf("code = %q, want BAD_REQUEST", frame.Code)
	}
	if len(frame.Rejected) != 1 || frame.Rejected[0] != "01JGGOODGARBAGEGARBAGE00" {
		t.Errorf("ERROR should name the rejected event_id, got %+v", frame.Rejected)
	}
	expectOp(t, a, protocol.OpEvents)
	if rm.State().ActiveGame == nil {
		t.Error("the valid event in the batch was dropped along with the bad one")
	}
}

func TestWSRejectsOversizedBatch(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)

	events := make([]domain.ScoreEvent, protocol.MaxEventsPerFrame+1)
	for i := range events {
		events[i] = deltaEv("01JH"+strings.Repeat("Z", 22), "p_ana", 1)
	}
	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: events})
	frame := expectOp(t, a, protocol.OpError)
	if frame.Code != protocol.ErrBadRequest {
		t.Errorf("code = %q, want BAD_REQUEST", frame.Code)
	}
	if got := rm.Meta().NextSeq; got != 0 {
		t.Errorf("an oversized batch was partially applied: next_seq = %d", got)
	}
}

func TestWSDropsOversizedFrame(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)

	// The spec's 64 KiB frame guard: a frame past the read limit must tear the
	// connection down rather than let one client balloon the process. Whether the
	// client notices at write time or read time is a race, so the contract is
	// simply "the frame never reaches the reducer".
	blob := strings.Repeat("x", 128<<10)
	sendErr := trySend(a, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		deltaEv("01JIIIIIIIIIIIIIIIIIIIIIII", "p_ana", 1),
		{EventID: "01JIIIIIIIIIIIIIIIIIIIIIIJ", Type: domain.EvtScoreDelta, Payload: json.RawMessage(`{"blob":"` + blob + `"}`)},
	}})
	if sendErr == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if _, _, err := a.Read(ctx); err == nil {
			t.Fatal("an oversized frame was accepted")
		}
	}
	if got := rm.Meta().NextSeq; got != 0 {
		t.Errorf("an oversized frame was applied: next_seq = %d", got)
	}
}

func TestWSPeerLimitIsEnforced(t *testing.T) {
	env := newEnvWithPeers(t, nil, 10, 2)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	for _, clientID := range []string{"cli_a", "cli_b"} {
		conn, _ := join(t, env, code, clientID, protocol.ModePlayer, 0)
		expectOp(t, conn, protocol.OpSnapshot)
	}

	third := dial(t, env.wsURL(code))
	hello(t, third, code, "cli_c", protocol.ModePlayer, 0)
	frame := expectOp(t, third, protocol.OpError)
	if frame.Code != protocol.ErrRoomFull {
		t.Errorf("code = %q, want ROOM_FULL", frame.Code)
	}
}

// A payload that passes envelope validation but cannot fold must name the
// offender, or the sender would retry that event on every reconnect forever.
func TestWSNamesTheEventThatFailedToApply(t *testing.T) {
	env := newEnv(t, nil, 10)
	rm, err := env.mgr.Create("Cabin")
	if err != nil {
		t.Fatal(err)
	}
	code := rm.Code()

	a, _ := join(t, env, code, "cli_a", protocol.ModePlayer, 0)
	expectOp(t, a, protocol.OpSnapshot)
	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{
		startEv("01JSTART00000000000000000", "g_1"),
	}})
	expectOp(t, a, protocol.OpEvents)

	poison := domain.ScoreEvent{
		EventID: "01JPOISON0000000000000000",
		Type:    domain.EvtRoundFieldSet,
		ActorID: "cli_a",
		Payload: json.RawMessage(`{"player_id":"p_ana","field":"nonsense","value":1}`),
	}
	good := deltaEv("01JGOOD000000000000000000", "p_ana", 3)
	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{poison, good}})

	frame := expectOp(t, a, protocol.OpError)
	if frame.Code != protocol.ErrBadRequest {
		t.Errorf("code = %q, want BAD_REQUEST", frame.Code)
	}
	if len(frame.Rejected) != 1 || frame.Rejected[0] != poison.EventID {
		t.Errorf("Rejected = %v, want the poison event_id", frame.Rejected)
	}
	// The batch rolled back rather than half-applying, so the client only has to
	// drop the named event and resend the rest.
	if got := rm.Meta().NextSeq; got != 1 {
		t.Errorf("next_seq = %d after a rejected batch, want 1", got)
	}

	send(t, a, protocol.ClientFrame{Op: protocol.OpEvents, Events: []domain.ScoreEvent{good}})
	expectOp(t, a, protocol.OpEvents)
	if got := rm.State().ActiveGame.Rounds[0].Scores["p_ana"]; got != 3 {
		t.Errorf("p_ana = %v after the retry, want 3", got)
	}
}
