package main

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/jung233/t3code/mesh/internal/node"
)

func TestApprovalPersistenceAndRevocation(t *testing.T) {
	path := t.TempDir()
	newGate := func() *gate {
		s, err := node.New(path, "test", base64.StdEncoding.EncodeToString(make([]byte,32)), func(string){})
		if err != nil { t.Fatal(err) }
		return &gate{store:s.Store, peers:map[string]peer{},conns:map[net.Conn]string{},out:json.NewEncoder(io.Discard)}
	}
	g := newGate()
	g.peers["old"] = peer{ID:"old", Seen:time.Now().Add(-10*time.Minute)}
	g.update(command{Action:"approve", ID:"old"})
	if g.peers["old"].Allowed { t.Fatal("expired request approved") }
	g.peers["phone"] = peer{ID:"phone", Seen:time.Now()}
	g.peers["pending"] = peer{ID:"pending", Seen:time.Now()}
	g.update(command{Action:"approve", ID:"phone"})
	oldGrant := g.peers["phone"].Grant
	wire, _ := json.Marshal(g.state)
	if oldGrant == "" || strings.Contains(string(wire), oldGrant) { t.Fatal("invalid public status") }
	next := newGate()
	if err := next.load(); err != nil { t.Fatal(err) }
	if !next.peers["phone"].Allowed || len(next.peers) != 1 { t.Fatal("approval list mismatch") }
	if next.peers["phone"].Grant != oldGrant { t.Fatal("lost device grant") }
	a, b := net.Pipe()
	defer b.Close()
	next.conns[a] = "phone"
	next.update(command{Action:"revoke", ID:"phone"})
	if len(next.conns) != 0 { t.Fatal("connection left registered") }
	_ = b.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := b.Read(make([]byte,1)); err != io.EOF { t.Fatalf("socket still open: %v",err) }
	restarted := newGate()
	if err := restarted.load(); err != nil || len(restarted.peers) != 0 { t.Fatal("revocation lost") }
	restarted.peers["phone"] = peer{ID:"phone", Seen:time.Now()}
	restarted.update(command{Action:"approve", ID:"phone"})
	if restarted.peers["phone"].Grant == oldGrant { t.Fatal("reused revoked grant") }
}

func TestProxyPreservesProofOrigin(t *testing.T) {
	upstream, _ := url.Parse("http://127.0.0.1:1234")
	for host, scheme := range map[string]string{
		"app.example.ts.net": "https",
		strings.Repeat("a",52) + node.PeerSuffix("peer"): "http",
	} {
		r := httptest.NewRequest(http.MethodGet, "https://"+host+"/auth", nil)
		r.Header.Set("X-Forwarded-Proto", "malicious")
		r.Header.Set("Tailscale-User-Login", "untrusted")
		r.Header.Set("X-T3-Mesh-Grant", "known-grant")
		out := r.Clone(r.Context())
		upstreamProxy(upstream, host).Rewrite(&httputil.ProxyRequest{In:r, Out:out})
		if out.Header.Get("X-Forwarded-Proto") != scheme || out.Host != host || out.URL.Host != upstream.Host ||
			out.Header.Get("Tailscale-User-Login") != "" || out.Header.Get("X-T3-Mesh-Grant") != "known-grant" {
			t.Fatalf("invalid upstream request for %s", host)
		}
	}
}
