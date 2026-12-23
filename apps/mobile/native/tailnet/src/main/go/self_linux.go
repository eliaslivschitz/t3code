package main

import (
	"net"
	"net/netip"
	"os"
	"strconv"

	"golang.org/x/sys/unix"
)

// fromThisProcess reports whether this process opened the connection. Every app on the phone can
// reach 127.0.0.1, and web views cannot send a password to a SOCKS proxy. Android hides who owns a
// connection, so look for its other end among this process's own sockets.
func fromThisProcess(conn *net.TCPConn) bool {
	client, server := tcpAddress(conn.RemoteAddr()), tcpAddress(conn.LocalAddr())
	folder, err := os.Open("/proc/self/fd")
	if err != nil {
		return false
	}
	defer folder.Close()
	files, _ := folder.Readdirnames(-1)
	for _, file := range files {
		fd, err := strconv.Atoi(file)
		if err != nil {
			continue
		}
		local, err := unix.Getsockname(fd)
		if err != nil || socketAddress(local) != client {
			continue
		}
		if peer, err := unix.Getpeername(fd); err == nil && socketAddress(peer) == server {
			return true
		}
	}
	return false
}

func tcpAddress(address net.Addr) netip.AddrPort {
	at := address.(*net.TCPAddr).AddrPort()
	return netip.AddrPortFrom(at.Addr().Unmap(), at.Port())
}

// socketAddress unmaps, because Java opens IPv6 sockets for IPv4 addresses.
func socketAddress(address unix.Sockaddr) netip.AddrPort {
	switch at := address.(type) {
	case *unix.SockaddrInet4:
		return netip.AddrPortFrom(netip.AddrFrom4(at.Addr), uint16(at.Port))
	case *unix.SockaddrInet6:
		return netip.AddrPortFrom(netip.AddrFrom16(at.Addr).Unmap(), uint16(at.Port))
	}
	return netip.AddrPort{}
}
