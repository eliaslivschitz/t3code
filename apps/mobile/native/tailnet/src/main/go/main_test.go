package main

import (
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
)

func TestBackendStatusNeedsLogin(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	past := now.Add(-time.Minute)
	future := now.Add(time.Hour)
	authURL := "https://login.tailscale.com/a/abc123"

	tests := []struct {
		name     string
		st       ipnstate.Status
		forLogin bool
		uptime   time.Duration
		want     string
	}{
		{
			name:   "valid auth url for UI",
			st:     ipnstate.Status{BackendState: "NeedsLogin", AuthURL: authURL},
			uptime: time.Second,
			want:   "login",
		},
		{
			name:     "valid auth url for login launch",
			st:       ipnstate.Status{BackendState: "NeedsLogin", AuthURL: authURL},
			forLogin: true,
			uptime:   time.Second,
			want:     authURL,
		},
		{
			name:   "empty auth url during startup grace stays connecting",
			st:     ipnstate.Status{BackendState: "NeedsLogin", Self: &ipnstate.PeerStatus{KeyExpiry: &future}},
			uptime: 2 * time.Second,
			want:   "connecting",
		},
		{
			name:   "empty auth url with expired key prompts login",
			st:     ipnstate.Status{BackendState: "NeedsLogin", Self: &ipnstate.PeerStatus{KeyExpiry: &past}},
			uptime: time.Second,
			want:   "login",
		},
		{
			name:   "empty auth url after startup grace prompts login",
			st:     ipnstate.Status{BackendState: "NeedsLogin"},
			uptime: loginGrace + time.Second,
			want:   "login",
		},
		{
			name:     "empty auth url keeps waiting while openLogin requests interactive URL",
			st:       ipnstate.Status{BackendState: "NeedsLogin", Self: &ipnstate.PeerStatus{KeyExpiry: &past}},
			forLogin: true,
			uptime:   loginGrace + time.Second,
			want:     "connecting",
		},
		{
			name: "running stays connected",
			st:   ipnstate.Status{BackendState: "Running"},
			want: "connected",
		},
		{
			name: "needs machine auth reports approval",
			st:   ipnstate.Status{BackendState: "NeedsMachineAuth"},
			want: "approval",
		},
		{
			name: "stopped reports unavailable",
			st:   ipnstate.Status{BackendState: "Stopped"},
			want: "unavailable",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := backendStatus(&tc.st, tc.forLogin, tc.uptime, now); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}
