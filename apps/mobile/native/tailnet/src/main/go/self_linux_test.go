package main

import (
	"io"
	"net"
	"os"
	"os/exec"
	"testing"
	"time"
)

func TestOnlyThisProcessReachesTheProxy(t *testing.T) {
	// The test starts itself again to be another app on the phone.
	if address := os.Getenv("T3_PROXY"); address != "" {
		conn, err := net.Dial("tcp", address)
		if err != nil {
			t.Fatal(err)
		}
		conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		if n, err := io.Copy(io.Discard, conn); n != 0 || err != nil {
			t.Fatalf("another process read %d bytes, %v", n, err)
		}
		return
	}
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	proxy := &clients{TCPListener: listener, allowed: fromThisProcess}
	accepted := make(chan net.Conn)
	go func() {
		for {
			conn, err := proxy.Accept()
			if err != nil {
				return
			}
			accepted <- conn
		}
	}()

	other := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^"+t.Name()+"$")
	other.Env = append(os.Environ(), "T3_PROXY="+listener.Addr().String())
	if out, err := other.CombinedOutput(); err != nil {
		t.Fatalf("the proxy did not refuse another process: %v\n%s", err, out)
	}

	conn, err := net.Dial("tcp", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got, want := (<-accepted).RemoteAddr().String(), conn.LocalAddr().String(); got != want {
		t.Fatalf("accepted %s, not %s", got, want)
	}
	proxy.closeAll()
	if _, err := conn.Read(make([]byte, 1)); err != io.EOF {
		t.Fatalf("a connection outlived Tailscale: %v", err)
	}
}
