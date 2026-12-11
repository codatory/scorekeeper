package server

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/codatory/scorekeeper/internal/build"
)

func spaFS() fs.FS {
	return fstest.MapFS{
		"index.html":         &fstest.MapFile{Data: []byte("<!doctype html>app")},
		"assets/app-abc1.js": &fstest.MapFile{Data: []byte("console.log(1)")},
	}
}

// The catch-all used to answer anything. GET /api/rooms came back as 200 with
// index.html, so a monitor watching the API reported healthy while the client
// talked to a path that does not exist.
func TestUnknownAPIPathIsJSON404(t *testing.T) {
	env := newEnv(t, spaFS(), 10)

	for _, path := range []string{"/api/rooms", "/api/room", "/api/nope"} {
		body, resp := get(t, env.url(path))
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", path, resp.StatusCode)
		}
		if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
			t.Errorf("GET %s Content-Type = %q, want JSON", path, ct)
		}
		if strings.Contains(body, "doctype html") {
			t.Errorf("GET %s served the SPA shell: %q", path, body)
		}
	}

	// The endpoints that exist, and the client-side routes that must keep falling
	// back to the shell.
	if _, resp := get(t, env.url("/api/health")); resp.StatusCode != http.StatusOK {
		t.Error("/api/health stopped working")
	}
	body, resp := get(t, env.url("/tv/K7M9"))
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, "app") {
		t.Errorf("SPA fallback broke: %d %q", resp.StatusCode, body)
	}
}

// flakyFS fails one path with something other than ErrNotExist, which is what a
// half-mounted or unreadable embed looks like.
type flakyFS struct {
	fs.FS
	bad string
}

func (f flakyFS) Stat(name string) (fs.FileInfo, error) {
	if name == f.bad {
		return nil, fs.ErrPermission
	}
	return fs.Stat(f.FS, name)
}

// An asset that is merely unreadable used to be reported as missing, and a
// missing path with no extension is answered with index.html and a 200 -- an
// asset regression turning into a silent HTML response.
func TestUnreadableAssetIsNotAnsweredWithTheShell(t *testing.T) {
	env := newEnv(t, flakyFS{FS: spaFS(), bad: "healthprobe"}, 10)

	body, resp := get(t, env.url("/healthprobe"))
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("GET /healthprobe = %d, want 503, body %q", resp.StatusCode, body)
	}
	if strings.Contains(body, "doctype html") {
		t.Errorf("an unreadable path served the shell: %q", body)
	}
	// Everything else still resolves.
	if body, resp := get(t, env.url("/")); resp.StatusCode != http.StatusOK || !strings.Contains(body, "app") {
		t.Errorf("index broke: %d %q", resp.StatusCode, body)
	}
}

// The footer names the build from the first byte of the shell, so the server
// substitutes the stamp as it answers instead of leaving the client to ask for
// it -- a client that asks shows no version at all while it waits, and none at
// all when the answer never comes. A client-side route is answered with the
// same shell, and so carries the same stamp.
func TestShellCarriesTheBuildStamp(t *testing.T) {
	static := fstest.MapFS{
		"index.html": &fstest.MapFile{
			Data: []byte(`<!doctype html><meta name="scorekeeper:version" content="` + versionToken + `">app`),
		},
	}
	env := newEnv(t, static, 10)

	for _, path := range []string{"/", "/tv/K7M9"} {
		body, resp := get(t, env.url(path))
		if resp.StatusCode != http.StatusOK {
			t.Errorf("GET %s = %d, want 200", path, resp.StatusCode)
		}
		if strings.Contains(body, versionToken) {
			t.Errorf("GET %s served the unsubstituted shell: %q", path, body)
		}
		if want := `content="` + build.Version + `"`; !strings.Contains(body, want) {
			t.Errorf("GET %s shell is not stamped: want %q in %q", path, want, body)
		}
		if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
			t.Errorf("GET %s Content-Type = %q, want HTML", path, ct)
		}
	}
}

// X-Forwarded-For is client-supplied. Believing it unconditionally lets every
// client name its own bucket, which makes the room-creation cap opt-out.
func TestClientIPOnlyTrustsForwardedForFromAProxy(t *testing.T) {
	t.Run("spoofed from a public peer", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
		req.RemoteAddr = "203.0.113.9:5555"
		req.Header.Set("X-Forwarded-For", "10.1.2.3")
		if got := clientIP(req); got != "203.0.113.9" {
			t.Errorf("clientIP = %q, want the real peer address", got)
		}
	})

	t.Run("rotated header per request", func(t *testing.T) {
		seen := map[string]bool{}
		for _, spoof := range []string{"1.1.1.1", "2.2.2.2", "3.3.3.3"} {
			req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
			req.RemoteAddr = "203.0.113.9:5555"
			req.Header.Set("X-Forwarded-For", spoof)
			seen[clientIP(req)] = true
		}
		if len(seen) != 1 {
			t.Errorf("a rotating header produced %d distinct keys: %v", len(seen), seen)
		}
	})

	t.Run("private peer is not a proxy", func(t *testing.T) {
		// The common deployment is a phone hitting the binary directly on the LAN.
		// Trusting every private range let any of those clients rotate its own
		// bucket key through the header and opt out of the room cap.
		req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
		req.RemoteAddr = "192.168.1.50:5555"
		req.Header.Set("X-Forwarded-For", "1.1.1.1")
		if got := clientIP(req); got != "192.168.1.50" {
			t.Errorf("clientIP = %q, want the real peer address", got)
		}
	})

	t.Run("behind a proxy on loopback", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
		req.RemoteAddr = "127.0.0.1:43210"
		req.Header.Set("X-Forwarded-For", "203.0.113.9, 70.41.3.18")
		if got := clientIP(req); got != "70.41.3.18" {
			t.Errorf("clientIP = %q, want the hop the trusted proxy appended, not the client-supplied entry", got)
		}
	})

	t.Run("no header at all", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
		req.RemoteAddr = "198.51.100.7:1234"
		if got := clientIP(req); got != "198.51.100.7" {
			t.Errorf("clientIP = %q, want the peer host without the port", got)
		}
	})
}
