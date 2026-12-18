//go:build meshcheck && linux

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
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jung233/t3code/mesh/internal/node"
	"tailscale.com/net/netns"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

// The emulator uses adb reverse for the isolated control server and DERP.
// The normal mobile transport dials this host and authenticates to the packaged CLI.
func TestAndroidPairing(t *testing.T) {
	dir := os.Getenv("T3_PAIR_DIR")
	if dir == "" || os.Getenv("RUNNER_ENVIRONMENT") != "github-hosted" {
		t.Skip("Requires the Android emulator fixture")
	}
	write := func(name, value string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0600); err != nil {
			t.Error(err)
		}
	}
	read := func(name string) string {
		b, _ := os.ReadFile(filepath.Join(dir, name))
		return strings.TrimSpace(string(b))
	}
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Minute)
	defer cancel()
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	dm := integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1")
	control := &testcontrol.Server{DERPMap: dm, Logf: logger.Discard}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Listener.Close()
	ln, err := net.Listen("tcp4", "127.0.0.1:34987")
	if err != nil {
		t.Fatal(err)
	}
	control.HTTPTestServer.Listener = ln
	control.HTTPTestServer.Start()
	t.Cleanup(control.HTTPTestServer.Close)
	host, err := node.New(t.TempDir(), "t3-emulator-host", base64.StdEncoding.EncodeToString(make([]byte, 32)), func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	host.ControlURL = control.HTTPTestServer.URL
	t.Cleanup(func() { host.Close() })
	cli, _ := url.Parse("http://127.0.0.1:47700")
	proxy := httputil.NewSingleHostReverseProxy(cli)
	proxy.ModifyResponse = func(res *http.Response) error {
		fmt.Printf("Fixture host %s %s %d\n", res.Request.Method, res.Request.URL.Path, res.StatusCode)
		if res.StatusCode == 101 && strings.EqualFold(res.Header.Get("Upgrade"), "websocket") {
			write("websocket", "connected")
		}
		return nil
	}
	// Leave the first four upgrades unanswered after the paired app cold-starts.
	// The fifth reaches the real CLI with a fresh grant on the same private node.
	var upgrades atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ws" && strings.EqualFold(r.Header.Get("Upgrade"), "websocket") &&
			read("stall-upgrades") == "yes" {
			if attempt := upgrades.Add(1); attempt <= 4 {
				write("stalled", fmt.Sprint(attempt))
				t.Logf("Holding private WebSocket upgrade %d for client cancellation", attempt)
				select {
				case <-r.Context().Done():
				case <-ctx.Done():
				case <-time.After(30 * time.Second):
					t.Error("Stalled handshake remained active")
				}
				return
			}
		}
		proxy.ServeHTTP(w, r)
	}))
	t.Cleanup(backend.Close)
	upstream, _ := url.Parse(backend.URL)
	g := &gate{server: host, store: host.Store, peers: map[string]peer{}, conns: map[net.Conn]string{}, out: json.NewEncoder(io.Discard)}
	if os.Getenv("T3_PAIR_MODE") == "system" {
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
		t.Log("Using the existing host's LocalAPI and its private IPv4 address")
	}
	ended := make(chan error, 1)
	go func() { ended <- g.serve(ctx, upstream) }()
	var ready, pending, approved bool
	for {
		select {
		case err := <-ended:
			t.Fatal(err)
		case <-ctx.Done():
			t.Fatal("Android pairing timed out")
		case <-time.After(100 * time.Millisecond):
		}
		g.Lock()
		origin := g.state.URL
		var phone peer
		for _, phone = range g.peers {
			break
		}
		g.Unlock()
		if origin != "" && !ready {
			write("derp", fmt.Sprint(dm.Regions[1].Nodes[0].DERPPort))
			write("origin", origin)
			ready = true
		}
		if phone.ID != "" && !pending {
			write("code", phone.Code)
			pending = true
		}
		if phone.ID != "" && !approved && read("approve") == phone.Code {
			g.update(command{Action: "approve", ID: phone.ID})
			write("approved", "yes")
			approved = true
		}
		if approved && read("finish") == "ok" && read("websocket") == "connected" {
			g.update(command{Action: "revoke", ID: phone.ID})
			t.Log("Verified Android pairing, authenticated WebSocket and device revocation")
			return
		}
	}
}
