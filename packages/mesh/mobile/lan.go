package mesh

import (
	"bufio"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jung233/t3code/mesh/internal/node"
	"tailscale.com/ipn"
)

type lanPair struct {
	node.LANInvite
	Refused map[string]bool
}
type lanRoute struct {
	Kind    string `json:"kind,omitempty"`
	IP      string `json:"ip,omitempty"`
	Latency int64  `json:"latencyMs,omitempty"`
}
type addressState struct {
	IP      string `json:"ip"`
	Refused bool   `json:"refused"`
}
type routeState struct {
	lanRoute
	Addresses []addressState `json:"addresses"`
	Pin       string         `json:"pin,omitempty"`
}

type networkConn struct {
	net.Conn
	stop func() bool
}

func (c *networkConn) Close() error {
	c.stop()
	return c.Conn.Close()
}

func (c *client) networkChangedLocked() {
	if c.lan.cancel != nil {
		c.lan.cancel()
	}
	c.lan.network, c.lan.cancel = nil, nil
	clear(c.probes)
	clear(c.lan.routes)
	clear(c.lan.refresh)
	if c.pinned != nil {
		c.pinned.CloseIdleConnections()
	}
}

type lanCache struct {
	network context.Context
	cancel  context.CancelFunc
	pairs   map[string]*lanPair
	routes  map[string]lanRoute
	refresh map[string]time.Time
}

func pairKey(host string) ipn.StateKey {
	return ipn.StateKey(fmt.Sprintf("t3-lan-v1-%x", sha256.Sum256([]byte(host))))
}

func (c *client) pairLocked(host string) *lanPair {
	if c.lan.pairs == nil {
		c.lan.pairs = make(map[string]*lanPair)
		c.lan.routes = make(map[string]lanRoute)
		c.lan.refresh = make(map[string]time.Time)
	}
	if p := c.lan.pairs[host]; p != nil {
		return p
	}
	p := &lanPair{}
	if c.server != nil && c.server.Store != nil {
		if data, err := c.server.Store.ReadState(pairKey(host)); err == nil {
			if json.Unmarshal(data, p) != nil || !validInvite(host, p.LANInvite) {
				p = &lanPair{}
			}
		}
	}
	if p.Refused == nil {
		p.Refused = map[string]bool{}
	}
	c.lan.pairs[host] = p
	return p
}

func validInvite(host string, invite node.LANInvite) bool {
	if !node.Pinned(invite.Pin) || (node.Pinned(host) && host != invite.Pin) || len(invite.Token) != 64 || len(invite.Addresses) > 64 {
		return false
	}
	if _, err := hex.DecodeString(invite.Token); err != nil {
		return false
	}
	seen := map[string]bool{}
	for _, s := range invite.Addresses {
		if !node.PrivateIPv4(s) || seen[s] {
			return false
		}
		seen[s] = true
	}
	for _, s := range invite.Disabled {
		if !seen[s] {
			return false
		}
		delete(seen, s)
	}
	return true
}
func (c *client) savePairLocked(host string, p *lanPair) error {
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return c.server.Store.WriteState(pairKey(host), data)
}

// RouteInfo exposes only the public identity and route summary to the UI.
func RouteInfo(host string) string {
	mu.Lock()
	defer mu.Unlock()
	c := current
	if c == nil || !c.hosts[host] {
		return "{}"
	}
	p := c.pairLocked(host)
	state := routeState{lanRoute: c.lan.routes[host], Pin: p.Pin, Addresses: []addressState{}}
	if state.Pin == "" && node.Pinned(host) {
		state.Pin = host
	}
	seen := map[string]bool{}
	for _, ip := range p.Addresses {
		state.Addresses = append(state.Addresses, addressState{ip, p.Refused[ip]})
		seen[ip] = true
	}
	for ip, refused := range p.Refused {
		if refused && !seen[ip] {
			state.Addresses = append(state.Addresses, addressState{ip, true})
		}
	}
	data, _ := json.Marshal(state)
	return string(data)
}

// RefreshLan updates the encrypted address record after the desktop approves the phone.
func RefreshLan(host string) {
	mu.Lock()
	c := current
	if c == nil || !c.hosts[host] || c.status.Phase != "online" {
		mu.Unlock()
		return
	}
	delete(c.lan.refresh, host)
	mu.Unlock()
	go func() {
		peer := c.savedPeer(host)
		if peer.IP.IsValid() {
			c.discover(host, peer)
		}
	}()
}

func AllowLAN(host, ip string) error {
	mu.Lock()
	defer mu.Unlock()
	c := current
	if c == nil || !c.hosts[host] || !node.PrivateIPv4(ip) {
		return errors.New("unavailable host")
	}
	p := c.pairLocked(host)
	if !p.Refused[ip] {
		return nil
	}
	delete(p.Refused, ip)
	if err := c.savePairLocked(host, p); err != nil {
		p.Refused[ip] = true
		return err
	}
	delete(c.probes, host)
	delete(c.lan.refresh, host)
	return nil
}

func (c *client) refused(host, ip string, info node.LANInvite) {
	mu.Lock()
	defer mu.Unlock()
	if current != c || !c.hosts[host] {
		return
	}
	p := c.pairLocked(host)
	if p.Token != info.Token || p.Pin != info.Pin || p.Refused[ip] {
		return
	}
	p.Refused[ip] = true
	_ = c.savePairLocked(host, p)
	if c.lan.routes[host].IP == ip {
		delete(c.probes, host)
		delete(c.lan.routes, host)
	}
}

// Fetch only through the tagged peer's authenticated Tailscale listener. Neither
// the LAN credential nor its discovery request traverses a platform HTTP proxy.
func (c *client) discover(host string, peer peerAddress) {
	if !node.Pinned(host) && !node.Host(host) {
		return
	}
	mu.Lock()
	if current != c || !c.hosts[host] || time.Now().Before(c.lan.refresh[host]) {
		mu.Unlock()
		return
	}
	c.pairLocked(host)
	c.lan.refresh[host] = time.Now().Add(12 * time.Second)
	mu.Unlock()
	ctx, cancel := context.WithTimeout(c.ctx, 4*time.Second)
	defer cancel()
	cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	if node.Pinned(host) {
		cfg = node.PinnedTLS(host)
	}
	transport := &http.Transport{TLSClientConfig: cfg, DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return c.server.Dial(ctx, "tcp", net.JoinHostPort(peer.IP.String(), "443"))
		}}
	defer transport.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://"+host+node.LANDiscovery, nil)
	if err != nil {
		return
	}
	req.Header.Set("X-T3-LAN-Discovery", "1")
	res, err := transport.RoundTrip(req)
	if err != nil {
		return
	}
	defer res.Body.Close()
	var info node.LANInvite
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&info) != nil || !validInvite(host, info) || !strings.HasSuffix(info.Pin, node.PeerSuffix(peer.ID)) {
		return
	}
	mu.Lock()
	defer mu.Unlock()
	if current != c || !c.hosts[host] {
		return
	}
	p := c.pairLocked(host)
	if p.Pin != "" && p.Pin != info.Pin {
		return
	}
	// The authenticated host can report a refusal even if the tunnel won the race
	// before the phone received the local CONNECT response.
	for _, ip := range info.Disabled {
		p.Refused[ip] = true
		if c.lan.routes[host].IP == ip {
			delete(c.probes, host)
			delete(c.lan.routes, host)
		}
	}
	info.Disabled = nil
	p.LANInvite = info
	_ = c.savePairLocked(host, p)
	c.lan.refresh[host] = time.Now().Add(2 * time.Minute)
}

// Only addresses on a directly attached, private IPv4 network are eligible.
var phoneNetworks struct {
	sync.RWMutex
	subnets []netip.Prefix
}

func setLocalSubnets(addresses []string) bool {
	var subnets []netip.Prefix
	for _, raw := range addresses {
		if n, err := netip.ParsePrefix(raw); err == nil && n.Addr().Is4() && n.Addr().IsPrivate() && n.Bits() >= 8 && n.Bits() < 32 {
			subnets = append(subnets, n)
		}
	}
	phoneNetworks.Lock()
	changed := !slices.Equal(phoneNetworks.subnets, subnets)
	phoneNetworks.subnets = subnets
	phoneNetworks.Unlock()
	return changed
}

func localSource(ip string) netip.Addr {
	dest, err := netip.ParseAddr(ip)
	if err != nil || !node.PrivateIPv4(ip) {
		return netip.Addr{}
	}
	phoneNetworks.RLock()
	defer phoneNetworks.RUnlock()
	for _, n := range phoneNetworks.subnets {
		if n.Contains(dest) && n.Addr() != dest {
			return n.Addr()
		}
	}
	return netip.Addr{}
}

var errRefused = errors.New("local network refused")

func openLAN(ctx context.Context, address, host string, info node.LANInvite, dialer *net.Dialer) (net.Conn, error) {
	conn, err := (&tls.Dialer{NetDialer: dialer, Config: node.PinnedTLS(info.Pin)}).DialContext(ctx, "tcp4", address)
	if err != nil {
		return nil, err
	}
	if until, ok := ctx.Deadline(); ok {
		conn.SetDeadline(until)
	}
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	authority := net.JoinHostPort(host, "443")
	req, err := http.NewRequest(http.MethodConnect, "https://"+authority, nil)
	if err != nil {
		conn.Close()
		return nil, err
	}
	req.URL.Scheme = ""
	req.URL.Host = authority
	req.Header.Set("Proxy-Authorization", "Bearer "+info.Token)
	if err = req.Write(conn); err != nil {
		conn.Close()
		return nil, err
	}
	reader := bufio.NewReader(io.LimitReader(conn, 8192))
	res, err := http.ReadResponse(reader, req)
	if err != nil {
		conn.Close()
		return nil, err
	}
	if res.StatusCode == 403 && res.Header.Get("X-T3-LAN") == "refused" {
		conn.Close()
		return nil, errRefused
	}
	if res.StatusCode != 200 || reader.Buffered() != 0 || !stop() {
		conn.Close()
		return nil, errors.New("local route unavailable")
	}
	conn.SetDeadline(time.Time{})
	return conn, nil
}

func (c *client) connectLocal(ctx context.Context, host, ip string) (net.Conn, error) {
	src := localSource(ip)
	if !src.IsValid() {
		return nil, errors.New("local network changed")
	}
	mu.Lock()
	if current != c || !c.hosts[host] {
		mu.Unlock()
		return nil, errors.New("host removed")
	}
	p := c.pairLocked(host)
	info := p.LANInvite
	allowed := !p.Refused[ip] && info.Pin != ""
	mu.Unlock()
	if !allowed {
		return nil, errRefused
	}
	dialer := &net.Dialer{LocalAddr: net.TCPAddrFromAddrPort(netip.AddrPortFrom(src, 0))}
	conn, err := openLAN(ctx, net.JoinHostPort(ip, node.LANPort), host, info, dialer)
	if errors.Is(err, errRefused) {
		c.refused(host, ip, info)
	}
	return conn, err
}
