package mesh

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"

	"github.com/jung233/t3code/mesh/internal/node"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
)

type peerAddress struct {
	ID   string
	Name string
	IP   netip.Addr
}

func peerStateKey(address string) ipn.StateKey {
	return ipn.StateKey(fmt.Sprintf("t3code-mobile-peer-%x", sha256.Sum256([]byte(address))))
}

// The app's encrypted node store keeps a last-known address per approved host and port.
func (c *client) savedPeer(address string) peerAddress {
	var saved peerAddress
	if data, err := c.server.Store.ReadState(peerStateKey(address)); err == nil {
		if json.Unmarshal(data, &saved) == nil && saved.ID != "" && saved.IP.IsValid() {
			return saved
		}
	}
	return peerAddress{}
}

func (c *client) rememberPeer(address string, peer peerAddress) {
	if data, err := json.Marshal(peer); err == nil {
		_ = c.server.Store.WriteState(peerStateKey(address), data)
	}
}

func matchesPeer(host, id string, saved peerAddress) bool {
	if id == "" || (saved.ID != "" && id != saved.ID) {
		return false
	}
	return !node.Pinned(host) || strings.HasSuffix(host, node.PeerSuffix(id))
}

// Resolve MagicDNS in the node's own network map. The QR key remains the TLS identity.
func peerFromMap(host string, saved peerAddress, status *ipnstate.Status) (peerAddress, bool) {
	name := host
	pinned := node.Pinned(host)
	if pinned {
		name = saved.Name
	}
	var renamed peerAddress
	for _, p := range status.Peer {
		if len(p.TailscaleIPs) == 0 || !matchesPeer(host, string(p.ID), saved) {
			continue
		}
		peer := peerAddress{
			ID:   string(p.ID),
			Name: strings.ToLower(strings.TrimSuffix(p.DNSName, ".")),
			IP:   p.TailscaleIPs[0],
		}
		// The system desktop listener binds the node's IPv4 address.
		for _, ip := range p.TailscaleIPs {
			if ip.Is4() {
				peer.IP = ip
				break
			}
		}
		if name != "" && strings.EqualFold(peer.Name, name) {
			return peer, true
		}
		if pinned || (saved.ID == peer.ID && saved.IP == peer.IP) {
			if peer.Name == "" {
				peer.Name = saved.Name
			}
			renamed = peer
		}
	}
	return renamed, renamed.IP.IsValid()
}

func (c *client) resolvePeer(ctx context.Context, host string, saved peerAddress) (peerAddress, error) {
	lc, err := c.server.LocalClient()
	if err != nil {
		return peerAddress{}, err
	}
	if status, err := lc.Status(ctx); err == nil {
		if peer, ok := peerFromMap(host, saved, status); ok {
			return peer, nil
		}
	}
	if saved.IP.IsValid() && saved.ID != "" {
		who, err := lc.WhoIs(ctx, net.JoinHostPort(saved.IP.String(), "443"))
		if err == nil && who != nil && who.Node != nil && matchesPeer(host, string(who.Node.StableID), saved) {
			return saved, nil
		}
	}
	return peerAddress{}, errors.New("host is outside this tailnet")
}
