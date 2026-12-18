package mesh

import (
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/jung233/t3code/mesh/internal/node"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
)

func TestApprovedPeerHints(t *testing.T) {
	ip := netip.MustParseAddr("100.80.0.4")
	entry := &ipnstate.PeerStatus{
		ID: "node-a", DNSName: "PC.Home.ts.net.",
		TailscaleIPs: []netip.Addr{netip.MustParseAddr("fd7a:115c:a1e0::1"), ip},
	}
	st := &ipnstate.Status{Peer: map[key.NodePublic]*ipnstate.PeerStatus{{}: entry}}
	alias := strings.Repeat("a", 52) + node.PeerSuffix("node-a")
	first, ok := peerFromMap(alias, peerAddress{}, st)
	if !ok || first.Name != "pc.home.ts.net" || first.IP != ip {
		t.Fatal("expected the paired MagicDNS name and IPv4 address", first)
	}
	if got, ok := peerFromMap(first.Name, peerAddress{}, st); !ok || got != first {
		t.Fatal("MagicDNS lookup failed")
	}
	entry.DNSName = ""
	if got, ok := peerFromMap(first.Name, first, st); !ok || got.IP != ip {
		t.Fatal("expected the saved IP of the same peer")
	}
	entry.ID = "another-node"
	entry.DNSName = first.Name + "."
	if _, ok := peerFromMap(first.Name, first, st); ok {
		t.Fatal("reassigned IP and DNS name accepted")
	}
	if _, ok := peerFromMap(alias, first, st); ok {
		t.Fatal("pairing identity changed")
	}
}

func TestProbeExpiryAndPortIsolation(t *testing.T) {
	host := "pc.home.ts.net:9443"
	p := &peerProbe{ip: netip.MustParseAddr("100.80.0.4"), until: time.Now().Add(time.Minute)}
	c := &client{hosts: map[string]bool{host: true}, probes: map[string]*peerProbe{host: p}}
	if c.probedAddress(host) != p.ip || c.probedAddress("pc.home.ts.net").IsValid() {
		t.Fatal("incorrect address scope")
	}
	p.until = time.Now().Add(-time.Second)
	if c.probedAddress(host).IsValid() {
		t.Fatal("expired probe reused")
	}
}
