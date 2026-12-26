// Package node owns a single app-scoped Tailscale identity.
package node

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsnet"
)

var loginLink = regexp.MustCompile("https://login[.]tailscale[.]com/[a-zA-Z0-9_?&/%=.-]+")

func New(dir, hostname, key string, login func(string)) (*tsnet.Server, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	store, err := openStore(dir, key)
	if err != nil { return nil, err }
	s := &tsnet.Server{Dir: dir, Hostname: hostname, Store: store}
	s.UserLogf = func(format string, args ...any) {
		link := loginLink.FindString(fmt.Sprintf(format, args...))
		if u, err := url.Parse(link); err == nil && u.Host == "login.tailscale.com" {
			login(link)
		}
	}
	return s, nil
}

func Connect(ctx context.Context, s *tsnet.Server) (*ipnstate.Status, error) {
	return s.Up(ctx)
}

func Host(s string) bool {
	if !strings.HasSuffix(s, ".ts.net") || len(s) > 253 || strings.Count(s, ".") < 3 {
		return false
	}
	for _, part := range strings.Split(s, ".") {
		if len(part) == 0 || len(part) > 63 || part[0] == '-' || part[len(part)-1] == '-' {
			return false
		}
		for _, c := range part {
			if !(c == '-' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9') {
				return false
			}
		}
	}
	return true
}
