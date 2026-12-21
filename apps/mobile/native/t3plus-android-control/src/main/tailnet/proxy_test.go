package main

import (
	"context"
	"io"
	"net"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
	"tailscale.com/types/views"
)

func TestHostAddress(t *testing.T) {
	const host = "t3host-tablet.example.ts.net"
	ip := netip.MustParseAddr("100.80.0.45")
	peer := ipnstate.PeerStatus{ID: "tablet", DNSName: host + ".", UserID: 17, Online: true, TailscaleIPs: []netip.Addr{ip}}
	st := &ipnstate.Status{
		Self:           &ipnstate.PeerStatus{ID: "phone", UserID: 17},
		CurrentTailnet: &ipnstate.TailnetStatus{MagicDNSEnabled: true, MagicDNSSuffix: "example.ts.net"},
		Peer:           map[key.NodePublic]*ipnstate.PeerStatus{{}: &peer},
	}
	if got, ok := hostAddress(st, host); !ok || got != ip {
		t.Fatal("same owner's tablet was not resolved")
	}
	tags := views.SliceOf([]string{"tag:other"})
	past := time.Unix(1, 0)
	valid := peer
	for reason, change := range map[string]func(){
		"different owner":     func() { peer.UserID++ },
		"shared":              func() { peer.AltSharerUserID = 40 },
		"tagged":              func() { peer.Tags = &tags },
		"expired":             func() { peer.KeyExpiry = &past },
		"offline":             func() { peer.Online = false },
		"self":                func() { peer.ID = st.Self.ID },
		"non-tailnet address": func() { peer.TailscaleIPs = []netip.Addr{netip.MustParseAddr("127.0.0.1")} },
	} {
		peer = valid
		change()
		if _, ok := hostAddress(st, host); ok {
			t.Errorf("routed %s", reason)
		}
	}
	peer = valid
	for _, name := range []string{"t3host-tablet.other.ts.net", "files.example.ts.net"} {
		peer.DNSName = name + "."
		if _, ok := hostAddress(st, name); ok {
			t.Errorf("routed %s", name)
		}
	}
}

func TestConnectIsPrivateAndClosesOpenStreams(t *testing.T) {
	token := strings.Repeat("x", 36)
	const target = "t3host-tablet.example.ts.net:443"
	h := tunnel{token: token, dial: func(context.Context, string) (net.Conn, error) {
		t.Fatal("unauthorized request reached the network")
		return nil, nil
	}}
	for _, tc := range []struct{ method, host, auth string }{
		{"GET", "https://" + target, token},
		{"CONNECT", target, ""},
		{"CONNECT", target, "other"},
		{"CONNECT", "t3host-tablet.example.ts.net:80", token},
		{"CONNECT", "localhost:443", token},
	} {
		req := httptest.NewRequest(tc.method, tc.host, nil)
		req.Header.Set("Proxy-Authorization", "Bearer "+tc.auth)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != 403 {
			t.Fatalf("%s %s was not refused", tc.method, tc.host)
		}
	}
	peer, client := net.Pipe()
	defer peer.Close()
	h.dial = func(ctx context.Context, host string) (net.Conn, error) {
		if host != "t3host-tablet.example.ts.net" {
			t.Errorf("unexpected host %q", host)
		}
		return client, nil
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	s := httptest.NewUnstartedServer(h)
	s.Config.BaseContext = func(net.Listener) context.Context { return ctx }
	s.Start()
	defer s.Close()
	c, err := net.Dial("tcp", s.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	deadline, _ := t.Deadline()
	c.SetDeadline(deadline)
	peer.SetDeadline(deadline)
	if _, err = io.WriteString(c, "CONNECT "+target+" HTTP/1.1\r\nHost: "+target+"\r\nProxy-Authorization: Bearer "+token+"\r\n\r\nhello"); err != nil {
		t.Fatal(err)
	}
	read := func(r io.Reader, want string) {
		t.Helper()
		b := make([]byte, len(want))
		if _, err := io.ReadFull(r, b); err != nil || string(b) != want {
			t.Fatalf("got %q: %v", b, err)
		}
	}
	read(c, "HTTP/1.1 200 Connection Established\r\n\r\n")
	read(peer, "hello")
	if _, err := io.WriteString(peer, "reply"); err != nil {
		t.Fatal(err)
	}
	read(c, "reply")
	cancel()
	if _, err := c.Read(make([]byte, 1)); err != io.EOF {
		t.Fatalf("connection survived disconnect: %v", err)
	}
}
