package mesh

import (
	"context"
	"net"
	"net/netip"
	"time"

	"tailscale.com/tailcfg"
)

// Share discovery across descriptor, ticket and WebSocket requests for one approved route.
type peerProbe struct {
	done  chan struct{}
	ip    netip.Addr
	until time.Time
}

// Caller holds mu. A network change removes pending and completed probes.
func (c *client) probedAddress(address string) netip.Addr {
	if p := c.probes[address]; p != nil && c.hosts[address] && time.Now().Before(p.until) {
		return p.ip
	}
	return netip.Addr{}
}

// Probe reports reachability through the embedded node, including a usable relay path.
func Probe(address string) string {
	mu.Lock()
	c := current
	mu.Unlock()
	if c == nil {
		return "waiting"
	}
	return c.probe(address)
}

func (c *client) probe(address string) string {
	mu.Lock()
	switch {
	case current != c:
		mu.Unlock()
		return "waiting"
	case !c.hosts[address] || !approvedAddress(address):
		mu.Unlock()
		return "denied"
	case c.status.Phase == "login":
		mu.Unlock()
		return "login"
	case c.status.Phase != "online":
		mu.Unlock()
		return "waiting"
	case c.probedAddress(address).IsValid():
		mu.Unlock()
		return "ready"
	}
	if c.probes == nil {
		c.probes = make(map[string]*peerProbe)
	}
	if p := c.probes[address]; p != nil && p.until.IsZero() {
		mu.Unlock()
		select {
		case <-p.done:
		case <-c.ctx.Done():
			return "waiting"
		}
		mu.Lock()
		ready := current == c && c.probes[address] == p && c.probedAddress(address).IsValid()
		mu.Unlock()
		if ready {
			return "ready"
		}
		return "waiting"
	}
	p := &peerProbe{done: make(chan struct{})}
	c.probes[address] = p
	mu.Unlock()

	host := address
	if name, _, err := net.SplitHostPort(address); err == nil {
		host = name
	}
	ctx, cancel := context.WithTimeout(c.ctx, 2*time.Second)
	defer cancel()
	saved := c.savedPeer(address)
	peer, err := c.resolvePeer(ctx, host, saved)
	reachable := false
	if err == nil {
		if lc, err := c.server.LocalClient(); err == nil {
			reply, err := lc.Ping(ctx, peer.IP, tailcfg.PingDisco)
			reachable = err == nil && reply != nil && reply.Err == ""
		}
	}
	if reachable && peer != saved {
		c.rememberPeer(address, peer)
	}
	mu.Lock()
	defer mu.Unlock()
	defer close(p.done)
	if current != c || c.probes[address] != p || !c.hosts[address] {
		return "waiting"
	}
	if !reachable {
		delete(c.probes, address)
		return "waiting"
	}
	p.ip = peer.IP
	p.until = time.Now().Add(2 * time.Second)
	return "ready"
}
