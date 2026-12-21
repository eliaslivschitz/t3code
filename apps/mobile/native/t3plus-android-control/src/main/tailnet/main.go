package main

import (
	"context"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/tsnet"
)

type node struct {
	server *tsnet.Server
	client *local.Client
	proxy  *http.Server
	cancel context.CancelFunc
}

// All lifecycle calls come from the Android client's serialized worker.
var active *node

func start(dir, token string) int {
	stop()
	log.SetOutput(io.Discard)
	discard := func(string, ...any) {}
	s := &tsnet.Server{Dir: dir, Hostname: "t3plus-android", Logf: discard, UserLogf: discard}
	client, err := s.LocalClient()
	if err != nil {
		s.Close()
		return 0
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		s.Close()
		return 0
	}
	ctx, cancel := context.WithCancel(context.Background())
	n := &node{server: s, client: client, cancel: cancel}
	n.proxy = &http.Server{
		BaseContext:       func(net.Listener) context.Context { return ctx },
		Handler:           tunnel{token: token, dial: n.dial},
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       5 * time.Second,
		MaxHeaderBytes:    4096,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	active = n
	go n.proxy.Serve(listener)
	return listener.Addr().(*net.TCPAddr).Port
}

func stop() {
	if n := active; n != nil {
		active = nil
		n.cancel()
		n.proxy.Close()
		n.server.Close()
	}
}

func validLogin(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Host == "login.tailscale.com" &&
		u.User == nil && strings.HasPrefix(u.Path, "/a/") && len(u.Path) > 3
}

func status(forLogin bool) string {
	if active == nil {
		return "off"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	st, err := active.client.StatusWithoutPeers(ctx)
	if err != nil {
		return "unavailable"
	}
	switch st.BackendState {
	case "NeedsLogin":
		if validLogin(st.AuthURL) {
			if forLogin {
				return st.AuthURL
			}
			return "login"
		}
	case "NeedsMachineAuth":
		return "approval"
	case "Running":
		if st.CurrentTailnet == nil || !st.CurrentTailnet.MagicDNSEnabled {
			return "dns"
		}
		return "connected"
	case "Stopped":
		return "unavailable"
	}
	return "connecting"
}

func main() {}
