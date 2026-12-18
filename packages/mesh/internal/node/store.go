package node

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"

	"tailscale.com/ipn"
	"tailscale.com/ipn/store"
)

type sealedStore struct {
	inner ipn.StateStore
	cipher cipher.AEAD
}

func OpenSystemStore(dir, key string) (ipn.StateStore, error) {
	if err := os.MkdirAll(dir, 0700); err != nil { return nil, err }
	return openStore(dir, key)
}

func openStore(dir, encodedKey string) (ipn.StateStore, error) {
	key, err := base64.StdEncoding.DecodeString(encodedKey)
	if err != nil || len(key) != 32 {
		return nil, errors.New("missing application keystore key")
	}
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil { return nil, err }
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil { return nil, err }
	inner, err := store.NewFileStore(func(string, ...any) {}, filepath.Join(dir, "node.state"))
	if err != nil { return nil, err }
	return &sealedStore{inner: inner, cipher: aead}, nil
}

func (s *sealedStore) ReadState(id ipn.StateKey) ([]byte, error) {
	data, err := s.inner.ReadState(id)
	if err != nil { return nil, err }
	return s.cipher.Open(nil, nil, data, []byte(id))
}

func (s *sealedStore) WriteState(id ipn.StateKey, data []byte) error {
	if data == nil { return s.inner.WriteState(id, nil) }
	return s.inner.WriteState(id, s.cipher.Seal(nil, nil, data, []byte(id)))
}
