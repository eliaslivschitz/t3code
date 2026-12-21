package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/tsaddr"
)

// T3 Host checks ownership again on ingress. Resolve the exact MagicDNS name
// against the current netmap and dial that IP, never a system DNS result.
func hostAddress(st *ipnstate.Status, host string) (netip.Addr, bool) {
	owned := func(p *ipnstate.PeerStatus) bool {
		return p != nil && !p.Expired && p.UserID > 0 && p.AltSharerUserID == 0 &&
			(p.Tags == nil || p.Tags.Len() == 0) &&
			(p.KeyExpiry == nil || p.KeyExpiry.IsZero() || p.KeyExpiry.After(time.Now()))
	}
	label, suffix, ok := strings.Cut(host, ".")
	if !ok || !strings.HasPrefix(label, "t3host-") || !owned(st.Self) ||
		st.CurrentTailnet == nil || !st.CurrentTailnet.MagicDNSEnabled ||
		suffix == "" || suffix != st.CurrentTailnet.MagicDNSSuffix {
		return netip.Addr{}, false
	}
	for _, p := range st.Peer {
		if !owned(p) || !p.Online || p.DNSName != host+"." || p.UserID != st.Self.UserID || p.ID == st.Self.ID {
			continue
		}
		for _, ip := range p.TailscaleIPs {
			if tsaddr.IsTailscaleIP(ip) {
				return ip, true
			}
		}
	}
	return netip.Addr{}, false
}

type tunnel struct {
	token string
	dial  func(context.Context, string) (net.Conn, error)
}

func (t tunnel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	host, port, err := net.SplitHostPort(r.Host)
	if err != nil || port != "443" || r.Method != http.MethodConnect || r.RequestURI != r.Host ||
		!strings.HasPrefix(host, "t3host-") || !strings.HasSuffix(host, ".ts.net") ||
		len(t.token) < 32 || subtle.ConstantTimeCompare([]byte(r.Header.Get("Proxy-Authorization")), []byte("Bearer "+t.token)) != 1 {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	peer, err := t.dial(ctx, host)
	cancel()
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	defer peer.Close()
	conn, rw, err := http.NewResponseController(w).Hijack()
	if err != nil {
		return
	}
	defer conn.Close()
	// Shutdown does not close hijacked sockets. A disconnect must end live WebSockets too.
	stop := context.AfterFunc(r.Context(), func() { conn.Close(); peer.Close() })
	defer stop()
	if _, err := io.WriteString(conn, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		io.Copy(peer, rw.Reader)
		peer.Close()
	}()
	io.Copy(conn, peer)
	conn.Close()
	peer.Close()
	<-done
}

func (n *node) dial(ctx context.Context, host string) (net.Conn, error) {
	st, err := n.client.Status(ctx)
	if err != nil {
		return nil, err
	}
	ip, ok := hostAddress(st, host)
	if !ok || st.BackendState != "Running" {
		return nil, errors.New("T3 Host unavailable")
	}
	return n.server.Dial(ctx, "tcp", net.JoinHostPort(ip.String(), "443"))
}
