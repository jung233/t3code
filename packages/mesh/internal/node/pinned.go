package node

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base32"
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"strings"
	"time"

	"tailscale.com/ipn"
)

// The app-private origin names both a public key and one immutable tailnet node.
// Android resolves the reserved suffix only inside its application proxy.
var pinnedName = regexp.MustCompile("^[a-z2-7]{52}[.]n[0-9a-f]{24}[.]t3mesh[.]invalid$")

func Pinned(name string) bool { return pinnedName.MatchString(name) }

func PeerSuffix(id string) string {
	sum := sha256.Sum256([]byte(id))
	return fmt.Sprintf(".n%x.t3mesh.invalid", sum[:12])
}

func keyName(spki []byte) string {
	digest := sha256.Sum256(spki)
	return strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(digest[:]))
}

func PrivateIdentity(store ipn.StateStore, id string) (string, *tls.Config, error) {
	const label ipn.StateKey = "t3code-233-tls"
	seed, err := store.ReadState(label)
	if errors.Is(err, ipn.ErrStateNotExist) {
		seed = make([]byte, ed25519.SeedSize)
		if _, err = rand.Read(seed); err != nil { return "", nil, err }
		if err = store.WriteState(label, seed); err != nil { return "", nil, err }
	} else if err != nil {
		return "", nil, err
	}
	if len(seed) != ed25519.SeedSize { return "", nil, errors.New("invalid private identity") }
	key := ed25519.NewKeyFromSeed(seed)
	spki, err := x509.MarshalPKIXPublicKey(key.Public())
	if err != nil { return "", nil, err }
	host := keyName(spki) + PeerSuffix(id)
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil { return "", nil, err }
	cert := &x509.Certificate{
		SerialNumber: serial, DNSNames: []string{host},
		NotBefore: time.Now().Add(-24*time.Hour), NotAfter: time.Now().AddDate(2, 0, 0),
		KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, key.Public(), key)
	if err != nil { return "", nil, err }
	return host, &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}, nil
}

// The QR-delivered key is the trust anchor for this private name. TLS proves
// possession and the verifier checks the exact key, name and validity interval.
func PinnedTLS(host string) *tls.Config {
	return &tls.Config{
		MinVersion: tls.VersionTLS13,
		ServerName: host,
		InsecureSkipVerify: true,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if !Pinned(host) || len(cs.PeerCertificates) != 1 { return errors.New("invalid peer certificate") }
			leaf := cs.PeerCertificates[0]
			if keyName(leaf.RawSubjectPublicKeyInfo) != host[:52] { return errors.New("pairing key changed") }
			roots := x509.NewCertPool()
			roots.AddCert(leaf)
			_, err := leaf.Verify(x509.VerifyOptions{DNSName: host, Roots: roots})
			return err
		},
	}
}
