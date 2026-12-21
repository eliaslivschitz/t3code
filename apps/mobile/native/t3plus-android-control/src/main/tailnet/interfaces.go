package main

import (
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"sync/atomic"

	"tailscale.com/net/netmon"
)

type link struct {
	Name                                  string
	Index, MTU                            int
	Up, Loopback, Multicast, PointToPoint bool
	Addresses                             []string
}
type network struct {
	DefaultRoute string
	Links        []link
}

var interfaces atomic.Pointer[[]netmon.Interface]

func systemInterfaces() ([]netmon.Interface, error) {
	if list := interfaces.Load(); list != nil {
		return *list, nil
	}
	return nil, errors.New("Android network snapshot unavailable")
}

func parseNetwork(data string) (string, []netmon.Interface, error) {
	var n network
	if err := json.Unmarshal([]byte(data), &n); err != nil {
		return "", nil, err
	}
	list := make([]netmon.Interface, 0, len(n.Links))
	for _, l := range n.Links {
		dev := &net.Interface{Name: l.Name, Index: l.Index, MTU: l.MTU}
		if l.Up {
			dev.Flags |= net.FlagUp | net.FlagRunning
		}
		if l.Loopback {
			dev.Flags |= net.FlagLoopback
		}
		if l.Multicast {
			dev.Flags |= net.FlagMulticast
		}
		if l.PointToPoint {
			dev.Flags |= net.FlagPointToPoint
		}
		// nil AltAddrs calls net.Interface.Addrs via Android's restricted netlink.
		addrs := make([]net.Addr, 0, len(l.Addresses))
		for _, cidr := range l.Addresses {
			prefix, err := netip.ParsePrefix(cidr)
			if err != nil {
				return "", nil, err
			}
			ip := prefix.Addr()
			addrs = append(addrs, &net.IPNet{IP: ip.AsSlice(), Mask: net.CIDRMask(prefix.Bits(), ip.BitLen())})
		}
		list = append(list, netmon.Interface{Interface: dev, AltAddrs: addrs})
	}
	return n.DefaultRoute, list, nil
}
