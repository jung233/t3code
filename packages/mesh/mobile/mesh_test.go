package mesh

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestExactDesktopPort(t *testing.T) {
	for _, addr := range []string{"desk.lab.ts.net", "desk.lab.ts.net:9443"} {
		if !approvedAddress(addr) { t.Fatal(addr) }
	}
	for _, addr := range []string{"desk.lab.ts.net:0", "desk.lab.ts.net:65536", "desk.lab.ts.net:0443", "desk.lab.ts.net:443", "other.test:8080", "127.0.0.1"} {
		if approvedAddress(addr) { t.Fatal(addr) }
	}
	c := &client{hosts: map[string]bool{"desk.lab.ts.net:9443": true}}
	mu.Lock()
	current = c
	mu.Unlock()
	defer func() { mu.Lock(); current = nil; mu.Unlock() }()
	for _, host := range []string{"desk.lab.ts.net:443", "desk.lab.ts.net:8443", "other.lab.ts.net:9443"} {
		w := httptest.NewRecorder()
		c.ServeHTTP(w, httptest.NewRequest(http.MethodConnect, host, nil))
		if w.Code != 403 { t.Fatal(host, w.Code) }
	}
}

func TestStoppedProxyReleasesStartupWaiters(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	c := &client{ctx: ctx, ready: make(chan struct{})}
	cancel()
	if _, err := c.dialPeer(context.Background(), "pc.lab.ts.net", "443"); err != context.Canceled {
		t.Fatal(err)
	}
}
