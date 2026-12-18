//go:build meshcheck && !android

package mesh

import (
	"context"

	"tailscale.com/tsnet"
)

// StartFixture attaches the mobile transport to an isolated test tailnet.
func StartFixture(parent context.Context, s *tsnet.Server, host string) {
	ctx, cancel := context.WithCancel(parent)
	c := &client{ctx:ctx, cancel:cancel, server:s, hosts:map[string]bool{host:true}, status:state{Phase:"starting"}}
	if err := c.openProxy(); err != nil { panic(err) }
}
