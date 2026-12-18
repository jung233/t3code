package main

import (
	"encoding/json"
	"io"
	"net"
	"path/filepath"
	"testing"
	"time"
)

func TestApprovalPersistenceAndRevocation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "devices.json")
	newGate := func() *gate {
		return &gate{path:path, peers:map[string]peer{},conns:map[net.Conn]string{},out:json.NewEncoder(io.Discard)}
	}
	g := newGate()
	g.peers["old"] = peer{ID:"old", Seen:time.Now().Add(-10*time.Minute)}
	g.update(command{Action:"approve", ID:"old"})
	if g.peers["old"].Allowed { t.Fatal("expired request approved") }
	g.peers["phone"] = peer{ID:"phone", Seen:time.Now()}
	g.peers["pending"] = peer{ID:"pending", Seen:time.Now()}
	g.update(command{Action:"approve", ID:"phone"})
	next := newGate()
	if err := next.load(); err != nil { t.Fatal(err) }
	if !next.peers["phone"].Allowed || len(next.peers) != 1 { t.Fatal("approval list mismatch") }
	a, b := net.Pipe()
	defer b.Close()
	next.conns[a] = "phone"
	next.update(command{Action:"revoke", ID:"phone"})
	if len(next.conns) != 0 { t.Fatal("connection left registered") }
	_ = b.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := b.Read(make([]byte,1)); err != io.EOF { t.Fatalf("socket still open: %v",err) }
	restarted := newGate()
	if err := restarted.load(); err != nil || len(restarted.peers) != 0 { t.Fatal("revocation lost") }
}
