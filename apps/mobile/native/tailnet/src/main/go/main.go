// The Tailscale node inside the T3 apps. Its only door is a SOCKS5 proxy on 127.0.0.1, so every HTTP
// client and web view of the app can use it, with no VPN and no other app.
package main

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/socks5"
	"tailscale.com/tsnet"
)

// need says how much the app uses the node now. Android calls it with the same numbers.
type need int

const (
	off    need = iota // the owner turned Tailscale off
	hidden             // no screen is showing: run for requests only
	shown              // run, so that the first request does not wait for a start
)

const (
	// Tailscale sends something about once a minute, which keeps a phone's radio awake. The time also
	// has to be long enough to sign in, which happens in a browser in front of the app.
	idleTime = 10 * time.Minute
	// A request with no screen can fail because the start took too long. Then the next one finds the node.
	requestTime = time.Minute
	checkTime   = 15 * time.Second
	// A signed-in node can briefly report NeedsLogin without an AuthURL while starting up.
	loginGrace = 15 * time.Second
)

type node struct {
	server    *tsnet.Server
	client    *local.Client
	started   time.Time
	nextLogin atomic.Int64 // earliest retry, measured from node startup
	answers   sync.Map     // an answer for each "host:port"
}

type tailnet struct {
	dir, name string
	clients   *clients

	mu     sync.Mutex
	need   need
	restAt time.Time // a node with no screen runs at least until then
	seen   time.Time // when this process last ran
	node   *node
}

// open starts the proxy and returns its port. It stays open while the app lives, because web views
// and HTTP clients keep the port. The node behind it comes and goes.
func open(dir, name string) (*tailnet, int, error) {
	log.SetOutput(io.Discard)
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return nil, 0, err
	}
	t := &tailnet{
		dir:     dir,
		name:    name,
		need:    hidden,
		clients: &clients{TCPListener: listener, allowed: fromThisProcess},
	}
	proxy := &socks5.Server{Logf: func(string, ...any) {}, Dialer: t.dial}
	go proxy.Serve(t.clients)
	return t, listener.Addr().(*net.TCPAddr).Port, nil
}

func (t *tailnet) set(next need) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.check()
	if next == hidden && t.need != hidden {
		t.restAt = wallTime().Add(idleTime)
	}
	t.need = next
	switch next {
	case off:
		t.stop()
		t.clients.closeAll()
	case shown:
		t.start()
	}
}

// start returns the node, and starts it when needed. The caller holds mu.
func (t *tailnet) start() (*node, error) {
	if t.need == off {
		return nil, errors.New("Tailscale is off")
	}
	t.keep()
	t.check()
	if t.node != nil {
		return t.node, nil
	}
	quiet := func(string, ...any) {}
	server := &tsnet.Server{Dir: t.dir, Hostname: t.name, Logf: quiet, UserLogf: quiet}
	client, err := server.LocalClient()
	if err != nil {
		server.Close()
		return nil, err
	}
	n := &node{server: server, client: client, started: time.Now()}
	t.node = n
	go func() {
		for range time.Tick(checkTime) {
			t.mu.Lock()
			t.check()
			replaced := t.node != n
			t.mu.Unlock()
			if replaced {
				return
			}
		}
	}()
	return n, nil
}

// stop closes the node. The caller holds mu.
func (t *tailnet) stop() {
	if t.node != nil {
		t.node.server.Close()
		t.node = nil
	}
}

// keep lets a node with no screen run for a little longer. The caller holds mu.
func (t *tailnet) keep() {
	if until := wallTime().Add(requestTime); until.After(t.restAt) {
		t.restAt = until
	}
}

// check stops a node that nothing uses, and repairs one after a pause. The caller holds mu.
func (t *tailnet) check() {
	now := wallTime()
	paused := now.Sub(t.seen) > time.Minute
	t.seen = now
	if t.node == nil {
		return
	}
	if t.clients.count() > 0 {
		t.keep()
	} else if t.need == hidden && now.After(t.restAt) {
		t.stop()
		return
	}
	if paused {
		// Android froze the app, or the phone slept, so the node's connections can be dead. Tailscale
		// looks for this itself, but not on Android.
		conn := t.node.server.Sys().MagicSock.Get()
		conn.Rebind()
		conn.ReSTUN("wake")
	}
}

// wallTime also counts the time a phone sleeps, which Go's usual clock leaves out.
func wallTime() time.Time { return time.Now().Round(0) }

// networkChanged tells a running node to look again. Android has no other way to tell it.
func (t *tailnet) networkChanged() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.node != nil {
		t.node.server.Sys().NetMon.Get().InjectEvent()
	}
}

func (t *tailnet) status(forLogin bool) string {
	t.mu.Lock()
	need, n := t.need, t.node
	t.mu.Unlock()
	if need == off {
		return "off"
	}
	if n == nil {
		return "unavailable"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	st, err := n.client.StatusWithoutPeers(ctx)
	if err != nil {
		return "unavailable"
	}
	uptime := time.Since(n.started)
	if st.BackendState == "Running" {
		n.nextLogin.Store(0)
	}
	if forLogin && st.BackendState == "NeedsLogin" && st.AuthURL == "" && n.beginLogin(uptime) {
		if err := n.client.StartLoginInteractive(ctx); err != nil {
			n.nextLogin.Store(0)
			return "unavailable"
		}
	}
	return backendStatus(st, forLogin, uptime, time.Now())
}

// openLogin polls every 250ms. Allow another tap to recover if no URL ever arrived.
func (n *node) beginLogin(uptime time.Duration) bool {
	next := n.nextLogin.Load()
	return int64(uptime) >= next && n.nextLogin.CompareAndSwap(next, int64(uptime+12*time.Second))
}

func keyExpired(self *ipnstate.PeerStatus, now time.Time) bool {
	return self != nil && self.KeyExpiry != nil && !self.KeyExpiry.IsZero() && !self.KeyExpiry.After(now)
}

func backendStatus(st *ipnstate.Status, forLogin bool, uptime time.Duration, now time.Time) string {
	switch st.BackendState {
	case "NeedsLogin":
		if validLogin(st.AuthURL) {
			if forLogin {
				return st.AuthURL
			}
			return "login"
		}
		if !forLogin && (keyExpired(st.Self, now) || uptime > loginGrace) {
			return "login"
		}
	case "NeedsMachineAuth":
		return "approval"
	case "Running":
		if self := st.Self; self != nil && self.KeyExpiry != nil && self.KeyExpiry.After(now) && !self.KeyExpiry.After(now.Add(14*24*time.Hour)) {
			return "expiring"
		}
		return "connected"
	case "Stopped":
		return "unavailable"
	}
	return "connecting"
}

func validLogin(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Host == "login.tailscale.com" &&
		u.User == nil && strings.HasPrefix(u.Path, "/a/") && len(u.Path) > 3
}

// running waits for a node that is starting. It fails at once when only the owner can go on.
func (n *node) running(ctx context.Context) (*ipnstate.Status, error) {
	for {
		st, err := n.client.Status(ctx)
		if err != nil {
			return nil, err
		}
		switch {
		case st.BackendState == "Running":
			return st, nil
		// A signed-in node also needs login for a moment, but then there is no address to open.
		case st.BackendState == "NeedsLogin" && st.AuthURL != "",
			st.BackendState == "NeedsMachineAuth", st.BackendState == "Stopped":
			return nil, errors.New("Tailscale waits for its owner")
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func main() {}
