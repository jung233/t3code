//go:build meshcheck

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jung233/t3code/mesh/internal/node"
	mesh "github.com/jung233/t3code/mesh/mobile"
	"tailscale.com/net/netns"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

func TestPrivateTailnetPairing(t *testing.T) {
	t.Run("embedded", func(t *testing.T) { verifyPrivatePairing(t, false) })
	t.Run("system", func(t *testing.T) { verifyPrivatePairing(t, true) })
}

func verifyPrivatePairing(t *testing.T, reuse bool) {
	ctx, cancel := context.WithTimeout(t.Context(), 75*time.Second)
	defer cancel()
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	control := &testcontrol.Server{DERPMap: integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1"), Logf:logger.Discard}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Start()
	t.Cleanup(control.HTTPTestServer.Close)
	newNode := func(name string) *tsnet.Server {
		s, err := node.New(t.TempDir(), name, base64.StdEncoding.EncodeToString(make([]byte, 32)), func(string){})
		if err != nil { t.Fatal(err) }
		s.ControlURL = control.HTTPTestServer.URL
		return s
	}
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.Header.Get("X-T3-Mesh-Grant")) != 64 || r.Header.Get("X-Forwarded-Proto") != "http" ||
			r.Header.Get("Tailscale-User-Login") != "" || !node.Pinned(r.Host) {
			http.Error(w,"invalid gateway headers",http.StatusUnauthorized)
			return
		}
		if r.URL.Path != "/socket" {
			io.WriteString(w, "paired-device")
			return
		}
		ws, err := websocket.Accept(w,r,nil)
		if err != nil { t.Error(err); return }
		defer ws.CloseNow()
		for {
			kind, data, err := ws.Read(ctx)
			if err != nil { return }
			if err := ws.Write(ctx,kind,data); err != nil { return }
		}
	}))
	t.Cleanup(backend.Close)
	upstream, _ := url.Parse(backend.URL)
	host := newNode("computer")
	t.Cleanup(func() { host.Close() })
	g := &gate{server:host, store:host.Store, peers:map[string]peer{}, conns:map[net.Conn]string{}, out:json.NewEncoder(io.Discard)}
	if reuse {
		st, err := host.Up(ctx)
		if err != nil { t.Fatal(err) }
		g.system, err = host.LocalClient()
		if err != nil { t.Fatal(err) }
		g.server = nil
		g.store, err = node.OpenSystemStore(t.TempDir(), base64.StdEncoding.EncodeToString(make([]byte, 32)))
		if err != nil { t.Fatal(err) }
		g.listen = func(network, address string) (net.Listener, error) {
			for _, ip := range st.TailscaleIPs {
				if ip.Is4() && address == net.JoinHostPort(ip.String(), "443") {
					return host.Listen(network, ":443")
				}
			}
			return nil, fmt.Errorf("unexpected bind address %q", address)
		}
	}
	ended := make(chan error,1)
	go func() { ended <- g.serve(ctx,upstream) }()
	var origin string
	for origin == "" {
		select {
		case err := <-ended: t.Fatalf("host failed: %v", err)
		case <-ctx.Done(): t.Fatal("host login timed out")
		case <-time.After(100*time.Millisecond):
			g.Lock()
			origin = g.state.URL
			g.Unlock()
		}
	}
	address, err := url.Parse(origin)
	if err != nil || !node.Pinned(address.Host) { t.Fatal("expected private TLS pairing") }
	// Publish a private address through the paired discovery endpoint while keeping
	// the test servers on loopback.
	g.Lock()
	g.lan.pin = address.Host
	g.state.LAN = []lanEntry{
		{IP: "192.168.55.12", Enabled: true, Listening: true},
		{IP: "10.20.0.31", Enabled: false, Listening: true},
	}
	g.Unlock()
	phoneDir := t.TempDir()
	startPhone := func() {
		phone, err := node.New(phoneDir, "phone", base64.StdEncoding.EncodeToString(make([]byte, 32)), func(string){})
		if err != nil { t.Fatal(err) }
		phone.ControlURL = control.HTTPTestServer.URL
		mesh.StartFixture(ctx, phone, address.Host)
	}
	startPhone()
	t.Cleanup(mesh.Stop)
	awaitTunnel := func() {
		if mesh.Probe("unapproved.lab.ts.net") != "denied" { t.Fatal("unapproved peer probe") }
		for mesh.Probe(address.Host) != "ready" {
			select {
			case <-ctx.Done(): t.Fatal("Tailscale peer ping failed")
			case <-time.After(200*time.Millisecond):
			}
		}
		t.Log("Approved peer answered Tailscale ping before T3 connection")
	}
	awaitTunnel()
	var mobile struct { Phase string; Port int; Code string }
	for mobile.Port == 0 {
		if err := json.Unmarshal([]byte(mesh.Status()),&mobile); err != nil { t.Fatal(err) }
		if mobile.Phase == "error" { t.Fatal("mobile startup failed") }
		select {
		case <-ctx.Done(): t.Fatal("mobile login timed out")
		case <-time.After(100*time.Millisecond):
		}
	}
	p, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d",mobile.Port))
	client := &http.Client{Transport:&http.Transport{Proxy:http.ProxyURL(p)}}
	t.Cleanup(client.CloseIdleConnections)
	get := func(target string) (int,string) {
		req, _ := http.NewRequestWithContext(ctx,http.MethodGet,target,nil)
		req.Header.Set("X-T3-Mesh-Grant","forged")
		req.Header.Set("Tailscale-User-Login","untrusted")
		res, err := client.Do(req)
		if err != nil { t.Fatal(err) }
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		if err != nil { t.Fatal(err) }
		return res.StatusCode,string(body)
	}
	if code, _ := get("http://example.org/"); code != http.StatusForbidden { t.Fatal("unexpected route") }
	for {
		code, body := get(origin+"/.well-known/t3/environment")
		if code == http.StatusForbidden { break }
		if code != http.StatusBadGateway { t.Fatalf("approval gate returned %d: %s",code,body) }
		select {
		case <-ctx.Done(): t.Fatal("peer discovery timed out")
		case <-time.After(200*time.Millisecond):
		}
	}
	if err := json.Unmarshal([]byte(mesh.Status()), &mobile); err != nil { t.Fatal(err) }
	if mobile.Phase != "online" || mobile.Code == "" { t.Fatal("expected authenticated mobile identity") }
	g.Lock()
	var target peer
	for _, p := range g.peers { target = p }
	g.Unlock()
	if target.ID == "" || target.Allowed || target.Code != mobile.Code { t.Fatalf("device identity mismatch: %q vs %q",target.Code,mobile.Code) }
	g.update(command{Action:"approve",ID:target.ID})
	if code, body := get(origin+"/.well-known/t3/environment"); code != 200 || body != "paired-device" {
		t.Fatalf("approved HTTP request returned %d: %s", code,body)
	}
	if code, _ := get(origin+node.LANDiscovery); code != http.StatusNotFound {
		t.Fatal("application proxy exposed the LAN credential")
	}
	mesh.RefreshLan(address.Host)
	discovered := time.After(6*time.Second)
	for !strings.Contains(mesh.RouteInfo(address.Host), "192.168.55.12") {
		select {
		case <-discovered: t.Fatal("approved phone did not learn the desktop address")
		case <-time.After(40*time.Millisecond):
		}
	}
	// Reopen the stored identity after a background suspension. The first
	// request may arrive while the private node is still signing in.
	client.CloseIdleConnections()
	mesh.Stop()
	startPhone()
	summary := mesh.RouteInfo(address.Host)
	if !strings.Contains(summary, "192.168.55.12") || !strings.Contains(summary, `"ip":"10.20.0.31","refused":true`) {
		t.Fatal("paired address missing after restart")
	}
	awaitTunnel()
	if err := json.Unmarshal([]byte(mesh.Status()), &mobile); err != nil || mobile.Port == 0 { t.Fatal("proxy startup", err) }
	p, _ = url.Parse(fmt.Sprintf("http://127.0.0.1:%d", mobile.Port))
	client = &http.Client{Transport:&http.Transport{Proxy:http.ProxyURL(p)}}
	t.Cleanup(client.CloseIdleConnections)
	for {
		code, body := get(origin+"/.well-known/t3/environment")
		if code == 200 && body == "paired-device" { break }
		if code != http.StatusBadGateway { t.Fatalf("resume failed: %d %s", code, body) }
		select {
		case <-ctx.Done(): t.Fatal("peer rediscovery timed out")
		case <-time.After(200*time.Millisecond):
		}
	}
	if err := json.Unmarshal([]byte(mesh.Status()), &mobile); err != nil || mobile.Code != target.Code {
		t.Fatal("saved mobile identity changed on resume", err)
	}
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(origin,"http")+"/socket", &websocket.DialOptions{HTTPClient:client})
	if err != nil { t.Fatal(err) }
	defer ws.CloseNow()
	if err := ws.Write(ctx,websocket.MessageText,[]byte("paired")); err != nil { t.Fatal(err) }
	if _, msg, err := ws.Read(ctx); err != nil || string(msg) != "paired" { t.Fatalf("socket echo: %s %v",msg,err) }
	g.update(command{Action:"revoke",ID:target.ID})
	if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil { t.Fatal("expected socket close on revocation") }
	if code, _ := get(origin+"/.well-known/t3/environment"); code != http.StatusForbidden { t.Fatal("device could reconnect after revocation") }
	t.Log("Private TLS, device code, allowlist, HTTP, WebSocket and revocation verified")
}
