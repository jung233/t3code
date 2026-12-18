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
	"strconv"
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
	ready    chan struct{}
	pinned   *http.Transport
	probes   map[string]*peerProbe
}

var mu sync.Mutex
var lifecycle sync.Mutex
var current *client

func destination(host, port string) (string, bool) {
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 || strconv.FormatUint(n, 10) != port || !node.Host(host) {
		return "", false
	}
	if port == "443" { return host, true }
	return net.JoinHostPort(host, port), true
}

func approvedAddress(value string) bool {
	if node.Pinned(value) || node.Host(value) { return true }
	host, port, err := net.SplitHostPort(value)
	key, ok := destination(host, port)
	return err == nil && ok && key == value
}

// Start updates the destination allowlist without creating additional nodes.
func Start(dir, hostsJSON, key string) error {
	var names []string
	if err := json.Unmarshal([]byte(hostsJSON), &names); err != nil {
		return err
	}
	hosts := make(map[string]bool)
	for _, host := range names {
		if !approvedAddress(host) {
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
		current.probes = nil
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
			c.status = state{Phase: "login", LoginURL: link, Port: c.status.Port}
		}
	})
	if err != nil {
		cancel()
		return err
	}
	c.server = s
	if err := c.openProxy(); err != nil {
		cancel()
		return err
	}
	return nil
}

func (c *client) openProxy() error {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil { return err }
	c.listener = ln
	c.status.Port = ln.Addr().(*net.TCPAddr).Port
	c.ready = make(chan struct{})
	c.pinned = &http.Transport{
		MaxIdleConns: 8, MaxIdleConnsPerHost: 2, IdleConnTimeout: 45*time.Second,
		DialTLSContext: c.dialPinned,
	}
	srv := &http.Server{Handler: c, ReadHeaderTimeout: 5*time.Second, MaxHeaderBytes: 8192,
		IdleTimeout: 45*time.Second, BaseContext: func(net.Listener) context.Context { return c.ctx }}
	mu.Lock()
	current = c
	mu.Unlock()
	context.AfterFunc(c.ctx, func() { srv.Close(); c.pinned.CloseIdleConnections() })
	go srv.Serve(ln)
	go c.run()
	return nil
}

func (c *client) run() {
	defer close(c.ready)
	st, err := node.Connect(c.ctx, c.server)
	mu.Lock()
	if current != c {
		mu.Unlock()
		return
	}
	if err != nil {
		c.status = state{Phase: "error", Error: "Unable to start the private network. Retry sign-in."}
		mu.Unlock()
		return
	}
	c.status = state{Phase: "online", Port: c.listener.Addr().(*net.TCPAddr).Port}
	if st.Self != nil {
		c.status.Code = fmt.Sprintf("%X", sha256.Sum256([]byte(st.Self.ID)))[:8]
	}
	mu.Unlock()
}

func (c *client) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if node.Pinned(r.Host) && r.Method != http.MethodConnect {
		c.forwardPinned(w, r)
		return
	}
	host, port, err := net.SplitHostPort(r.Host)
	key, valid := destination(host, port)
	mu.Lock()
	allowed := current == c && c.hosts[key]
	mu.Unlock()
	if err != nil || r.Method != http.MethodConnect || !valid || !allowed {
		http.Error(w, "Destination unavailable", http.StatusForbidden)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	conn, err := c.dialPeer(ctx, host, port)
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
	upgrading := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
	if upgrading && c.probe(host) != "ready" {
		http.Error(w, "Private tunnel pending", http.StatusBadGateway)
		return
	}
	proxy := httputil.ReverseProxy{Transport: c.pinned, Rewrite: func(req *httputil.ProxyRequest) {
		req.Out.URL.Scheme, req.Out.URL.Host, req.Out.Host = "https", host, host
		req.Out.Header.Del("Proxy-Authorization")
	}}
	if upgrading && r.URL.Path == "/ws" {
		// Android can queue a close until the upgrade finishes. Reclaim that
		// pending request even if the peer never sends its response headers.
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		timer := time.AfterFunc(4*time.Second, cancel)
		defer timer.Stop()
		proxy.ModifyResponse = func(*http.Response) error {
			timer.Stop()
			return nil
		}
		r = r.WithContext(ctx)
	}
	proxy.ServeHTTP(w, r)
}

func (c *client) dialPinned(ctx context.Context, _, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil || !node.Pinned(host) || port != "443" {
		return nil, errors.New("invalid private destination")
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	raw, err := c.dialPeer(ctx, host, port)
	if err != nil { return nil, err }
	conn := tls.Client(raw, node.PinnedTLS(host))
	if err := conn.HandshakeContext(ctx); err != nil { raw.Close(); return nil, err }
	return conn, nil
}

func (c *client) dialPeer(ctx context.Context, host, port string) (net.Conn, error) {
	select {
	case <-ctx.Done(): return nil, ctx.Err()
	case <-c.ctx.Done(): return nil, c.ctx.Err()
	case <-c.ready:
	}
	mu.Lock()
	online := current == c && c.status.Phase == "online"
	mu.Unlock()
	if !online { return nil, errors.New("private network offline") }
	key := host
	if port != "443" { key = net.JoinHostPort(host, port) }
	if c.probe(key) != "ready" { return nil, errors.New("private tunnel pending") }
	mu.Lock()
	ip := c.probedAddress(key)
	mu.Unlock()
	if !ip.IsValid() { return nil, errors.New("private route changed") }
	return c.server.Dial(ctx, "tcp", net.JoinHostPort(ip.String(), port))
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
