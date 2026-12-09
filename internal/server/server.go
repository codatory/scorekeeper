// Package server wires the HTTP routes, the WebSocket hub and the embedded
// frontend into one handler.
package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync/atomic"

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
}

// Server is the HTTP and WebSocket surface over a room manager.
type Server struct {
	mgr      *room.Manager
	log      *slog.Logger
	static   fs.FS
	limiter  *ipLimiter
	maxFrame int64
	origins  []string
	// connSeq numbers WebSocket connections so each one is a distinct hub
	// subscriber even when several come from the same device.
	connSeq atomic.Uint64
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
	return &Server{
		mgr:      mgr,
		log:      opts.Logger,
		static:   opts.Static,
		limiter:  newIPLimiter(opts.RoomsPerHourPerIP),
		maxFrame: opts.MaxFrameBytes,
		origins:  opts.OriginPatterns,
	}
}

// Handler returns the routed handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("POST /api/rooms", s.handleCreateRoom)
	mux.HandleFunc("GET /ws", s.handleWS)
	mux.HandleFunc("/", s.handleStatic)
	return mux
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "ok",
		"active_rooms": s.mgr.ActiveRooms(),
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

// handleStatic serves the embedded PWA with SPA fallback: any path without a
// file extension resolves to index.html so client-side routes like /tv/K7M9
// survive a hard refresh.
func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if s.static == nil {
		s.notBuilt(w)
		return
	}
	// Without an index.html there is no SPA to fall back to, so every static path
	// gets the build hint rather than a confusing 404 on / and a blank shell on
	// a client-side route.
	if !s.exists("index.html") {
		s.notBuilt(w)
		return
	}
	upath := strings.TrimPrefix(r.URL.Path, "/")
	if upath == "" {
		upath = "index.html"
	}
	if s.exists(upath) {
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
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFileFS(w, r, s.static, "index.html")
}

func (s *Server) notBuilt(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusServiceUnavailable)
	fmt.Fprintln(w, "Scorekeeper is running, but no frontend has been built.")
	fmt.Fprintln(w, "Build it with:  cd web && bun install && bun run build")
	fmt.Fprintln(w, "The API and WebSocket endpoints are live meanwhile: /api/health, /api/rooms, /ws")
}

func (s *Server) exists(upath string) bool {
	f, err := s.static.Open(upath)
	if err != nil {
		return false
	}
	info, err := f.Stat()
	closeErr := f.Close()
	if err != nil || info.IsDir() {
		return false
	}
	return closeErr == nil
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

// clientIP prefers the first X-Forwarded-For hop, which is what Caddy sets. The
// rate limit is a nuisance guard, not a security boundary, so a spoofed header
// buys an attacker nothing but their own throttling.
func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if first, _, ok := strings.Cut(xff, ","); ok {
			return strings.TrimSpace(first)
		}
		return strings.TrimSpace(xff)
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}
