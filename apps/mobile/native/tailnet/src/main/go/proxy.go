package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/tsaddr"
)

// clients are the app's open connections to the proxy.
type clients struct {
	*net.TCPListener
	allowed func(*net.TCPConn) bool

	mu   sync.Mutex
	open map[*clientConn]struct{}
}

// clientConn keeps the TCP connection's half-close, which SOCKS needs.
type clientConn struct {
	*net.TCPConn
	owner *clients
}

func (c *clients) Accept() (net.Conn, error) {
	for {
		conn, err := c.AcceptTCP()
		if errors.Is(err, net.ErrClosed) {
			return nil, err
		}
		if err != nil {
			// The app ran out of files for a moment. An error here would end the proxy for good.
			time.Sleep(100 * time.Millisecond)
			continue
		}
		if !c.allowed(conn) {
			conn.Close()
			continue
		}
		client := &clientConn{conn, c}
		c.mu.Lock()
		if c.open == nil {
			c.open = make(map[*clientConn]struct{})
		}
		c.open[client] = struct{}{}
		c.mu.Unlock()
		return client, nil
	}
}

func (c *clientConn) Close() error {
	c.owner.mu.Lock()
	delete(c.owner.open, c)
	c.owner.mu.Unlock()
	return c.TCPConn.Close()
}

func (c *clients) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.open)
}

func (c *clients) closeAll() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for client := range c.open {
		client.TCPConn.Close()
	}
}

// peerAddress finds one of the owner's own machines by its Tailscale name or address. It asks the
// current network map and never DNS, whose answer could be anyone's.
func peerAddress(st *ipnstate.Status, host string) (netip.Addr, bool) {
	owned := func(p *ipnstate.PeerStatus) bool {
		return p != nil && !p.Expired && p.UserID > 0 && p.AltSharerUserID == 0 &&
			(p.Tags == nil || p.Tags.Len() == 0) &&
			(p.KeyExpiry == nil || p.KeyExpiry.IsZero() || p.KeyExpiry.After(time.Now()))
	}
	if !owned(st.Self) {
		return netip.Addr{}, false
	}
	wanted, err := netip.ParseAddr(host)
	named := err != nil
	for _, p := range st.Peer {
		if !owned(p) || !p.Online || p.UserID != st.Self.UserID || p.ID == st.Self.ID ||
			(named && !strings.EqualFold(p.DNSName, host+".")) {
			continue
		}
		for _, ip := range p.TailscaleIPs {
			if tsaddr.IsTailscaleIP(ip) && (named || ip == wanted) {
				return ip, true
			}
		}
	}
	return netip.Addr{}, false
}

// dial connects the app to a T3 server on one of the owner's machines.
func (t *tailnet) dial(_ context.Context, network, address string) (net.Conn, error) {
	address = strings.ToLower(address)
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	if network != "tcp" {
		return nil, errors.New("only TCP goes through Tailscale")
	}
	t.mu.Lock()
	n, err := t.start()
	t.mu.Unlock()
	if err != nil {
		return nil, err
	}
	// One limit for all steps through Tailscale, so that the app soon goes on another way. The SOCKS
	// server's own limit is too short for a node that has to start first.
	limit := time.Now().Add(5 * time.Second)
	if starting := n.started.Add(10 * time.Second); starting.After(limit) {
		limit = starting
	}
	ctx, cancel := context.WithDeadline(context.Background(), limit)
	defer cancel()
	if st, err := n.running(ctx); err == nil {
		if ip, ok := peerAddress(st, host); ok {
			target := net.JoinHostPort(ip.String(), port)
			if n.isT3(ctx, address, target) {
				return n.server.Dial(ctx, "tcp", target)
			}
		}
	}
	// Other people's *.ts.net names, and pages the owner publishes with Funnel, are on the internet.
	// An address is not: outside Tailscale the same one can be a stranger's.
	if !strings.HasSuffix(host, ".ts.net") {
		return nil, errRefused
	}
	internet := net.Dialer{Timeout: 5 * time.Second, Control: outsideTailscale}
	return internet.Dial("tcp", address)
}

var errRefused = errors.New("no T3 server at this Tailscale address")

// outsideTailscale stops a name that leads back to the owner's machines. It does when the phone also
// has the Tailscale app, whose DNS knows them.
func outsideTailscale(_, address string, _ syscall.RawConn) error {
	if to, err := netip.ParseAddrPort(address); err != nil || tsaddr.IsTailscaleIP(to.Addr()) {
		return errRefused
	}
	return nil
}

// answer is what an address said when it was asked for a T3 server.
type answer struct {
	t3    bool
	until time.Time
}

// isT3 lets the app and its web pages reach T3 servers, and nothing else that the owner's machines
// serve. A T3 server can use any port, so ask the address itself.
func (n *node) isT3(ctx context.Context, address, target string) bool {
	if last, found := n.answers.Load(address); found {
		if last := last.(answer); time.Now().Before(last.until) {
			return last.t3
		}
	}
	client := http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return n.server.Dial(ctx, network, target)
			},
			// Tailscale already proved which machine answers. The app still checks the certificate.
			TLSClientConfig:   &tls.Config{InsecureSkipVerify: true},
			DisableKeepAlives: true,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	// Addresses have no certificate. Names usually do.
	schemes := []string{"https", "http"}
	if address == target {
		schemes = []string{"http", "https"}
	}
	for _, scheme := range schemes {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, scheme+"://"+address+"/.well-known/t3/environment", nil)
		if err != nil {
			return false
		}
		response, err := client.Do(request)
		if err != nil {
			continue
		}
		body, err := io.ReadAll(io.LimitReader(response.Body, 1<<16))
		response.Body.Close()
		if err != nil {
			continue
		}
		var environment struct {
			ID string `json:"environmentId"`
		}
		if json.Unmarshal(body, &environment) == nil && environment.ID != "" {
			n.answers.Store(address, answer{true, time.Now().Add(time.Hour)})
			return true
		}
		// These say nothing about the site: a redirect, often to TLS on the same port, the 400 of a TLS
		// port to plain HTTP, and the 502 of a proxy while its T3 server starts.
		if response.StatusCode/100 == 3 || response.StatusCode == http.StatusBadRequest || response.StatusCode >= 500 {
			continue
		}
		n.answers.Store(address, answer{false, time.Now().Add(time.Minute)})
		return false
	}
	return false
}
