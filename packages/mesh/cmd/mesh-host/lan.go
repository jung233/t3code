package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/jung233/t3code/mesh/internal/node"
	"os"
	"tailscale.com/atomicfile"
)

type lanEntry struct {
	IP        string `json:"ip"`
	Enabled   bool   `json:"enabled"`
	Listening bool   `json:"listening"`
}

type lanService struct {
	pin    string
	policy map[string]bool
	active map[net.Conn]string
}

// The paired tunnel provisions a separate, revocable credential for the same device.
func lanToken(p peer) string {
	mac := hmac.New(sha256.New, []byte(p.Grant))
	mac.Write([]byte("t3-lan-v1:" + p.ID))
	return hex.EncodeToString(mac.Sum(nil))
}

// Caller holds the gate lock.
func (g *gate) invite(p peer) node.LANInvite {
	info := node.LANInvite{Pin: g.lan.pin, Token: lanToken(p), Addresses: []string{}}
	for _, entry := range g.state.LAN {
		if entry.Listening {
			info.Addresses = append(info.Addresses, entry.IP)
			if !entry.Enabled {
				info.Disabled = append(info.Disabled, entry.IP)
			}
		}
	}
	return info
}

func serveInvite(w http.ResponseWriter, r *http.Request, info node.LANInvite) {
	if r.Method != http.MethodPost || r.Header.Get("X-T3-LAN-Discovery") != "1" || r.Header.Get("Origin") != "" || info.Pin == "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(info)
}

func (g *gate) closeLocal(ip string) {
	for c, address := range g.lan.active {
		if address == ip {
			_ = c.Close()
			delete(g.lan.active, c)
			delete(g.conns, c)
		}
	}
}

// Before the first selection every private address is enabled. Once customized,
// a new interface needs explicit approval.
func (g *gate) setLANAccess(ip string, allow bool) {
	if !node.PrivateIPv4(ip) {
		return
	}
	next := map[string]bool{}
	for k, v := range g.lan.policy {
		if v {
			next[k] = true
		}
	}
	found := false
	for _, e := range g.state.LAN {
		if e.IP == ip {
			found = true
		}
		if e.Enabled {
			next[e.IP] = true
		}
	}
	if !found {
		return
	}
	if allow {
		next[ip] = true
	} else {
		delete(next, ip)
	}
	data, err := json.Marshal(next)
	if err != nil || atomicfile.WriteFile(g.lanPolicyPath, data, 0600) != nil {
		g.state.Error = "Could not save local network access."
		g.emit()
		return
	}
	g.lan.policy = next
	g.state.Error = ""
	for i := range g.state.LAN {
		if g.state.LAN[i].IP == ip {
			g.state.LAN[i].Enabled = allow
		}
	}
	if !allow {
		g.closeLocal(ip)
	}
	g.emit()
}

func lanInterfaces() map[string]netip.Prefix {
	out := map[string]netip.Prefix{}
	list, _ := net.Interfaces()
	for _, nic := range list {
		if nic.Flags&net.FlagUp == 0 || nic.Flags&(net.FlagLoopback|net.FlagPointToPoint) != 0 {
			continue
		}
		addresses, _ := nic.Addrs()
		for _, a := range addresses {
			prefix, err := netip.ParsePrefix(a.String())
			if err == nil && node.PrivateIPv4(prefix.Addr().String()) {
				out[prefix.Addr().String()] = prefix.Masked()
			}
		}
	}
	return out
}

func (g *gate) serveLAN(ctx context.Context, host string, proxy http.Handler) {
	id := g.systemID
	if id == "" {
		return
	}
	pin, config, err := node.PrivateIdentity(g.store, id)
	if err != nil || (node.Pinned(host) && pin != host) {
		return
	}
	inner := config
	if !node.Pinned(host) {
		lc, err := g.server.LocalClient()
		if err != nil {
			return
		}
		inner = &tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
			if !strings.EqualFold(hello.ServerName, host) {
				return nil, errors.New("unexpected server name")
			}
			return lc.GetCertificate(hello)
		}}
	}
	var policy map[string]bool
	raw, err := os.ReadFile(g.lanPolicyPath)
	if err == nil {
		if json.Unmarshal(raw, &policy) != nil || policy == nil {
			policy = map[string]bool{}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		policy = map[string]bool{}
	}
	g.Lock()
	g.lan = lanService{pin: pin, policy: policy, active: map[net.Conn]string{}}
	g.Unlock()
	type binding struct {
		ln     net.Listener
		prefix netip.Prefix
	}
	listeners := map[string]binding{}
	defer func() {
		g.Lock()
		defer g.Unlock()
		for ip, l := range listeners {
			l.ln.Close()
			g.closeLocal(ip)
		}
	}()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		available := lanInterfaces()
		for ip, l := range listeners {
			if available[ip] != l.prefix {
				l.ln.Close()
				delete(listeners, ip)
				g.Lock()
				g.closeLocal(ip)
				g.Unlock()
			}
		}
		for ip, prefix := range available {
			if _, exists := listeners[ip]; exists {
				continue
			}
			ln, err := net.Listen("tcp4", net.JoinHostPort(ip, node.LANPort))
			if err != nil {
				continue
			}
			listeners[ip] = binding{ln, prefix}
			server := &http.Server{Handler: g.lanHandler(ip, prefix, host, inner, proxy), ReadHeaderTimeout: 4 * time.Second, IdleTimeout: 5 * time.Second, MaxHeaderBytes: 4096, BaseContext: func(net.Listener) context.Context { return ctx }}
			go server.Serve(tls.NewListener(ln, config))
		}
		g.Lock()
		entries := make([]lanEntry, 0, len(available))
		for ip := range available {
			_, listening := listeners[ip]
			entries = append(entries, lanEntry{ip, g.lan.policy == nil || g.lan.policy[ip], listening})
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].IP < entries[j].IP })
		if !slices.Equal(entries, g.state.LAN) {
			g.state.LAN = entries
			g.emit()
		}
		g.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (g *gate) acceptsLAN(ip string) bool {
	for _, e := range g.state.LAN {
		if e.IP == ip {
			return e.Enabled && e.Listening
		}
	}
	return false
}

// Each CONNECT is bound to the one paired origin and device. The original HTTPS
// handshake and HTTP Upgrade run unchanged inside that connection.
func (g *gate) lanHandler(ip string, prefix netip.Prefix, host string, inner *tls.Config, proxy http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		remote, err := netip.ParseAddrPort(r.RemoteAddr)
		if err != nil || !prefix.Contains(remote.Addr().Unmap()) || !remote.Addr().IsPrivate() || r.Method != "CONNECT" || r.Host != net.JoinHostPort(host, "443") || r.ContentLength != 0 || r.Context().Err() != nil {
			http.Error(w, "Forbidden", 403)
			return
		}
		token := r.Header.Get("Proxy-Authorization")
		var device peer
		g.Lock()
		for _, p := range g.peers {
			if p.Allowed && p.Grant != "" && hmac.Equal([]byte(token), []byte("Bearer "+lanToken(p))) {
				device = p
				break
			}
		}
		if !device.Allowed {
			g.Unlock()
			http.Error(w, "Unauthorized", 401)
			return
		}
		if !g.acceptsLAN(ip) {
			g.Unlock()
			w.Header().Set("X-T3-LAN", "refused")
			http.Error(w, "Refused", 403)
			return
		}
		wire, rw, err := w.(http.Hijacker).Hijack()
		if err != nil {
			g.Unlock()
			return
		}
		c := tls.Server(wire, inner)
		g.conns[c] = device.ID
		g.lan.active[c] = ip
		g.Unlock()
		release := func() { g.Lock(); delete(g.conns, c); delete(g.lan.active, c); g.Unlock() }
		if _, err = rw.WriteString("HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil || rw.Flush() != nil || rw.Reader.Buffered() != 0 {
			wire.Close()
			release()
			return
		}
		srv := &http.Server{ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 90 * time.Second,
			ConnState: func(_ net.Conn, state http.ConnState) {
				if state == http.StateClosed {
					release()
				}
			},
			Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
					defer release()
				}
				g.Lock()
				p := g.peers[device.ID]
				ok := p.Allowed && p.Grant == device.Grant && g.acceptsLAN(ip) && g.lan.active[c] == ip
				g.Unlock()
				if !ok || r.Method == "CONNECT" || r.URL.IsAbs() || r.URL.Path == node.LANDiscovery || (!strings.EqualFold(r.Host, host) && !strings.EqualFold(r.Host, host+":443")) {
					http.Error(w, "Forbidden", 403)
					return
				}
				r.Header.Set("X-T3-Mesh-Grant", device.Grant)
				proxy.ServeHTTP(w, r)
			}),
		}
		_ = srv.Serve(&lanStream{conn: c, addr: c.LocalAddr()})
	})
}

type lanStream struct {
	conn net.Conn
	addr net.Addr
}

func (l *lanStream) Accept() (net.Conn, error) {
	if l.conn == nil {
		return nil, net.ErrClosed
	}
	c := l.conn
	l.conn = nil
	return c, nil
}
func (l *lanStream) Close() error   { return nil }
func (l *lanStream) Addr() net.Addr { return l.addr }
