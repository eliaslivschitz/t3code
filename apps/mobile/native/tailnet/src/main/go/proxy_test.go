package main

import (
	"net/netip"
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
	"tailscale.com/types/views"
)

func TestPeerAddress(t *testing.T) {
	const name = "legion.example.ts.net"
	ip4, ip6 := netip.MustParseAddr("100.80.0.45"), netip.MustParseAddr("fd7a:115c:a1e0::2d")
	peer := ipnstate.PeerStatus{
		ID: "legion", DNSName: name + ".", UserID: 17, Online: true, TailscaleIPs: []netip.Addr{ip4, ip6},
	}
	self := ipnstate.PeerStatus{ID: "phone", UserID: 17}
	st := &ipnstate.Status{Self: &self, Peer: map[key.NodePublic]*ipnstate.PeerStatus{{}: &peer}}
	for host, want := range map[string]netip.Addr{
		name: ip4, "LEGION.example.ts.net": ip4, "100.80.0.45": ip4, "fd7a:115c:a1e0::2d": ip6,
	} {
		if got, ok := peerAddress(st, host); !ok || got != want {
			t.Errorf("%s led to %v, %v", host, got, ok)
		}
	}
	for _, host := range []string{"legion.other.ts.net", "legion", "100.80.0.46", "100.80.0.45."} {
		if got, ok := peerAddress(st, host); ok {
			t.Errorf("%s led to %v", host, got)
		}
	}
	tags := views.SliceOf([]string{"tag:other"})
	past := time.Unix(1, 0)
	validPeer, validSelf := peer, self
	for reason, change := range map[string]func(){
		"another owner":           func() { peer.UserID++ },
		"a shared machine":        func() { peer.AltSharerUserID = 40 },
		"a tagged machine":        func() { peer.Tags = &tags },
		"an expired machine":      func() { peer.KeyExpiry = &past },
		"an offline machine":      func() { peer.Online = false },
		"this phone":              func() { peer.ID = self.ID },
		"an address of a network": func() { peer.TailscaleIPs = []netip.Addr{netip.MustParseAddr("192.168.1.4")} },
		"a tagged phone":          func() { self.Tags = &tags },
	} {
		peer, self = validPeer, validSelf
		change()
		for _, host := range []string{name, peer.TailscaleIPs[0].String()} {
			if got, ok := peerAddress(st, host); ok {
				t.Errorf("%s led to %v through %s", host, got, reason)
			}
		}
	}
}
