// Package mesh is the Android binding for an application-private HTTPS transport.
package mesh

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jung233/t3code/mesh/internal/node"
	"tailscale.com/tsnet"
)

type state struct {
	Code string `json:"code,omitempty"`
	Phase    string `json:"phase"`
	LoginURL string `json:"loginUrl,omitempty"`
	Error    string `json:"error,omitempty"`
	Port     int    `json:"port,omitempty"`
}

type client struct {
	server   *tsnet.Server
	cancel   context.CancelFunc
	ctx      context.Context
	status   state
	hosts    map[string]bool
	listener net.Listener
}

var mu sync.Mutex
var lifecycle sync.Mutex
var current *client

// Start updates the destination allowlist without creating additional nodes.
func Start(dir, hostsJSON, key string) error {
	var names []string
	if err := json.Unmarshal([]byte(hostsJSON), &names); err != nil {
		return err
	}
	hosts := make(map[string]bool)
	for _, host := range names {
		if !node.Host(host) && !node.Pinned(host) {
			return errors.New("invalid tailnet hostname")
		}
		hosts[host] = true
	}
	lifecycle.Lock()
	defer lifecycle.Unlock()
	// Android app processes may have neither HOME nor a writable system temp directory.
	if !filepath.IsAbs(dir) { return errors.New("expected app storage") }
	if err := os.MkdirAll(dir, 0700); err != nil { return err }
	if err := os.Setenv("TS_LOGS_DIR", dir); err != nil { return err }
	mu.Lock()
	if current != nil && current.status.Phase != "error" {
		current.hosts = hosts
		mu.Unlock()
		return nil
	}
	mu.Unlock()
	shutdown(false)
	ctx, cancel := context.WithCancel(context.Background())
	c := &client{ctx: ctx, cancel: cancel, hosts: hosts, status: state{Phase: "starting"}}
	s, err := node.New(filepath.Join(dir, "node"), "t3code-233-phone", key, func(link string) {
		mu.Lock()
		defer mu.Unlock()
		if current == c && c.status.Phase != "online" {
			c.status = state{Phase: "login", LoginURL: link}
		}
	})
	if err != nil {
		cancel()
		return err
	}
	c.server = s
	mu.Lock()
	current = c
	mu.Unlock()
	go c.run()
	return nil
}

func (c *client) run() {
	st, err := node.Connect(c.ctx, c.server)
	var ln net.Listener
	if err == nil {
		ln, err = net.Listen("tcp4", "127.0.0.1:0")
	}
	mu.Lock()
	if current != c {
		mu.Unlock()
		if ln != nil {
			ln.Close()
		}
		return
	}
	if err != nil {
		c.status = state{Phase: "error", Error: "Unable to start the private network. Retry sign-in."}
		mu.Unlock()
		return
	}
	c.listener = ln
	c.status = state{Phase: "online", Port: ln.Addr().(*net.TCPAddr).Port}
	if st.Self != nil {
		c.status.Code = fmt.Sprintf("%X", sha256.Sum256([]byte(st.Self.ID)))[:8]
	}
	mu.Unlock()
	srv := &http.Server{Handler: c, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 8192}
	_ = srv.Serve(ln)
}

func (c *client) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if node.Pinned(r.Host) && r.Method != http.MethodConnect {
		c.forwardPinned(w, r)
		return
	}
	host, port, err := net.SplitHostPort(r.Host)
	mu.Lock()
	allowed := current == c && c.hosts[host]
	mu.Unlock()
	if err != nil || r.Method != http.MethodConnect || port != "443" || !allowed {
		http.Error(w, "Destination unavailable", http.StatusForbidden)
		return
	}
	ctx, cancel := context.WithTimeout(c.ctx, 20*time.Second)
	defer cancel()
	conn, err := c.dialPeer(ctx, host)
	if err != nil {
		http.Error(w, "Peer offline", http.StatusBadGateway)
		return
	}
	defer conn.Close()
	local, rw, err := w.(http.Hijacker).Hijack()
	if err != nil {
		return
	}
	defer local.Close()
	if _, err = rw.WriteString("HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil || rw.Flush() != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(conn, rw.Reader); done <- struct{}{} }()
	go func() { _, _ = io.Copy(local, conn); done <- struct{}{} }()
	select {
	case <-done:
	case <-c.ctx.Done():
	}
}

func (c *client) forwardPinned(w http.ResponseWriter, r *http.Request) {
	host := r.Host
	mu.Lock()
	allowed := current == c && c.hosts[host]
	mu.Unlock()
	if !allowed || (r.URL.Host != "" && r.URL.Host != host) {
		http.Error(w, "Destination unavailable", http.StatusForbidden)
		return
	}
	transport := &http.Transport{
		DisableKeepAlives: true,
		DialTLSContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
			defer cancel()
			raw, err := c.dialPeer(ctx, host)
			if err != nil { return nil, err }
			conn := tls.Client(raw, node.PinnedTLS(host))
			if err := conn.HandshakeContext(ctx); err != nil { raw.Close(); return nil, err }
			return conn, nil
		},
	}
	proxy := httputil.ReverseProxy{Transport: transport, Rewrite: func(req *httputil.ProxyRequest) {
		req.Out.URL.Scheme, req.Out.URL.Host, req.Out.Host = "https", host, host
		req.Out.Header.Del("Proxy-Authorization")
	}}
	proxy.ServeHTTP(w, r)
}

func (c *client) dialPeer(ctx context.Context, host string) (net.Conn, error) {
	lc, err := c.server.LocalClient()
	if err != nil {
		return nil, err
	}
	status, err := lc.Status(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range status.Peer {
		match := strings.EqualFold(strings.TrimSuffix(p.DNSName, "."), host)
		if node.Pinned(host) { match = p.ID != "" && strings.HasSuffix(host, node.PeerSuffix(string(p.ID))) }
		if match && len(p.TailscaleIPs) > 0 {
			return c.server.Dial(ctx, "tcp", net.JoinHostPort(p.TailscaleIPs[0].String(), "443"))
		}
	}
	return nil, errors.New("host is outside this tailnet")
}

func Status() string {
	mu.Lock()
	defer mu.Unlock()
	st := state{Phase: "off"}
	if current != nil {
		st = current.status
	}
	data, _ := json.Marshal(st)
	return string(data)
}

func shutdown(logout bool) {
	mu.Lock()
	c := current
	current = nil
	mu.Unlock()
	if c == nil {
		return
	}
	if c.listener != nil {
		c.listener.Close()
	}
	if logout {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if lc, err := c.server.LocalClient(); err == nil {
			_ = lc.Logout(ctx)
		}
		cancel()
	}
	c.cancel()
	_ = c.server.Close()
}

func Stop() {
	lifecycle.Lock()
	defer lifecycle.Unlock()
	shutdown(false)
}

func Logout() {
	lifecycle.Lock()
	defer lifecycle.Unlock()
	shutdown(true)
}
