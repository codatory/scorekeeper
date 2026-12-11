// Package server wires the HTTP routes, the WebSocket hub and the embedded
// frontend into one handler.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"github.com/codatory/scorekeeper/internal/build"
	"github.com/codatory/scorekeeper/internal/protocol"
	"github.com/codatory/scorekeeper/internal/room"
)

// Options configures the HTTP surface.
type Options struct {
	Logger *slog.Logger
	// Static is the built frontend. A nil Static, or one without an index.html,
	// answers with a plain "not built" page instead of a broken SPA.
	Static fs.FS
	// MaxFrameBytes caps a single inbound WebSocket frame.
	MaxFrameBytes int64
	// RoomsPerHourPerIP is the room-creation rate limit.
	RoomsPerHourPerIP int
	// OriginPatterns authorises cross-origin WebSocket upgrades, which the Vite
	// dev server needs. Same-origin requests are always allowed.
	OriginPatterns []string
	// Version is the build identity /api/health reports. Empty means
	// build.Version, the value the linker stamped in.
	Version string
}

// Server is the HTTP and WebSocket surface over a room manager.
type Server struct {
	mgr      *room.Manager
	log      *slog.Logger
	static   fs.FS
	limiter  *ipLimiter
	maxFrame int64
	origins  []string
	// version is the build identity, resolved once in New so the health handler
	// never reads a package-level variable a test might be rewriting.
	version string
	// pingInterval detects the half-open sockets a ship's Wi-Fi leaves behind, so
	// a TV that walked away stops counting against the peer limit. pongTimeout
	// bounds how long a ping waits for its pong before the peer is treated as
	// gone. Per-server fields, not package vars: a global swapped by one test
	// races the keepalive goroutine of a hijacked connection another test leaves
	// behind, because httptest shutdown never joins those.
	pingInterval time.Duration
	pongTimeout  time.Duration
	// hasIndex is settled once in New: without an index.html there is no SPA to
	// fall back to, and every static request would otherwise re-open the embed to
	// find that out.
	hasIndex bool
	// connSeq numbers WebSocket connections so each one is a distinct hub
	// subscriber even when several come from the same device.
	connSeq atomic.Uint64

	// join is the graduated response to guess-shaped join failures: a challenge
	// for capable clients past the threshold, a flat limit for those that cannot
	// solve. See pow.go.
	join *joinGate

	// connMu/conns count live WebSocket connections per client address, a
	// generous churn backstop on top of the per-room peer cap. It is a field
	// so tests can exercise the refuse path without opening sixty sockets.
	connMu   sync.Mutex
	conns    map[string]int
	maxConns int

	// liveMu guards the accepted sockets still being served. http.Server.Shutdown
	// never touches a hijacked connection, so draining the server means closing
	// these by hand before the store underneath them closes.
	liveMu  sync.Mutex
	live    map[*websocket.Conn]struct{}
	closing bool
	liveWG  sync.WaitGroup
}

func New(mgr *room.Manager, opts Options) *Server {
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.MaxFrameBytes <= 0 {
		opts.MaxFrameBytes = 64 << 10
	}
	if opts.RoomsPerHourPerIP <= 0 {
		opts.RoomsPerHourPerIP = 10
	}
	// A caller that did not name a build still gets a truthful stamp rather than
	// an empty field: "dev" is what an unstamped binary is.
	if opts.Version == "" {
		opts.Version = build.Version
	}
	s := &Server{
		mgr:          mgr,
		log:          opts.Logger,
		static:       opts.Static,
		limiter:      newIPLimiter(opts.RoomsPerHourPerIP),
		maxFrame:     opts.MaxFrameBytes,
		origins:      opts.OriginPatterns,
		version:      opts.Version,
		pingInterval: 30 * time.Second,
		pongTimeout:  10 * time.Second,
		join:         newJoinGate(),
		conns:        map[string]int{},
		maxConns:     64,
		live:         map[*websocket.Conn]struct{}{},
	}
	if opts.Static != nil {
		if info, err := fs.Stat(opts.Static, "index.html"); err == nil && !info.IsDir() {
			s.hasIndex = true
		}
	}
	return s
}

// Handler returns the routed handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("POST /api/rooms", s.handleCreateRoom)
	mux.HandleFunc("GET /ws", s.handleWS)
	// Ahead of the catch-all, so a typo under /api/ gets a JSON 404 instead of
	// index.html with a 200 -- which is what makes a broken client look healthy
	// to a monitor. The mux already answers 405 for a known path and wrong method.
	mux.HandleFunc("/api/", s.handleAPINotFound)
	mux.HandleFunc("/", s.handleStatic)
	return mux
}

func (s *Server) handleAPINotFound(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusNotFound, protocol.Failure(protocol.ErrNotFound, "no such API endpoint"))
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "ok",
		"active_rooms": s.mgr.ActiveRooms(),
		// The UI's retention copy quotes this window; serving it keeps the
		// number in one place instead of mirrored in the frontend.
		"room_retention_hours": int(s.mgr.Config().TTL.Hours()),
		// The build identity, so a phone can tell which binary is answering and
		// a deploy can be checked without sshing to the host.
		"version": s.version,
	})
}

// createRoomRequest is the optional body of POST /api/rooms. The room name is
// the only human-readable label a room ever carries: no event sets it.
type createRoomRequest struct {
	Name string `json:"name"`
}

func (s *Server) handleCreateRoom(w http.ResponseWriter, r *http.Request) {
	if !s.limiter.allow(clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests,
			protocol.Failure(protocol.ErrRateLimited, "too many rooms created from this address; try again shortly"))
		return
	}

	var body createRoomRequest
	if r.Body != nil {
		dec := json.NewDecoder(io.LimitReader(r.Body, 4<<10))
		if err := dec.Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeJSON(w, http.StatusBadRequest, protocol.Failure(protocol.ErrBadRequest, "body must be a JSON object"))
			return
		}
	}
	name := strings.TrimSpace(body.Name)
	if len([]rune(name)) > 60 {
		name = string([]rune(name)[:60])
	}

	created, err := s.mgr.Create(name)
	if err != nil {
		s.log.Error("create room failed", "err", err)
		writeJSON(w, http.StatusInternalServerError, protocol.Failure(protocol.ErrInternal, "could not create a room"))
		return
	}
	s.log.Info("room created", "room", created.Code(), "name", name)
	writeJSON(w, http.StatusCreated, map[string]string{"room_code": created.Code()})
}

// Go's built-in mime table predates the PWA manifest, and a browser that is
// handed a manifest as text/plain refuses to parse it: no install prompt, no
// offline shell.
var extraMimeTypes = map[string]string{
	".webmanifest": "application/manifest+json",
}

// versionToken is where web/index.html leaves a hole for the build stamp. The
// substitution happens per request rather than at frontend build time so the
// version on screen is the one this binary was linked with: a bundle built
// before the last tag cannot disagree with the server serving it.
const versionToken = "__SCOREKEEPER_VERSION__"

// serveShell answers with the app shell, stamped with this binary's build
// identity. Carrying the stamp in the document is what keeps the footer honest
// from the first byte: a client that had to ask the server which build it was
// talking to would show nothing at all while it waited, and nothing forever
// when the answer never came.
func (s *Server) serveShell(w http.ResponseWriter, r *http.Request) {
	raw, err := fs.ReadFile(s.static, "index.html")
	if err != nil {
		// hasIndex settled the shell's presence in New, so a read failure here
		// means the embed went away underneath a running server.
		s.log.Error("read shell", "err", err)
		http.Error(w, "asset unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	_, _ = w.Write([]byte(strings.ReplaceAll(string(raw), versionToken, s.version)))
}

// handleStatic serves the embedded PWA with SPA fallback: any path without a
// file extension resolves to index.html so client-side routes like /tv/K7M9
// survive a hard refresh.
func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if s.static == nil || !s.hasIndex {
		s.notBuilt(w)
		return
	}
	upath := strings.TrimPrefix(r.URL.Path, "/")
	if upath == "" {
		upath = "index.html"
	}
	// fs.ValidPath is the fs.FS contract: dot segments, leading/trailing slashes
	// and empty segments are not file requests. The mux's own cleaning makes
	// these unreachable through this route today; the check is what keeps a
	// future registration that does not clean -- or a proxy forwarding an
	// uncleaned path -- from turning one into a traversal.
	if !fs.ValidPath(upath) {
		http.NotFound(w, r)
		return
	}
	info, err := fs.Stat(s.static, upath)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		// An asset that is merely unreadable must not be answered with the shell
		// and a 200: that turns an asset regression into a silent one.
		s.log.Error("static asset unreadable", "path", upath, "err", err)
		http.Error(w, "asset unavailable", http.StatusServiceUnavailable)
		return
	}
	if err == nil && !info.IsDir() {
		if upath == "index.html" {
			s.serveShell(w, r)
			return
		}
		if strings.HasPrefix(upath, "assets/") {
			// Vite fingerprints these, so a phone on a ship's Wi-Fi never refetches one.
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		if mime := extraMimeTypes[pathExt(upath)]; mime != "" {
			w.Header().Set("Content-Type", mime)
		}
		http.ServeFileFS(w, r, s.static, upath)
		return
	}
	if pathExt(upath) != "" {
		http.NotFound(w, r)
		return
	}
	// A client-side route like /tv/K7M9 has no file behind it, so the shell answers
	// and the router takes it from there.
	s.serveShell(w, r)
}

func (s *Server) notBuilt(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusServiceUnavailable)
	fmt.Fprintln(w, "Scorekeeper is running, but no frontend has been built.")
	fmt.Fprintln(w, "Build it with:  cd web && bun install && bun run build")
	fmt.Fprintln(w, "The API and WebSocket endpoints are live meanwhile: /api/health, /api/rooms, /ws")
}

func pathExt(p string) string {
	dot := strings.LastIndexByte(p, '.')
	slash := strings.LastIndexByte(p, '/')
	if dot <= slash {
		return ""
	}
	return p[dot:]
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	raw, err := json.Marshal(body)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(raw)
}

// track adds a freshly accepted socket to the drain set and returns the function
// that removes it. The second result is false once a drain is under way, so a
// connection accepted during shutdown is refused rather than added to the set
// being closed.
func (s *Server) track(conn *websocket.Conn) (func(), bool) {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	if s.closing {
		return nil, false
	}
	s.live[conn] = struct{}{}
	s.liveWG.Add(1)
	var once sync.Once
	return func() {
		once.Do(func() {
			s.liveMu.Lock()
			delete(s.live, conn)
			s.liveMu.Unlock()
			s.liveWG.Done()
		})
	}, true
}

// Drain closes the WebSocket connections still being served and waits for their
// handlers to unwind. http.Server.Shutdown deliberately leaves hijacked
// connections alone, so without this the handlers outlive the store they write
// to and race the flush on exit.
func (s *Server) Drain(ctx context.Context) error {
	s.liveMu.Lock()
	s.closing = true
	conns := make([]*websocket.Conn, 0, len(s.live))
	for conn := range s.live {
		conns = append(conns, conn)
	}
	s.liveMu.Unlock()

	for _, conn := range conns {
		// In a goroutine: Close waits for the peer's half of the close handshake,
		// and a peer that never replies must not stall the drain. The handler
		// unwinds on its own once the close lands, and the deadline below catches
		// the ones that do not.
		go func(conn *websocket.Conn) {
			_ = conn.Close(websocket.StatusServiceRestart, "server shutting down")
		}(conn)
	}

	done := make(chan struct{})
	go func() {
		s.liveWG.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		// A handler wedged somewhere other than a read would otherwise hold the
		// store open past the grace period.
		s.liveMu.Lock()
		for conn := range s.live {
			_ = conn.CloseNow()
		}
		s.liveMu.Unlock()
		s.liveWG.Wait()
		return ctx.Err()
	}
}

// clientIP is the address the rate limiter keys on. X-Forwarded-For is only
// believed when the request arrived from a loopback proxy: the header is
// client-supplied, and honouring it from anywhere lets every client pick its own
// bucket and opt out of the limit entirely. The private ranges stay excluded on
// purpose -- the common deployment is a phone hitting the binary directly on the
// LAN, and those clients must not be able to launder their identity.
func clientIP(r *http.Request) string {
	source := r.RemoteAddr
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		source = host
	}
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" && fromProxy(source) {
		return rightmostClient(xff, source)
	}
	return source
}

// rightmostClient walks the header from the right and stops at the first entry
// that is not a trusted (loopback) hop: behind a real proxy the rightmost entry
// is what the proxy recorded, while everything to its left was supplied by the
// original client. If no entry survives the walk, the direct source is the best
// answer there is.
func rightmostClient(xff, source string) string {
	parts := strings.Split(xff, ",")
	for i := len(parts) - 1; i >= 0; i-- {
		entry := strings.TrimSpace(parts[i])
		if entry == "" {
			continue
		}
		ip := net.ParseIP(entry)
		if ip == nil {
			// Not an address at all: stop rather than carry junk into the bucket.
			break
		}
		if ip.IsLoopback() {
			continue
		}
		return entry
	}
	return source
}

// fromProxy reports whether a request that arrived from ip can be carrying a
// genuine proxy header: only loopback. A reverse proxy on this host appends the
// real client to X-Forwarded-For; a peer anywhere else on the network -- private
// ranges included -- is on its own and cannot pick its own bucket.
func fromProxy(ip string) bool {
	addr := net.ParseIP(ip)
	return addr != nil && addr.IsLoopback()
}
