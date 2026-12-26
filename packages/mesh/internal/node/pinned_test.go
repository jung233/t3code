package node

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
)

func TestPrivatePairingIdentity(t *testing.T) {
	dir := t.TempDir()
	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{23}, 32))
	store, err := openStore(dir, key)
	if err != nil { t.Fatal(err) }
	host, server, err := PrivateIdentity(store, "n-first")
	if err != nil { t.Fatal(err) }
	if !Pinned(host) || Host(host) { t.Fatalf("invalid private origin %q", host) }
	leaf, err := x509.ParseCertificate(server.Certificates[0].Certificate[0])
	if err != nil { t.Fatal(err) }
	state := tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}}
	if err := PinnedTLS(host).VerifyConnection(state); err != nil { t.Fatal(err) }
	other, _, err := PrivateIdentity(store, "n-other")
	if err != nil || PinnedTLS(other).VerifyConnection(state) == nil { t.Fatal("node mismatch accepted") }
	otherStore, err := openStore(t.TempDir(), key)
	if err != nil { t.Fatal(err) }
	differentKey, _, err := PrivateIdentity(otherStore, "n-first")
	if err != nil || PinnedTLS(differentKey).VerifyConnection(state) == nil { t.Fatal("key substitution accepted") }
	reopened, err := openStore(dir, key)
	if err != nil { t.Fatal(err) }
	same, _, err := PrivateIdentity(reopened, "n-first")
	if err != nil || same != host { t.Fatal("node identity changed after restart") }
	wrong, err := openStore(dir, base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7},32)))
	if err != nil { t.Fatal(err) }
	if _, _, err := PrivateIdentity(wrong, "n-first"); err == nil { t.Fatal("wrong key accepted") }
	secret := []byte("test-private-key-material")
	if err := store.WriteState("secret", secret); err != nil { t.Fatal(err) }
	raw, err := os.ReadFile(filepath.Join(dir, "node.state"))
	if err != nil || bytes.Contains(raw, secret) || bytes.Contains(raw, []byte(base64.StdEncoding.EncodeToString(secret))) {
		t.Fatal("state encryption failed")
	}
}

func TestRestrictedHostnames(t *testing.T) {
	if !Host("desktop.example.ts.net") { t.Fatal("valid tailnet name rejected") }
	for _, name := range []string{"127.0.0.1","host.ts.net.example.com","x..ts.net","a.b.ts.net:443","user@x.y.ts.net","a.b.ts.net/","x.t3mesh.invalid"} {
		if Host(name) || Pinned(name) { t.Errorf("unexpected destination %q", name) }
	}
}
