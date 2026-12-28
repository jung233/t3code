package mesh

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/jung233/t3code/mesh/internal/node"
	"tailscale.com/tsnet"
)

func TestFirstAuthenticatedRoute(t *testing.T) {
	const host = "desktop.lab.ts.net"
	const ip = "192.168.1.20"
	for _, winner := range []string{"local", "tunnel", "refused", "offline"} {
		t.Run(winner, func(t *testing.T) {
			start := make(chan struct{})
			other := make(chan struct{})
			local := func(ctx context.Context, target, addr string) (net.Conn, error) {
				if target != host || addr != ip {
					t.Error("destination mismatch")
				}
				close(start)
				select {
				case <-other:
				case <-ctx.Done():
					return nil, ctx.Err()
				}
				if winner == "tunnel" {
					<-ctx.Done()
					return nil, ctx.Err()
				}
				if winner != "local" {
					return nil, errRefused
				}
				a, b := net.Pipe()
				b.Close()
				return a, nil
			}
			tunnel := func(ctx context.Context, _ string) reachability {
				close(other)
				select {
				case <-start:
				case <-ctx.Done():
					return reachability{}
				}
				if winner == "local" {
					<-ctx.Done()
					return reachability{}
				}
				if winner == "offline" {
					return reachability{}
				}
				return reachability{ip: netip.MustParseAddr("100.80.0.2")}
			}
			result := raceRoutes(t.Context(), host, []string{ip}, local, tunnel)
			if result.local != (winner == "local") || result.ip.IsValid() != (winner != "offline") {
				t.Fatalf("wrong winner: %+v", result)
			}
		})
	}
}

func TestRememberRefusalUntilAllowed(t *testing.T) {
	store, err := node.OpenSystemStore(t.TempDir(), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	host, _, err := node.PrivateIdentity(store, "desktop")
	if err != nil {
		t.Fatal(err)
	}
	const ip = "192.168.1.20"
	info := node.LANInvite{Addresses: []string{ip}, Pin: host, Token: strings.Repeat("d", 64)}
	if !validInvite(host, info) {
		t.Fatal("valid invite")
	}
	for _, bad := range []string{"127.0.0.1", "::1", "100.64.0.1", "203.0.113.4", "169.254.1.1", "192.168.01.20"} {
		forged := info
		forged.Addresses = []string{bad}
		if validInvite(host, forged) {
			t.Fatalf("untrusted candidate %s", bad)
		}
	}
	setLocalSubnets([]string{"192.168.1.2/24"})
	defer setLocalSubnets(nil)
	if setLocalSubnets([]string{"192.168.1.2/24"}) || !localSource(ip).IsValid() || localSource("10.0.0.9").IsValid() || localSource("192.168.1.2").IsValid() {
		t.Fatal("interface selection")
	}
	c := &client{server: &tsnet.Server{Store: store}, ctx: t.Context(), hosts: map[string]bool{host: true}, probes: map[string]*peerProbe{}}
	mu.Lock()
	previous := current
	current = c
	p := c.pairLocked(host)
	p.LANInvite = info
	c.lan.routes[host] = lanRoute{"local", ip, 3}
	c.probes[host] = &peerProbe{ip: netip.MustParseAddr(ip), until: time.Now().Add(time.Minute), local: true}
	mu.Unlock()
	defer func() { mu.Lock(); current = previous; mu.Unlock() }()
	if Probe(host) != "local" {
		t.Fatal("expected cached local selection")
	}
	c.refused(host, ip, info)
	if Probe(host) != "waiting" || c.selected(host).IP != "" {
		t.Fatal("refusal kept a dead route")
	}
	c.lan = lanCache{}
	var state routeState
	raw := RouteInfo(host)
	if strings.Contains(raw, info.Token) || json.Unmarshal([]byte(raw), &state) != nil || len(state.Addresses) != 1 || !state.Addresses[0].Refused {
		t.Fatal("refusal was not persisted or credential exposed")
	}
	if err := AllowLAN(host, ip); err != nil {
		t.Fatal(err)
	}
	c.lan = lanCache{}
	if c.pairLocked(host).Refused[ip] {
		t.Fatal("manual release was not saved")
	}
	c.lan.routes[host] = lanRoute{"tunnel", "100.80.0.2", 22}
	c.networkChangedLocked()
	if c.selected(host).IP != "" {
		t.Fatal("stale route after interface change")
	}
}
