package mesh

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"time"

	"tailscale.com/tailcfg"
)

// Concurrent requests for one approved origin share one race.
type peerProbe struct {
	done  chan struct{}
	ip    netip.Addr
	until time.Time
	local bool
}

func (c *client) probedAddress(address string) netip.Addr {
	if p := c.probes[address]; p != nil && c.hosts[address] && time.Now().Before(p.until) {
		return p.ip
	}
	return netip.Addr{}
}

func Probe(address string) string {
	mu.Lock()
	c := current
	mu.Unlock()
	if c == nil {
		return "waiting"
	}
	return c.probe(address)
}

type reachability struct {
	ip      netip.Addr
	local   bool
	latency int64
}

func (c *client) checkTunnel(ctx context.Context, address string) reachability {
	select {
	case <-c.ready:
	case <-ctx.Done():
		return reachability{}
	}
	mu.Lock()
	online := current == c && c.status.Phase == "online" && c.hosts[address]
	mu.Unlock()
	if !online {
		return reachability{}
	}
	host := address
	if name, _, err := net.SplitHostPort(address); err == nil {
		host = name
	}
	saved := c.savedPeer(address)
	peer, err := c.resolvePeer(ctx, host, saved)
	if err != nil {
		return reachability{}
	}
	lc, err := c.server.LocalClient()
	if err != nil {
		return reachability{}
	}
	start := time.Now()
	reply, err := lc.Ping(ctx, peer.IP, tailcfg.PingDisco)
	if err != nil || reply == nil || reply.Err != "" {
		return reachability{}
	}
	result := reachability{ip: peer.IP, latency: max(1, time.Since(start).Milliseconds())}
	if peer != saved {
		c.rememberPeer(address, peer)
	}
	go c.discover(address, peer)
	return result
}

func (c *client) race(address string, candidates []string) reachability {
	return raceRoutes(c.ctx, address, candidates, c.connectLocal, c.checkTunnel)
}

func raceRoutes(parent context.Context, address string, candidates []string,
	local func(context.Context, string, string) (net.Conn, error),
	tunnel func(context.Context, string) reachability) reachability {
	ctx, cancel := context.WithTimeout(parent, 2*time.Second)
	defer cancel()
	replies := make(chan reachability, len(candidates)+1)
	for _, ip := range candidates {
		go func() {
			start := time.Now()
			conn, err := local(ctx, address, ip)
			if err != nil {
				replies <- reachability{}
				return
			}
			conn.Close()
			replies <- reachability{ip: netip.MustParseAddr(ip), local: true, latency: max(1, time.Since(start).Milliseconds())}
		}()
	}
	go func() { replies <- tunnel(ctx, address) }()
	for i := 0; i <= len(candidates); i++ {
		select {
		case result := <-replies:
			if result.ip.IsValid() {
				return result
			}
		case <-ctx.Done():
			return reachability{}
		}
	}
	return reachability{}
}

func (c *client) probeStatus(address string) string {
	if current != c || !c.hosts[address] {
		return "waiting"
	}
	if c.probedAddress(address).IsValid() {
		if c.probes[address].local {
			return "local"
		}
		return "ready"
	}
	if c.status.Phase == "login" {
		return "login"
	}
	return "waiting"
}

func (c *client) probe(address string) string {
	mu.Lock()
	if current != c {
		mu.Unlock()
		return "waiting"
	}
	if !c.hosts[address] || !approvedAddress(address) {
		mu.Unlock()
		return "denied"
	}
	if c.probedAddress(address).IsValid() {
		status := c.probeStatus(address)
		mu.Unlock()
		return status
	}
	if c.probes == nil {
		c.probes = make(map[string]*peerProbe)
	}
	if pending := c.probes[address]; pending != nil && pending.until.IsZero() {
		mu.Unlock()
		select {
		case <-pending.done:
		case <-c.ctx.Done():
			return "waiting"
		}
		mu.Lock()
		defer mu.Unlock()
		return c.probeStatus(address)
	}
	pair := c.pairLocked(address)
	var candidates []string
	for _, ip := range pair.Addresses {
		if !pair.Refused[ip] && localSource(ip).IsValid() {
			candidates = append(candidates, ip)
		}
	}
	if c.status.Phase != "online" && len(candidates) == 0 {
		status := c.probeStatus(address)
		mu.Unlock()
		return status
	}
	p := &peerProbe{done: make(chan struct{})}
	c.probes[address] = p
	mu.Unlock()
	result := c.race(address, candidates)
	mu.Lock()
	defer mu.Unlock()
	defer close(p.done)
	if current != c || c.probes[address] != p || !c.hosts[address] {
		return "waiting"
	}
	if !result.ip.IsValid() || result.local && pair.Refused[result.ip.String()] {
		delete(c.probes, address)
		delete(c.lan.routes, address)
		return c.probeStatus(address)
	}
	p.ip, p.local, p.until = result.ip, result.local, time.Now().Add(2*time.Second)
	previous := c.lan.routes[address]
	kind := "tunnel"
	if p.local {
		kind = "local"
	}
	c.lan.routes[address] = lanRoute{kind, p.ip.String(), result.latency}
	if c.pinned != nil && (previous.IP != p.ip.String() || previous.Kind != kind) {
		c.pinned.CloseIdleConnections()
	}
	return c.probeStatus(address)
}

func (c *client) selected(address string) lanRoute {
	mu.Lock()
	defer mu.Unlock()
	if current == c && c.hosts[address] {
		return c.lan.routes[address]
	}
	return lanRoute{}
}

func (c *client) routeAvailable(address string) bool {
	if c.selected(address).IP != "" {
		return true
	}
	switch c.probe(address) {
	case "ready", "local":
		return true
	}
	return false
}

func (c *client) dialSelected(ctx context.Context, address, port string) (net.Conn, error) {
	if err := c.ctx.Err(); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for attempt := 0; attempt < 2; attempt++ {
		if !c.routeAvailable(address) {
			break
		}
		route := c.selected(address)
		if route.IP == "" {
			break
		}
		var conn net.Conn
		var err error
		if route.Kind == "local" {
			localCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
			conn, err = c.connectLocal(localCtx, address, route.IP)
			cancel()
		} else {
			conn, err = c.server.Dial(ctx, "tcp", net.JoinHostPort(route.IP, port))
		}
		if err == nil {
			mu.Lock()
			active := c.lan.routes[address]
			if current != c || !c.hosts[address] || active.IP != route.IP || active.Kind != route.Kind {
				mu.Unlock()
				conn.Close()
				continue
			}
			if c.lan.network == nil {
				c.lan.network, c.lan.cancel = context.WithCancel(c.ctx)
			}
			stop := context.AfterFunc(c.lan.network, func() { conn.Close() })
			mu.Unlock()
			return &networkConn{conn, stop}, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		mu.Lock()
		if c.lan.routes[address] == route {
			delete(c.probes, address)
			delete(c.lan.routes, address)
		}
		mu.Unlock()
	}
	return nil, errors.New("checking connection")
}
