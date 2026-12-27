//go:build meshcheck && !android

package main

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jung233/t3code/mesh/internal/node"
	mesh "github.com/jung233/t3code/mesh/mobile"
)

func TestLANPairedTransport(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	const ip = "192.168.1.20"
	store, err := node.OpenSystemStore(t.TempDir(), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	host, cfg, err := node.PrivateIdentity(store, "desktop")
	if err != nil {
		t.Fatal(err)
	}
	p := peer{ID: "phone"}
	p.bind(strings.Repeat("b", 64))
	g := &gate{store: store, lanPolicyPath: filepath.Join(t.TempDir(), "lan-access.json"), peers: map[string]peer{p.ID: p}, conns: map[net.Conn]string{}, out: json.NewEncoder(io.Discard),
		lan: lanService{pin: host, active: map[net.Conn]string{}}, state: state{LAN: []lanEntry{{ip, true, true}, {"10.0.0.4", true, true}}}}
	info := g.invite(p)
	if info.Token == p.Grant || len(info.Addresses) != 2 {
		t.Fatal("invalid device credential or address list")
	}
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host || r.Header.Get("X-T3-Mesh-Grant") != p.Grant || r.Header.Get("X-Forwarded-Proto") != "http" || r.Header.Get("Proxy-Authorization") != "" {
			http.Error(w, "invalid origin", 403)
			return
		}
		switch r.URL.Path {
		case "/ws":
			ws, err := websocket.Accept(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer ws.CloseNow()
			if err = ws.Write(ctx, websocket.MessageText, []byte("ready")); err != nil {
				t.Error(err)
				return
			}
			_, _, _ = ws.Read(ctx)
		case "/attachments":
			_, _ = io.Copy(w, r.Body)
		case "/history":
			_, _ = io.WriteString(w, r.URL.Query().Get("cursor"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer backend.Close()
	u, _ := url.Parse(backend.URL)
	handler := g.lanHandler(ip, netip.MustParsePrefix("192.168.1.0/24"), host, cfg, upstreamProxy(u, host))
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.RemoteAddr = "192.168.1.4:4567"
		handler.ServeHTTP(w, r)
	}))
	server.TLS = cfg.Clone()
	server.StartTLS()
	defer server.Close()
	address := server.Listener.Addr().String()
	open := func(inv node.LANInvite) (net.Conn, error) { return mesh.OpenFixtureLAN(ctx, address, host, inv) }
	wrong := info
	wrong.Token = strings.Repeat("0", 64)
	if c, err := open(wrong); err == nil {
		c.Close()
		t.Fatal("accepted a foreign credential")
	}
	wrong = info
	wrong.Pin = strings.Repeat("a", 52) + node.PeerSuffix("desktop")
	if c, err := open(wrong); err == nil {
		c.Close()
		t.Fatal("accepted a foreign pin")
	}
	tr := &http.Transport{DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		raw, err := mesh.OpenFixtureLAN(ctx, address, host, info)
		if err != nil {
			return nil, err
		}
		conn := tls.Client(raw, node.PinnedTLS(host))
		if err := conn.HandshakeContext(ctx); err != nil {
			raw.Close()
			return nil, err
		}
		return conn, nil
	}}
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr}
	check := func(path, body, want string) {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, "POST", "https://"+host+path, strings.NewReader(body))
		req.Header.Set("X-T3-Mesh-Grant", "forged")
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		data, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != 200 || string(data) != want {
			t.Fatalf("path %s status %v bytes %d error %v", path, res.Status, len(data), err)
		}
	}
	check("/history?cursor=42", "", "42")
	payload := strings.Repeat("attachment\x00", 65536)
	check("/attachments", payload, payload)
	ws, _, err := websocket.Dial(ctx, "wss://"+host+"/ws", &websocket.DialOptions{HTTPClient: client})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if _, msg, err := ws.Read(ctx); err != nil || string(msg) != "ready" {
		t.Fatal(err)
	}
	g.update(command{Action: "deny-lan", ID: ip})
	if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("live connection survived IP denial")
	}
	if c, err := open(info); err == nil || err.Error() != "local network refused" {
		if c != nil {
			c.Close()
		}
		t.Fatalf("explicit refusal: %v", err)
	}
	raw, err := os.ReadFile(g.lanPolicyPath)
	var policy map[string]bool
	if err != nil || json.Unmarshal(raw, &policy) != nil || policy[ip] || !policy["10.0.0.4"] {
		t.Fatal("address policy was not saved")
	}
	g.update(command{Action: "allow-lan", ID: ip})
	tr.CloseIdleConnections()
	check("/history?cursor=73", "", "73")
	g.update(command{Action: "revoke", ID: p.ID})
	if c, err := open(info); err == nil {
		c.Close()
		t.Fatal("revoked phone connected")
	}
}
