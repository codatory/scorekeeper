// Command scorekeeper is the single binary: HTTP, WebSocket, embedded frontend
// and bbolt persistence in one process with no external services.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	qrterminal "github.com/mdp/qrterminal/v3"

	scorekeeper "github.com/codatory/scorekeeper"
	"github.com/codatory/scorekeeper/internal/room"
	"github.com/codatory/scorekeeper/internal/server"
	"github.com/codatory/scorekeeper/internal/store"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "scorekeeper:", err)
		os.Exit(1)
	}
}

func run() error {
	var (
		listen   = flag.String("listen", ":8080", "address to listen on")
		roomTTL  = flag.Duration("room-ttl", 18*time.Hour, "evict rooms idle for longer than this")
		dbPath   = flag.String("db-path", "./scorekeeper.db", "path to the bbolt database file")
		lanQR    = flag.Bool("lan-qr", false, "print a scannable QR for the LAN address on startup")
		origins  = flag.String("allow-origin", "localhost:*,127.0.0.1:*,[::1]:*", "extra WebSocket origin patterns, comma separated")
		maxRooms = flag.Int("max-rooms", 500, "evict least recently used rooms beyond this many")
		maxPeers = flag.Int("max-peers", 32, "maximum live sockets per room")
		verbose  = flag.Bool("verbose", false, "log at debug level")
	)
	flag.Parse()

	level := slog.LevelInfo
	if *verbose {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	st, err := store.Open(*dbPath)
	if err != nil {
		return err
	}

	cfg := room.DefaultConfig()
	cfg.TTL = *roomTTL
	cfg.MaxRooms = *maxRooms
	cfg.MaxPeers = *maxPeers

	mgr, err := room.NewManager(st, cfg, log)
	if err != nil {
		if cerr := st.Close(); cerr != nil {
			log.Error("store close", "err", cerr)
		}
		return err
	}

	srv := server.New(mgr, server.Options{
		Logger:            log,
		Static:            scorekeeper.WebDist(),
		MaxFrameBytes:     64 << 10,
		RoomsPerHourPerIP: 10,
		OriginPatterns:    splitPatterns(*origins),
	})

	httpServer := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	listener, err := net.Listen("tcp", *listen)
	if err != nil {
		if cerr := st.Close(); cerr != nil {
			log.Error("store close", "err", cerr)
		}
		return fmt.Errorf("listen %s: %w", *listen, err)
	}

	serveErr := make(chan error, 1)
	go func() {
		log.Info("scorekeeper listening", "addr", listener.Addr().String(), "db", *dbPath, "rooms", mgr.ActiveRooms())
		if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
			return
		}
		serveErr <- nil
	}()

	if *lanQR {
		printLANQR(listener.Addr(), log)
	}

	var serveFailure error
	select {
	case serveFailure = <-serveErr:
		if serveFailure != nil {
			log.Error("serve", "err", serveFailure)
		}
	case <-ctx.Done():
		log.Info("shutting down")
	}

	// Live WebSockets never finish, so Shutdown gets a short grace period and then
	// the process exits. Phones and TVs reconnect and catch up from their last
	// seq, which is the point of the snapshot-plus-tail handshake.
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		log.Warn("http shutdown", "err", err)
	}

	// Shutdown only waits on connections it still owns: an upgraded WebSocket was
	// hijacked and survives it, so those handlers are still appending to the store
	// that mgr.Close is about to flush and close.
	drainCtx, drainCancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer drainCancel()
	if err := srv.Drain(drainCtx); err != nil {
		log.Warn("websocket drain", "err", err)
	}

	if err := mgr.Close(); err != nil {
		log.Error("manager close", "err", err)
	}
	log.Info("bye")
	return serveFailure
}

func splitPatterns(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

// printLANQR prints the address a phone on the same network should open, with a
// scannable QR for the first non-loopback IPv4 it finds.
func printLANQR(addr net.Addr, log *slog.Logger) {
	port := portOf(addr)
	urls := make([]string, 0, 2)
	for _, ip := range lanAddresses() {
		urls = append(urls, fmt.Sprintf("http://%s:%d", ip, port))
	}
	if len(urls) == 0 {
		log.Warn("--lan-qr found no LAN IPv4 address; serving on the requested address only")
		return
	}
	for _, u := range urls {
		fmt.Println()
		fmt.Println("  Scorekeeper on your network:", u)
		qrterminal.Generate(u, qrterminal.L, os.Stdout)
	}
}

func portOf(addr net.Addr) int {
	if host, port, err := net.SplitHostPort(addr.String()); err == nil {
		_ = host
		var p int
		if _, err := fmt.Sscanf(port, "%d", &p); err == nil {
			return p
		}
	}
	return 8080
}

func lanAddresses() []net.IP {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	var out []net.IP
	for _, a := range addrs {
		ipnet, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		ip := ipnet.IP.To4()
		if ip == nil || ip.IsLoopback() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() {
			continue
		}
		out = append(out, ip)
	}
	return out
}
